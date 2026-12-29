import { useEffect, useRef, useState } from "react";
import { AUTO } from "../../shared/pick.ts";
import { useAbout } from "./about.tsx";
import { TodayTools } from "./additions.tsx";
import { get, patch, post, put } from "./api.ts";
import { Bar, Dot, lineOf } from "./app.tsx";
import { Chosen, FileButton, handed, useDrop } from "./books.tsx";
import { Editor, type EditorHandle } from "./editor/editor.tsx";
import { Icon, Logo, type IconName } from "./icons.tsx";
import { attempt, go, goTopic, set, useKept, useLocal, useStore } from "./store.ts";
import type { DayItem, Today as Day, TopicRow } from "./types.ts";
import { act, ago, inDays, minutes, openSource, plural, Popup } from "./ui.tsx";

export function Today() {
  const app = useStore((s) => s.app)!, [kept, keep] = useKept("start", { text: "" }), box = useRef<EditorHandle>(null), [day, setDay] = useState<Day | null>(null);
  useEffect(() => { void get("/api/today").then(setDay, () => {}); }, [app]);
  const topics = app.topics.filter((t) => t.state !== "archived");
  const [files, setFiles] = useState(handed.files), attach = (list: File[]) => { handed.files = list; setFiles(list); }, { over, on } = useDrop((list) => attach([...handed.files, ...list]));
  const begin = () => { if (!kept.text.trim() && !files.length) { box.current?.focus(); return; } sessionStorage.setItem("new", JSON.stringify({ about: kept.text, name: null })); keep({ text: "" }); go("/new"); };
  return (
    <div className="pagewrap"><div className="sheet">
      <NoAccount />
      <section>
        <h1>{topics.length ? "What do you want to understand?" : "Learn something by working it out"}</h1>
        {!topics.length && <p className="lead">Name anything: a proof, a language, a chord progression, a paper. It can take an evening or two years. You get a plan down to the single steps, and a tutor who asks instead of telling. What you have shown comes back days and weeks later, until you could teach it to someone else.</p>}
        <div className={`start ${over ? "drop" : ""}`} {...on}>
          <Editor handle={box} autoFocus={innerWidth > 800} quick value={kept.text} onChange={(text) => keep({ text })} onSend={begin} rows={topics.length ? 1 : 3} label="What you want to learn" placeholder={"A topic, a skill, a question, or a textbook that you attach.\nThe more you say about what it is for, the better the plan fits."} />
          <FileButton className="iconbtn" title="Attach a textbook or other material" onFiles={(l) => attach([...files, ...l])}><Icon name="clip" /></FileButton>
          <button className="send" title={app.prefs.enter === "send" ? "Go on (Enter)" : "Go on (Ctrl+Enter)"} aria-label="Go on" onClick={begin}><Icon name="chevron" /></button>
        </div>
        <Chosen files={files} onChange={attach} />
      </section>
      <Introduce />
      {day && <DayPlan day={day} topics={topics} />}
      {topics.length > 0 && <section><h2>Topics</h2><div className="list">{topics.slice(0, 12).map((t) => { const [text, tone] = lineOf(t); return (
        <button className="item2" key={t.id} onClick={() => goTopic(t.id)}><Dot topic={t} /><span className="grow"><span className="t">{t.title}</span>
          <span className="small faint"><span className={tone}>{text}</span>{[t.plan.ok ? t.place : "", t.skills && (t.plan.ok || t.plan.state === "none") ? `${t.atTarget} of ${plural(t.skills, "skill")} at your goal` : "", t.nextDue && t.mode ? `next review ${inDays(t.nextDue)}` : ""].filter(Boolean).map((x) => ` · ${x}`)}</span></span>
          {t.skills > 0 && <Bar part={t.progress} />}<span className="small faint" style={{ width: 52, textAlign: "right" }}>{ago(t.touchedAt)}</span></button>
      ); })}</div></section>}
      <TodayTools />
      {app.workshop.ideas > 0 && <section><button className="item2" onClick={() => go("/workshop")}><span className="dim"><Icon name="spark" /></span><span className="dim">{plural(app.workshop.ideas, "idea")} for improving this app {app.workshop.ideas === 1 ? "is" : "are"} waiting for your decision</span></button></section>}
    </div></div>
  );
}

/** Offered once: what is asked about the learner helps in every topic. */
function Introduce() {
  const said = useAbout(), [later, setLater] = useLocal("about.later", "");
  if (!said || Object.keys(said).length || later) return null;
  return (
    <div className="card"><Icon name="teach" /><div className="body2"><b>Tell the app who it teaches</b><div className="small dim">Ten short questions: what you know, how you like to begin, what usually makes you stop. Every tutor and planner reads the answers.</div></div>
      <button className="btn sm go" onClick={() => set({ over: "about" })}>Answer them</button><button className="btn sm plain" onClick={() => setLater("1")}>Not now</button></div>
  );
}

// ── The day ───────────────────────────────────────────────────────────────

const TIMES = [0, 15, 30, 45, 60, 90, 120, 180, 240];
const KINDS: Record<DayItem["kind"], [IconName, string]> = { cards: ["cards", "Go over them"], review: ["undo", "Review"], lesson: ["spark", "Go on"], test: ["flag", "Go on"], start: ["map", "Open"], reading: ["book", "Read"] };

