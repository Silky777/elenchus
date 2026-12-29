import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { get } from "./api.ts";
import { Bar } from "./app.tsx";
import { openChat } from "./chats.tsx";
import { Markdown } from "./markdown.tsx";
import { attempt, go, useStore } from "./store.ts";
import type { Progress } from "./types.ts";
import { ago, minutes, plural, showSkill, VERDICTS } from "./ui.tsx";

/** What the time went into, what stayed and what comes back. Nothing here is a score. */
export function ProgressPage() {
  const route = useStore((s) => s.route), topicId = Number(new URLSearchParams(route.split("?")[1]).get("topic")) || 0;
  const app = useStore((s) => s.app)!, [p, setP] = useState<Progress | null>(null), topics = app.topics.filter((t) => t.state !== "archived" || t.id === topicId);
  useEffect(() => { void attempt(async () => setP(await get(`/api/progress${topicId ? `?topic=${topicId}` : ""}`))); }, [topicId, app.topics]);
  if (!p) return null;
  const week = p.topics.reduce((n, t) => n + t.week, 0), skills = p.topics.reduce((n, t) => n + t.skills, 0), done = p.topics.reduce((n, t) => n + t.atTarget, 0), held = p.topics.reduce((n, t) => n + t.held, 0);
  const share = (x: { n: number; held: number }) => (x.n < 5 ? "–" : `${Math.round((x.held / x.n) * 100)}%`), asked = (x: { n: number }, what: string) => (x.n < 5 ? `Shown from five ${what}s on` : `of ${plural(x.n, what)} in 90 days`);
  return (
    <div className="pagewrap"><div className="sheet progresspage">
      <div className="row wrap"><h1>Progress</h1><span className="gap" />{topics.length > 1 && <select className="input" style={{ width: "auto", maxWidth: 280 }} aria-label="Topic" value={topicId} onChange={(e) => go(`/progress${Number(e.target.value) ? `?topic=${e.target.value}` : ""}`)}><option value={0}>All topics</option>{topics.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select>}</div>
      <div className="tiles">
        <Tile name="Last 7 days" value={minutes(week)} below={p.hoursWeek ? `of ${plural(p.hoursWeek, "hour")} you set aside` : "at work in a topic"} />
        <Tile name="At your goal" value={`${done}`} below={`of ${plural(skills, "skill")}${held ? `, ${held} still there days later` : ""}`} />
        <Tile name="Held in reviews" value={share(p.reviews)} below={asked(p.reviews, "review answer")} />
        <Tile name="Cards remembered" value={share(p.cards)} below={asked(p.cards, "card")} />
      </div>
      <Weeks p={p} />
      <Ahead p={p} />
      <Mistakes p={p} topicId={topicId} />
      <Sure p={p} />
      {p.gained.length > 0 && <section><h2>Reached in the last 30 days</h2><div className="list">{p.gained.map((s) => <button key={s.id} className="item2" onClick={() => showSkill(s.topicId, s.id)}><span className="grow"><span className="t">{s.title}</span>{!topicId && <span className="small faint">{s.topic}</span>}</span><span className="small faint">{ago(s.at)}</span></button>)}</div></section>}
      {p.topics.length > 0 && <section><h2>{topicId ? "This topic" : "Topics"}</h2><div className="tablebox"><table className="table"><thead><tr><th>Topic</th><th>At your goal</th><th>Last 7 days</th><th>Last 4 weeks</th><th>At this pace</th></tr></thead><tbody>{p.topics.map((t) => (
        <tr key={t.id}><td><button className="cut" onClick={() => go(`/topic/${t.id}`)}>{t.title}</button></td><td><span className="row"><Bar part={t.skills ? t.atTarget / t.skills : 0} /><span>{t.atTarget} of {t.skills}</span></span></td><td>{minutes(t.week)}{t.hoursWeek ? <span className="faint"> of {t.hoursWeek} h</span> : ""}</td><td>{minutes(t.month)}</td><td>{t.end && t.atTarget < t.skills ? <>{finish(t.end.weeks)}{t.end.by !== "pace" && <span className="faint"> by your hours a week</span>}</> : <span className="faint">–</span>}</td></tr>))}</tbody></table></div></section>}
    </div></div>
  );
}
/** What went wrong last and hasn't been put right. The answer of the learner stands there, never the right one. */
function Mistakes({ p, topicId }: { p: Progress; topicId: number }) {
  const [most, setMost] = useState(6);
  if (!p.mistakes.length && !p.covered.length) return null;
  return (
    <section><h2>Still open from your answers</h2><p className="small faint">Your last answer on these skills wasn't right yet. The ones you were certain about come first, because those stick the longest.</p>
      {p.mistakes.length > 0 && <div className="list">{p.mistakes.slice(0, most).map((m) => <details key={m.id} className="miss"><summary><span className={`small ${VERDICTS[m.verdict]?.[1]}`}>{VERDICTS[m.verdict]?.[0]}</span><span className="grow"><span className="t">{m.skill}</span><span className="small faint">{[topicId ? "" : m.topic, m.certain && "you were certain", ago(m.at)].filter(Boolean).join(" · ")}</span></span></summary>
        <div className="open"><Markdown text={m.prompt} />{m.quote && <div className="quote">{m.quote}</div>}{m.note && <div className="small dim">{m.note}</div>}<div className="row wrap"><button className="btn sm" title="In a chat of its own, beside the lessons" onClick={() => void openChat(m.topicId, { kind: "talk", skill: m.skillId })}>Work on it</button><button className="btn sm plain" onClick={() => showSkill(m.topicId, m.skillId)}>All answers on this skill</button></div></div></details>)}</div>}
      {p.mistakes.length > most && <button className="btn sm plain" style={{ justifySelf: "start" }} onClick={() => setMost(most + 20)}>Show more</button>}
      {p.covered.length > 0 && <p className="small faint">Answers from {p.covered.join(", ")} are held back, because a question is waiting there.</p>}
    </section>
  );
}

/** Whether being sure and being right go together. */
function Sure({ p }: { p: Progress }) {
  const n = p.calibration.reduce((x, c) => x + c.n, 0), part = (c: { n: number; right: number }) => c.right / Math.max(1, c.n), [guess, , certain] = p.calibration;
  if (n < 10) return null;
  const says = certain.n >= 8 && part(certain) < 0.8 ? "When you are certain you are wrong more often than it feels. Before you send such an answer, look for the case where it would fail." : guess.n >= 8 && part(guess) > 0.6 ? "Your guesses are mostly right. You know more than you think, so trust the first step and check it." : "";
  return (
    <section><h2>How sure you were, and how often you were right</h2>
      <div className="tablebox"><table className="table"><thead><tr><th>You said</th><th>Right</th><th>Answers in 90 days</th></tr></thead><tbody>{p.calibration.map((c) => <tr key={c.confidence}><td>{c.confidence[0].toUpperCase() + c.confidence.slice(1)}</td><td>{c.n < 5 ? <span className="faint">too few to say</span> : <span className="row"><Bar part={part(c)} kind="usage" /><span>{Math.round(part(c) * 100)}%</span></span>}</td><td>{c.n}</td></tr>)}</tbody></table></div>
      {says && <p className="small dim">{says}</p>}</section>
  );
}
const finish = (weeks: number) => new Date(Date.now() + weeks * 7 * 86400_000).toLocaleDateString(undefined, { month: "long", year: "numeric" });
const Tile = ({ name, value, below }: { name: string; value: string; below: string }) => <div className="tile"><span className="small dim">{name}</span><b>{value}</b><span className="small faint">{below}</span></div>;

// ── Charts ────────────────────────────────────────────────────────────────

const dateOf = (day: string) => new Date(`${day}T12:00:00`);
const short = (d: Date) => d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
const hours = (min: number) => (min / 60).toFixed(min < 600 ? 1 : 0).replace(".0", "");
/** A round number for the top of the scale. */
const top = (most: number) => { const steps = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100]; return steps.find((s) => s >= most) ?? Math.ceil(most / 50) * 50; };