/** What to do today, in an order that makes sense: first what would be forgotten, then what is new. */
function DayPlan({ day, topics }: { day: Day; topics: TopicRow[] }) {
  const all = day.items.reduce((n, i) => n + i.minutes, 0);
  if (!day.items.length && !day.later.length && !day.spent) return null;
  const time = day.own ? minutes(day.minutes) : day.minutes ? `about ${minutes(day.minutes)}` : "open";
  return (
    <section>
      <div className="row wrap"><h2>Today</h2><span className="small faint">{[all > 0 && `${minutes(all)} to do`, day.spent > 0 && `${minutes(day.spent)} done`].filter(Boolean).join(", ")}</span><span className="gap" />
        <Popup className="down right" button={(open) => <button className="btn sm plain" title="How much time a day is planned for" onClick={open}>Time a day: {time}<Icon name="down" size={12} /></button>}>{(close) => TIMES.map((n) => (
          <button key={n} className={`item ${(day.own ? day.minutes : 0) === n ? "on" : ""}`} onClick={() => { close(); void attempt(() => patch("/api/prefs", { minutes: n })); }}>{n ? minutes(n) : "From the hours a week of my topics"}</button>))}</Popup></div>
      {day.items.length ? <div className="list">{day.items.map((i, k) => <Line key={k} i={i} topics={topics} first={!k} />)}</div> : <p className="dim">{day.spent ? "That was today's share. More is always possible, but sleep does part of the work." : "Nothing is planned for today."}</p>}
      {day.later.length > 0 && <details open={!day.items.length}><summary className="small">{day.items.length ? "If there is time left" : "If you want to go on"}</summary><div className="list" style={{ marginTop: 8 }}>{day.later.map((i, k) => <Line key={k} i={i} topics={topics} />)}</div></details>}
    </section>
  );
}
function Line({ i, topics, first }: { i: DayItem; topics: TopicRow[]; first?: boolean }) {
  const [icon, verb] = KINDS[i.kind], t = "topicId" in i ? topics.find((x) => x.id === i.topicId) : undefined;
  const open = async () => {
    if (i.kind === "cards") go("/cards");
    else if (i.kind === "reading") openSource(i.topicId, i.source);
    else if (i.kind === "lesson" || i.kind === "review") {
      const mode = i.kind === "review" ? "review" : "learn";
      // Something that was begun goes on. A new session only begins when nothing is open.
      if (t?.mode || t?.busy || await act(i.topicId, { type: "start", mode })) go(`/topic/${i.topicId}`);
    } else go(`/topic/${i.topicId}`);
  };
  const [title, below] = i.kind === "cards" ? ["Memory cards", [i.due && `${i.due} due`, i.fresh && `${i.fresh} new`].filter(Boolean).join(", ")]
    : i.kind === "review" ? [i.title, `${plural(i.due, "skill")} to recall`]
    : i.kind === "reading" ? [i.title, i.what]
    : i.kind === "test" ? [i.title, "An assessment is running"]
    : i.kind === "start" ? [i.title, t ? lineOf(t)[0] : "Not started"]
    : [i.title, i.what ? `Next: ${i.what}` : "The next lesson"];
  return (
    <div className="item2"><span className="dim"><Icon name={icon} /></span><span className="grow"><span className="t">{title}</span><span className="small faint cut">{below}</span></span>
      <span className="small faint">{minutes(i.minutes)}</span><button className={`btn sm ${first ? "go" : ""}`} onClick={() => void open()}>{verb}</button></div>
  );
}

/** Without a signed-in account nothing works, so this comes first. */
function NoAccount() {
  const app = useStore((s) => s.app)!, choice = app.choices.tutor, auto = choice.accountId === AUTO, ready = app.accounts.filter((a) => a.signedIn), mine = app.accounts.find((a) => a.id === choice.accountId);
  if (auto ? app.accounts.some((a) => a.busy || a.signedIn === null || (a.signedIn && a.inAuto)) : !mine || mine.signedIn !== false || mine.busy) return null;
  const offer = auto ? app.accounts.filter((a) => a.installed && !a.signedIn) : mine!.installed ? [mine!] : [];
  return (
    <div className="problem limit"><div><b>{!auto ? (mine!.installed ? `${mine!.name} isn't signed in` : `${mine!.name} isn't installed`) : ready.length ? "No account is left for the automatic choice" : offer.length ? "No account is signed in" : "No account is there yet"}</b>
      <div className="dim small">The tutor runs on your own accounts.{ready.length ? " Choose one that is ready." : offer.length ? " One is enough to begin." : " Install the command line tool of Claude, Codex, Antigravity or OMP Pass, and sign in there."}</div></div>
      <div className="row wrap">{ready.map((a) => <button key={a.id} className="btn sm" onClick={() => void attempt(() => put("/api/choice/tutor", { choice: { accountId: a.id, model: "", effort: "" } }))}><Logo provider={a.provider} />Use {a.name}</button>)}
        {offer.map((a) => <button key={a.id} className="btn sm" onClick={() => void attempt(() => post(`/api/accounts/${a.id}/signin`))}><Logo provider={a.provider} />Sign in to {a.name}</button>)}<button className="btn sm plain" onClick={() => go("/settings")}>Settings</button></div></div>
  );
}