/** One line of words beside whatever the pointer is on. */
function useTip() {
  const box = useRef<HTMLDivElement>(null), [tip, setTip] = useState<{ x: number; y: number; words: ReactNode } | null>(null);
  const on = (words: ReactNode) => ({
    onPointerEnter: (e: PointerEvent) => { const b = box.current!.getBoundingClientRect(), m = (e.currentTarget as Element).getBoundingClientRect(); setTip({ x: Math.min(b.width - 90, Math.max(90, m.left + m.width / 2 - b.left)), y: m.top - b.top - 6, words }); },
    onPointerLeave: () => setTip(null),
  });
  return { box, on, tip: tip && <div className="tip" style={{ left: tip.x, top: tip.y }}>{tip.words}</div> };
}

function Weeks({ p }: { p: Progress }) {
  const { box, on, tip } = useTip();
  // Columns are weeks that begin on Monday, so the first and the last may be short.
  const weeks = useMemo(() => { const list: Progress["days"][] = []; for (const d of p.days) { if (!list.length || dateOf(d.day).getDay() === 1) list.push([]); list[list.length - 1].push(d); } return list; }, [p.days]);
  const most = Math.max(...p.days.map((d) => d.minutes)), any = most > 0 || p.days.some((d) => d.answers || d.cards);
  const bars = weeks.slice(-16).map((w) => ({ from: dateOf(w[0].day), min: w.reduce((n, d) => n + d.minutes, 0), answers: w.reduce((n, d) => n + d.answers, 0), cards: w.reduce((n, d) => n + d.cards, 0) }));
  const goal = p.hoursWeek, max = top(Math.max(goal, ...bars.map((b) => b.min / 60)));
  const shade = (m: number) => (!m ? 0 : m < 15 ? 1 : m < 40 ? 2 : m < 90 ? 3 : 4);
  const did = (d: { minutes?: number; min?: number; answers: number; cards: number }) => [minutes(d.minutes ?? d.min ?? 0), d.answers && plural(d.answers, "answer"), d.cards && plural(d.cards, "card")].filter(Boolean).join(", ");
  if (!any) return <section><h2>Time</h2><p className="dim">Your weeks appear here once you have worked in a topic. Only time in which you do something counts.</p></section>;
  return (
    <section ref={box} className="chart">
      <h2>Hours a week</h2>
      <div className="plot" style={goal > max * 0.9 ? { marginTop: 16 } : undefined}>
        <div className="scale"><span>{max}</span><span>{hours(max * 30)}</span><span>0</span></div>
        <div className="bars" style={{ "--n": bars.length } as React.CSSProperties}>
          {goal > 0 && <div className="goal" style={{ bottom: `${(goal / max) * 100}%` }}><span>{plural(goal, "hour")} planned</span></div>}
          {bars.map((b, i) => <div key={i} className="slot" {...on(<><b>{hours(b.min)} h</b> in the week of {short(b.from)}<br />{did(b)}</>)}><i style={{ height: `${(b.min / 60 / max) * 100}%` }} /></div>)}
        </div>
        <div className="under" style={{ "--n": bars.length } as React.CSSProperties}>{bars.map((b, i) => <span key={i}>{(bars.length - 1 - i) % 4 === 0 ? short(b.from) : ""}</span>)}</div>
      </div>
      <h3 style={{ marginTop: 10 }}>Day by day</h3>
      <div className="heat" role="img" aria-label="Minutes on each day of the last half year">
        {weeks.map((w, i) => { const month = dateOf(w[0].day).toLocaleDateString(undefined, { month: "short" }), before = i ? dateOf(weeks[i - 1][0].day).toLocaleDateString(undefined, { month: "short" }) : ""; return <div key={w[0].day} className="col" style={i ? undefined : { justifyContent: "flex-end" }}><span className="m">{month !== before && i && i < weeks.length - 1 ? month : ""}</span>{w.map((d) => <i key={d.day} className={`h${shade(d.minutes)}`} {...on(<><b>{dateOf(d.day).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}</b><br />{did(d)}</>)} />)}</div>; })}
      </div>
      <div className="legend small faint"><span>Less</span>{[0, 1, 2, 3, 4].map((n) => <i key={n} className={`h${n}`} />)}<span>More, up to {minutes(most)}</span></div>
      {tip}
      <details><summary className="small">As a table</summary><div className="tablebox"><table className="table"><thead><tr><th>Week of</th><th>Hours</th><th>Answers</th><th>Cards</th></tr></thead><tbody>{bars.toReversed().map((b, i) => <tr key={i}><td>{short(b.from)}</td><td>{hours(b.min)}</td><td>{b.answers}</td><td>{b.cards}</td></tr>)}</tbody></table></div></details>
    </section>
  );
}

function Ahead({ p }: { p: Progress }) {
  const { box, on, tip } = useTip(), days = p.ahead, max = top(Math.max(...days.map((d) => d.skills + d.cards))), total = days.reduce((n, d) => n + d.skills + d.cards, 0);
  const at = (i: number) => { const d = new Date(); d.setDate(d.getDate() + i); return d; };
  if (!total) return null;
  const both = days.some((d) => d.skills) && days.some((d) => d.cards);
  return (
    <section ref={box} className="chart">
      <div className="row wrap"><h2>What comes back in the next four weeks</h2><span className="gap" />{both && <span className="legend small dim"><i className="c1" />Skills<i className="c2" />Cards</span>}</div>
      <div className="plot">
        <div className="scale"><span>{max}</span><span>{max > 1 ? Math.round(max / 2) : ""}</span><span>0</span></div>
        <div className="bars" style={{ "--n": days.length } as React.CSSProperties}>{days.map((d, i) => <div key={i} className="slot" {...on(<><b>{i ? at(i).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : "Today"}</b><br />{[plural(d.skills, "skill"), plural(d.cards, "card")].join(", ")}</>)}>{d.cards > 0 && <i className="c2" style={{ height: `${(d.cards / max) * 100}%` }} />}{d.skills > 0 && <i className="c1" style={{ height: `${(d.skills / max) * 100}%` }} />}</div>)}</div>
        <div className="under" style={{ "--n": days.length } as React.CSSProperties}>{days.map((_, i) => <span key={i}>{i % 7 === 0 ? (i ? short(at(i)) : "Today") : ""}</span>)}</div>
      </div>
      {tip}
      <details><summary className="small">As a table</summary><div className="tablebox"><table className="table"><thead><tr><th>Day</th><th>Skills</th><th>Cards</th></tr></thead><tbody>{days.map((d, i) => (d.skills || d.cards ? <tr key={i}><td>{i ? short(at(i)) : "Today"}</td><td>{d.skills}</td><td>{d.cards}</td></tr> : null))}</tbody></table></div></details>
    </section>
  );
}
