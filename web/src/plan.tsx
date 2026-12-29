import { useRef, useState, type ReactNode } from "react";
import { AUTO } from "../../shared/pick.ts";
import { post, put } from "./api.ts";
import { Bar } from "./app.tsx";
import { Wants } from "./books.tsx";
import { Editor } from "./editor/editor.tsx";
import { Graph } from "./graph.tsx";
import { Icon, Logo } from "./icons.tsx";
import { Markdown } from "./markdown.tsx";
import { attempt, chatPath, go, keyOf, useKept, useStore } from "./store.ts";
import type { TopicView } from "./types.ts";
import { openChat } from "./chats.tsx";
import { accountLine, act, Dialog, IconButton, Meter, ModelPicker, openSource, plural, Select, showIn, useChoiceNames } from "./ui.tsx";

type Unit = TopicView["units"][number];
type Stage = TopicView["stages"][number];

/** The learning plan: how it is being made, how long the way is, and everything that lies on it. */
export function PlanView({ t }: { t: TopicView }) {
  const [editing, setEditing] = useState(false), graph = useStore((s) => /[?&]graph\b/.test(s.route));
  const first = !t.plan.ok, loose = t.units.filter((u) => !t.stages.some((s) => s.id === u.stageId));
  const here = t.units.find((u) => u.id === t.unitNow)?.stageId;
  const later = t.units.filter((u) => u.later).length;
  return (
    <div className="scroll"><div className="column plan">
      {first && !t.units.length && <section><h1>First, a plan</h1><p className="lead">The planner looks at how the subject is really taught and sets out the whole way to your goal: stages, units, skills and the steps in each. The plan gets as long as the goal needs.</p></section>}
      <Making t={t} />
      {t.units.length > 0 && <>
        <Overview t={t} />
        <Wants t={t} />
        {t.size!.skills > 1 && <div className="row"><Select label="How to show the plan" value={graph ? "graph" : "list"} options={[["list", "Stages"], ["graph", "What builds on what"]]} onChange={(v) => go(`/topic/${t.id}/plan${v === "graph" ? "?graph" : ""}`)} /></div>}
        {graph ? <Graph t={t} /> : <>{t.stages.map((s, i) => <StagePart key={s.id} t={t} s={s} n={i + 1} start={first ? i === 0 : s.id === here} />)}
        {loose.length > 0 && <section className="stage"><div className="units">{loose.map((u) => <UnitRow key={u.id} t={t} u={u} />)}</div></section>}</>}
        {later > 0 && !t.planner.busy && t.plan.state === "ready" && <div className="row wrap small dim"><span>{plural(later, "unit")} further on {later === 1 ? "is" : "are"} outlined but not written out. That happens by itself as you get closer, with what is known about you by then.</span><button className="btn sm plain" onClick={() => void attempt(() => post(`/api/topics/${t.id}/plan`, {}))}>Write them now</button></div>}
        <div className="row"><button className="btn sm plain" disabled={t.planner.busy} onClick={() => setEditing(true)}><Icon name="edit" size={14} />Edit stages and units</button></div>
      </>}
      {editing && <OutlineEditor t={t} onClose={() => setEditing(false)} />}
    </div></div>
  );
}

// ── While it is being made ────────────────────────────────────────────────

function Making({ t }: { t: TopicView }) {
  const p = t.planner, written = t.units.filter((u) => !u.later).length, first = !t.plan.ok;
  const firstStage = t.units.filter((u) => u.stageId === t.stages[0]?.id), canStart = first && t.plan.state !== "asking" && firstStage.length > 0 && firstStage.every((u) => !u.later);
  const start = <button className="btn go" onClick={() => void attempt(async () => { await post(`/api/topics/${t.id}/plan/agree`); go(`/topic/${t.id}`); })}>Start learning</button>;
  if (t.plan.state === "asking") return <Questions t={t} />;
  if (p.busy) return (
    <div className="card making">
      <div className="row"><span className="thinking" style={{ flex: 1, minWidth: 0 }}><span className="dot work" /><span className="cut">{p.status || "Working"}</span></span><button className="btn sm" onClick={() => void attempt(() => post(`/api/topics/${t.id}/plan/stop`))}>Stop</button></div>
      {p.by && <By by={p.by} />}
      {t.units.length > 0 && <div className="progress"><i style={{ width: `${(written / t.units.length) * 100}%` }} /></div>}
      <div className="row wrap"><span className="small dim" style={{ flex: "1 1 300px" }}>{canStart ? "The first stage is written. You can start with it while the rest is being worked out." : first ? "A small goal takes a minute or two, a large one much longer. You can close this page; it goes on." : "You can go on learning meanwhile."}</span>{canStart && start}</div>
    </div>
  );
  if (t.plan.state === "drafting") return <Halted t={t} start={canStart && start} />;
  if (first) return (
    <div className="card making"><div className="row wrap"><div style={{ flex: "1 1 300px" }}><b>Your plan is ready to look at</b><div className="small dim">Question it, and change what doesn't fit. Then a few questions find the place where you should start in it.</div></div>{start}</div></div>
  );
  return null;
}

/** Who is at it now, and why that one. */
function By({ by }: { by: NonNullable<TopicView["planner"]["by"]> }) {
  const account = useStore((s) => s.app?.accounts)?.find((a) => a.name === by.account), names = useChoiceNames({ accountId: account?.id ?? "", model: by.model, effort: by.effort });
  return <div className="row small faint"><Logo provider={by.provider} size={13} /><span>{names.model}{names.effort && ` · ${names.effort}`}{by.auto && by.why && `. ${by.why}`}</span></div>;
}

function Halted({ t, start }: { t: TopicView; start: ReactNode }) {
  const app = useStore((s) => s.app)!, { accounts } = app, p = t.planner, auto = p.choice.accountId === AUTO;
  const others = accounts.filter((a) => a.id !== p.choice.accountId && a.signedIn && accountLine(a).tone !== "red");
  const on = (accountId?: string) => void attempt(() => post(`/api/topics/${t.id}/plan`, accountId ? { choice: { accountId, model: "", effort: "" } } : {}));
  return (
    <div className="problem limit">
      <div><b>{p.reason === "stopped" ? "Stopped" : p.problem ? "The planner couldn't go on" : "The plan isn't finished"}</b><div className="dim small" style={{ overflowWrap: "anywhere" }}>{p.problem || "The app was closed while the planner was at work."}{p.reason !== "stopped" && " What is written so far is kept, and any account can go on from here."}{auto && p.reason === "limit" && " No other account is ready to take over."}</div></div>
      <div className="row wrap"><button className={`btn sm ${p.reason === "limit" ? "" : "go"}`} onClick={() => on()}>Go on</button>
        {others.map((a) => <button key={a.id} className="btn sm" onClick={() => on(a.id)}><Logo provider={a.provider} size={13} />Go on with {a.name}</button>)}
        <span className="gap" /><ModelPicker right choice={p.choice} now={app.auto.planner} onPick={(choice) => void attempt(() => post(`/api/topics/${t.id}/plan`, { choice }))} /></div>
      {start && <div className="row wrap"><span className="small dim" style={{ flex: "1 1 300px" }}>The first stage is written, so you can also begin now.</span>{start}</div>}
    </div>
  );
}

type Asked = TopicView["planner"]["questions"][number];
interface Said { picked: string[]; own: string; scale: number }
const NOTHING: Said = { picked: [], own: "", scale: 0 };
/** An answer as the planner reads it. */
function wordsOf(q: Asked, a: Said): string {
  if (q.kind === "scale") return [a.scale && `${a.scale} of 5${q.low || q.high ? ` (1: ${q.low || "least"}, 5: ${q.high || "most"})` : ""}`, a.own.trim()].filter(Boolean).join(". ");
  return [...a.picked, a.own.trim()].filter(Boolean).join("; ");
}

/** What the planner wants to know first. It can come back with more, and the learner decides when it is enough. */
function Questions({ t }: { t: TopicView }) {
  const asked = t.planner.questions, [kept, keep] = useKept<{ all: Record<number, Said> }>(`plan.${t.id}.${t.planner.round}`, { all: {} }), [busy, setBusy] = useState(false), latest = useRef(kept);
  latest.current = kept;
  const of = (i: number) => latest.current.all[i] ?? NOTHING, set = (i: number, more: Partial<Said>) => keep({ all: { ...latest.current.all, [i]: { ...of(i), ...more } } });
  const send = async (then?: "more" | "enough") => { setBusy(true); await attempt(() => post(`/api/topics/${t.id}/plan/answers`, { answers: asked.map((q, i) => wordsOf(q, of(i))), then })); setBusy(false); };
  const open = asked.filter((q, i) => !wordsOf(q, of(i))).length;
  return (
    <div className="card making asks">
      <div><b>{t.planner.round > 1 ? "A few more questions" : "Before the plan is made"}</b><div className="small dim">The answers change what goes into it. Leave out what you can't say, and write more where the choices don't fit.</div></div>
      {asked.map((q, i) => { const a = of(i), written = q.kind === "text" || (!q.options.length && q.kind !== "scale"); return (
        <div key={i} className="ask"><span className="num">{i + 1}</span><div>
          <Markdown text={q.question} />{q.why && <div className="small faint">{q.why}</div>}
          {q.kind === "scale" ? <div className="scale5"><span className="small dim">{q.low}</span><div className="sure" role="radiogroup" aria-label={q.question}>{[1, 2, 3, 4, 5].map((n) => <button type="button" key={n} role="radio" aria-checked={a.scale === n} className={a.scale === n ? "on" : ""} onClick={() => set(i, { scale: a.scale === n ? 0 : n })}>{n}</button>)}</div><span className="small dim">{q.high}</span></div>
            : q.options.length > 0 && <div className="chips">{q.options.map((o) => { const on = a.picked.includes(o); return <button type="button" key={o} className={`chip big ${on ? "on" : ""}`} aria-pressed={on} onClick={() => set(i, { picked: on ? a.picked.filter((x) => x !== o) : q.kind === "many" ? [...a.picked, o] : [o] })}>{o}</button>; })}</div>}
          {q.kind === "many" && <div className="small faint">Choose as many as fit</div>}
          <Editor field rows={written ? 3 : 1} topicId={t.id} autoFocus={i === 0 && written} value={a.own} onChange={(own) => set(i, { own })} onSend={() => void send()} label={q.question} placeholder={written ? "" : "Anything to add, or something else"} />
        </div></div>); })}
      <div className="row wrap"><button className="btn go" disabled={busy} onClick={() => void send()}>Go on</button><button className="btn" disabled={busy} title="It asks another round before it plans" onClick={() => void send("more")}>Ask me more</button>
        <button className="btn plain" disabled={busy} title="It plans with what it knows now" onClick={() => void send("enough")}>That's enough, make the plan</button><span className="gap" />{open > 0 && open < asked.length && <span className="small faint">{open} left open</span>}</div>
    </div>
  );
}

// ── The way as a whole ────────────────────────────────────────────────────

const about = (n: number) => { const to = n < 20 ? 1 : n < 100 ? 5 : n < 1000 ? 10 : 100; return (Math.round(n / to) * to).toLocaleString(); };
const long = (weeks: number) => (weeks < 2 ? "a week or two" : weeks < 10 ? `about ${Math.round(weeks)} weeks` : weeks < 104 ? `about ${Math.round(weeks / 4.35)} months` : `about ${(weeks / 52).toFixed(weeks < 260 ? 1 : 0).replace(".0", "")} years`);

function Overview({ t }: { t: TopicView }) {
  const s = t.size!, begun = t.plan.ok && s.left < s.questions, [wish, setWish] = useState(""), [open, setOpen] = useState(false);
  const waiting = t.changes.filter((c) => c.state === "open"), question = t.plan.state !== "asking" && t.mode !== "assessment" && <button className="btn sm" title="Ask why it is the way it is, what is missing or what you could leave out. Nothing changes by asking." onClick={() => void openChat(t.id, { kind: "plan" })}><Icon name="chat" size={13} />Question the plan</button>;
  const change = () => attempt(async () => { await post(`/api/topics/${t.id}/plan`, { wish }); setWish(""); setOpen(false); });
  return (
    <section style={{ display: "grid", gap: 12 }}>
      {t.planner.summary && <div className="lead"><Markdown text={t.planner.summary} /></div>}
      <div className="numbers">
        {t.stages.length > 1 && <span><b>{t.stages.length}</b> stages</span>}<span><b>{t.units.length}</b> {t.units.length === 1 ? "unit" : "units"}</span><span><b>{s.skills}</b> skills</span><span><b>{s.steps.toLocaleString()}</b> steps</span>{t.units.some((u) => u.later) && <span className="small faint" style={{ alignSelf: "center" }}>written out so far</span>}
      </div>
      {begun && <div className="progress"><i className="done" style={{ width: `${(t.atTarget / Math.max(1, t.skills)) * 100}%` }} /></div>}
      {s.skills > 0 && <p className="small dim">{begun ? `${t.atTarget} of ${plural(t.skills, "skill")} at your goal. About ${about(s.left)} questions to go, roughly ${about(s.hoursLeft)} hours with reading and practice.` : `About ${about(s.questions)} questions, roughly ${about(s.hours)} hours with reading and practice.`}
        {s.end && ` ${s.end.by === "pace" ? "At the pace of your last weeks" : `At ${plural(t.hoursWeek!, "hour")} a week`} that is ${long(s.end.weeks)}.`}{!begun && " What you know already goes much faster."}</p>}
      {t.until && <Pace t={t} />}
      {t.planner.books.length > 0 && <Follows t={t} />}
      {t.planner.basis && <details><summary className="small">What the plan rests on</summary><div className="small dim"><Markdown text={t.planner.basis} /></div></details>}
      {t.planner.notes.length > 0 && <div className="card"><Icon name="flag" /><div className="body2"><b>The tutor has notes for the planner</b>{t.planner.notes.map((n) => <div className="small dim" key={n}>{n}</div>)}</div>{!t.planner.busy && <button className="btn sm" onClick={() => void attempt(() => post(`/api/topics/${t.id}/plan`, { wish: "Work in the tutor's notes." }))}>Revise the plan</button>}</div>}
      {waiting.length > 0 && <div className="card"><Icon name="flag" /><div className="body2"><b>{plural(waiting.length, "proposed change")} {waiting.length === 1 ? "waits" : "wait"} for you</b><div className="small dim">{waiting.length === 1 ? "It came" : "They came"} up when you talked the plan over. Nothing changes until you decide.</div></div><button className="btn sm" onClick={() => go(chatPath(t.id, waiting[0].chat))}>Look at {waiting.length === 1 ? "it" : "them"}</button></div>}
      {(t.planner.busy || t.plan.state !== "ready") && question && <div className="row">{question}</div>}
      {!t.planner.busy && t.plan.state === "ready" && (open
        ? <div style={{ display: "grid", gap: 8 }}><Editor field autoFocus rows={3} topicId={t.id} value={wish} onChange={setWish} onSend={() => { if (wish.trim()) void change(); }} placeholder="For example: go deeper into proofs, leave out the history, I only have three months" label="What should be different" /><div className="row wrap"><button className="btn sm go" disabled={!wish.trim()} onClick={() => void change()}>Change the plan</button><button className="btn sm plain" onClick={() => setOpen(false)}>Cancel</button><span className="small faint">The planner goes over the whole plan for it and may change other parts too. What you have worked on stays.</span></div></div>
        : <div className="row wrap">{question}<button className="btn sm" title="The planner revises the plan by what you say" onClick={() => setOpen(true)}>Have it revised</button></div>)}
    </section>
  );
}

export interface Proposed { id: number; title: string; why: string; hours: number; lines: { what: string; more: string }[]; notes: string[] }
/** A change that came up while the plan was talked over. It is made when the learner says so, and nothing else with it. */
export function ChangeCard({ topicId, chat, c }: { topicId: number; chat: number; c: Proposed }) {
  const t = useStore((s) => s.topics[keyOf(topicId, chat)]), [busy, setBusy] = useState(false), state = t?.changes.find((x) => x.id === c.id)?.state;
  // The change itself is made at once. The skills of a unit are written after it.
  const unit = /“(.+)”/.exec(t?.planner.busy ? t.planner.status : "")?.[1], writing = state === "made" && !!unit && c.lines.some((l) => l.what.includes(`“${unit}”`));
  const decide = async (yes: boolean) => { setBusy(true); await attempt(() => post(`/api/topics/${topicId}/changes/${c.id}`, { yes })); setBusy(false); };
  const hours = Math.abs(c.hours), much = hours >= 1 ? `about ${plural(Math.round(hours), "hour")}` : "less than an hour";
  return (
    <div className={`card proposal ${state ?? ""}`}><Icon name={state === "made" ? "check" : "map"} /><div className="body2">
      <b>{c.title}</b><div className="small dim"><Markdown text={c.why} /></div>
      <ul>{c.lines.map((l, i) => <li key={i}>{l.what}{l.more && <div className="small dim">{l.more}</div>}</li>)}</ul>
      {state === "open" && c.notes.map((n) => <div key={n} className="small amber">{n}</div>)}
      <div className="row wrap">
        {state === "open" && <><button className="btn sm go" disabled={busy} onClick={() => void decide(true)}>Make this change</button><button className="btn sm plain" disabled={busy} onClick={() => void decide(false)}>Leave it as it is</button></>}
        {state === "made" && <>{writing ? <span className="small purple">The planner writes the skills of “{unit}”</span> : <span className="small mint">Changed</span>}<button className="btn sm plain" onClick={() => go(`/topic/${topicId}/plan`)}>Look at the plan</button></>}
        {state === "declined" && <span className="small faint">You left it as it is</span>}
        <span className="small faint">{c.hours ? `${c.hours > 0 ? "Adds" : "Saves"} ${much}` : state === "open" ? "Takes no more time" : ""}</span>
      </div>
    </div></div>
  );
}

/** The books that the plan goes through, and what it leaves out of them. */
function Follows({ t }: { t: TopicView }) {
  const books = t.sources.filter((s) => t.planner.books.includes(s.id)), out = t.planner.leftOut;
  if (!books.length) return null;
  return (
    <div className="card"><span style={{ marginTop: 2 }}><Icon name="book" /></span><div className="body2"><div>It goes through {books.map((s, i) => <span key={s.id}>{i > 0 && " and "}<button className="link" onClick={() => openSource(t.id, s.id)}>{s.title}</button></span>)}, chapter by chapter.</div>
      {out.length > 0 && <details><summary className="small">{plural(out.length, "chapter")} left out</summary><ul className="small dim">{out.map((c) => <li key={`${c.source}${c.section}`}><button className="link" onClick={() => openSource(t.id, c.source, c.section)}>{c.title}</button>. {c.why}</li>)}</ul><p className="small faint">If you want one of them after all, question the plan and ask for it.</p></details>}</div></div>
  );
}

/** What the date asks for, against the time there is. */
function Pace({ t }: { t: TopicView }) {
  const day = new Date(`${t.until}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }), p = t.pace, much = p ? Math.max(0.5, Math.round(p.hoursWeek * 2) / 2) : 0, short = p && t.hoursWeek && much > t.hoursWeek * 1.15;
  if (!p) return <p className="small amber">You wanted to be done by {day}. Set another date under “Goal, depth and teaching”, or ask for a smaller plan.</p>;
  return <p className={`small ${short ? "amber" : "dim"}`}>To be done by {day}, it takes {much > 60 ? "more than 60 hours" : `about ${plural(much, "hour")}`} a week.{short && ` You have planned ${t.hoursWeek}. Give it more time or a later date, or ask for a plan that leaves something out.`}</p>;
}

// ── Stages and units ──────────────────────────────────────────────────────

function StagePart({ t, s, n, start }: { t: TopicView; s: Stage; n: number; start: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null), shown = open ?? start;
  const units = t.units.filter((u) => u.stageId === s.id), ids = new Set(units.map((u) => u.id)), skills = t.skillList.filter((x) => ids.has(x.unitId));
  const done = skills.filter((x) => x.atTarget).length, running = t.mode === "assessment";
  const checkpoint = () => attempt(async () => { if (await act(t.id, { type: "start", mode: "assessment", stage: s.id })) go(`/topic/${t.id}`); });
  return (
    <section className="stage">
      <button className="stagehead" aria-expanded={shown} onClick={() => setOpen(!shown)}>
        <span className={`num ${s.passed ? "mint" : start && t.plan.ok ? "purple" : ""}`}>{s.passed ? <Icon name="check" size={14} /> : n}</span>
        <span className="t">{s.title}</span><span className="small faint">{!skills.length ? plural(units.length, "unit") : t.plan.ok ? `${done} of ${plural(skills.length, "skill")}` : `${plural(units.length, "unit")}, ${plural(skills.length, "skill")}`}</span>
        <Icon name={shown ? "down" : "chevron"} size={14} />
      </button>
      {s.outcome && <p className="outcome">{s.outcome}</p>}
      {shown && <div className="units">{units.map((u) => <UnitRow key={u.id} t={t} u={u} />)}</div>}
      {t.plan.ok && t.stages.length > 1 && (s.passed ? <div className="small mint outcome">Checkpoint passed {new Date(s.passedAt!).toLocaleDateString()}</div>
        : s.checkpoint.ready ? <div className="outcome"><button className="btn sm go" disabled={running || t.live.busy} onClick={() => void checkpoint()}>Take the checkpoint of this stage</button></div>
        : shown && done > 0 && <div className="small faint outcome">Checkpoint: {s.checkpoint.left.join(", ")}.</div>)}
    </section>
  );
}

function UnitRow({ t, u }: { t: TopicView; u: Unit }) {
  const now = t.plan.ok && u.id === t.unitNow, [open, setOpen] = useState(now), [editing, setEditing] = useState(false);
  const skills = t.skillList.filter((s) => s.unitId === u.id), done = skills.filter((s) => s.atTarget).length;
  const free = t.plan.ok && !t.live.busy && t.mode !== "assessment" && t.mode !== "diagnostic";
  const begin = (test: boolean) => attempt(async () => { if (await act(t.id, { type: "unit", unitId: u.id, test })) go(`/topic/${t.id}`); });
  const find = () => attempt(async () => { await post(`/api/topics/${t.id}/search`, { wish: `Material for the unit "${u.title}". ${u.aim}` }); showIn(t.id, "library"); go(`/topic/${t.id}`); });
  return (
    <div className={`unitrow ${open ? "open" : ""}`}>
      <button className="head" aria-expanded={open} disabled={!skills.length} onClick={() => setOpen(!open)}>
        <span className="t">{u.title}{now && <span className="purple small"> · you are here</span>}</span>
        <span className="small faint">{!skills.length ? (t.planner.busy ? "waiting" : "outlined") : t.plan.ok ? `${done}/${skills.length}` : plural(skills.length, "skill")}</span>{t.plan.ok && skills.length > 0 && <Bar part={skills.reduce((n, s) => n + Math.min(s.level, t.target), 0) / (skills.length * t.target)} />}
        {u.aim && <span className="aim">{u.aim}</span>}
        {u.covers.length > 0 && <span className="aim faint">{u.covers.slice(0, 4).map((c) => c.title).join(", ")}{u.covers.length > 4 && ` and ${u.covers.length - 4} more`}</span>}
      </button>
      {open && !editing && <div className="inside">
        {skills.map((s) => <div className="pskill" key={s.id}>
          <div className="row"><b>{s.title}</b><span className="gap" />{t.plan.ok && <Meter level={s.level} target={t.target} />}</div>
          {s.description && <div className="small dim"><Markdown text={s.description} /></div>}
          <StepList steps={s.steps} />
        </div>)}
        {u.reading.length > 0 && <div className="reads"><span className="small dim">To read for it</span>{u.reading.map((r, i) => { const s = t.sources.find((x) => x.id === r.source && x.state === "ready"); return (
          <div key={i} className="row"><span className="dim"><Icon name="book" size={14} /></span><span>{s ? <button className="link" title={s.title} onClick={() => openSource(t.id, s.id, r.section ?? "")}>{r.what}</button> : r.what}<span className="small faint"> {r.why}</span></span></div>); })}</div>}
        <div className="row wrap">
          {free && done < skills.length && <><button className="btn sm" onClick={() => void begin(false)}>Work on this now</button><button className="btn sm" title="Demanding questions over the whole unit, for what you already know" onClick={() => void begin(true)}>Test me on it</button></>}
          {t.plan.ok && t.mode !== "assessment" && <button className="btn sm plain" disabled={t.search.busy} onClick={() => void find()}><Icon name="search" size={13} />Find material</button>}
          <button className="btn sm plain" onClick={() => setEditing(true)}><Icon name="edit" size={13} />Edit</button>
        </div>
      </div>}
      {open && editing && <UnitEditor t={t} u={u} onDone={() => setEditing(false)} />}
    </div>
  );
}

export function StepList({ steps }: { steps: { id: number; title: string; shown: boolean }[] }) {
  if (!steps.length) return null;
  return <ol className="steplist">{steps.map((x) => <li key={x.id} className={x.shown ? "shown" : ""} title={x.shown ? "You have shown this" : undefined}>{x.shown && <Icon name="check" size={12} />}<span>{x.title}</span></li>)}</ol>;
}

// ── Changing it by hand ───────────────────────────────────────────────────

interface EditSkill { key: string; id?: number; title: string; description: string; steps: string }
function UnitEditor({ t, u, onDone }: { t: TopicView; u: Unit; onDone: () => void }) {
  const [head, setHead] = useState({ title: u.title, aim: u.aim });
  const [skills, setSkills] = useState<EditSkill[]>(() => t.skillList.filter((s) => s.unitId === u.id).map((s) => ({ key: `s${s.id}`, id: s.id, title: s.title, description: s.description, steps: s.steps.map((x) => x.title).join("\n") })));
  const edit = (i: number, more: Partial<EditSkill>) => setSkills((all) => all.map((s, k) => (k === i ? { ...s, ...more } : s))), key = useRef(0);
  const save = () => attempt(async () => { await put(`/api/topics/${t.id}/units/${u.id}`, { ...head, skills: skills.map((s) => ({ ...s, steps: s.steps.split("\n") })) }); onDone(); });
  return (
    <div className="inside">
      <input className="input" value={head.title} aria-label="Unit" onChange={(e) => setHead({ ...head, title: e.target.value })} />
      <Editor field rows={1} topicId={t.id} value={head.aim} label="What the unit is for" placeholder="What the unit is for" onChange={(aim) => setHead((h) => ({ ...h, aim }))} />
      {skills.map((s, i) => <div className="pskill" key={s.key}>
        <div className="maprow"><input className="input" style={{ fontWeight: 600 }} value={s.title} placeholder="What you can do" aria-label="Skill" autoFocus={!s.id && !s.title} onChange={(e) => edit(i, { title: e.target.value })} />
          <IconButton name="up" label="Move up" onClick={() => { if (i) setSkills(skills.map((x, k) => (k === i ? skills[i - 1] : k === i - 1 ? s : x))); }} /><IconButton name="trash" label="Remove the skill" onClick={() => setSkills(skills.filter((_, k) => k !== i))} /></div>
        <Editor field rows={1} topicId={t.id} value={s.description} placeholder="What counts as being able to do it" label="What counts" onChange={(description) => edit(i, { description })} />
        <textarea className="input grows" rows={3} value={s.steps} placeholder="Steps, one on each line" aria-label="Steps, one on each line" onChange={(e) => edit(i, { steps: e.target.value })} />
      </div>)}
      <div className="row wrap"><button className="btn sm go" onClick={() => void save()}>Save</button><button className="btn sm plain" onClick={onDone}>Cancel</button><button className="btn sm plain" onClick={() => setSkills([...skills, { key: `n${++key.current}`, title: "", description: "", steps: "" }])}><Icon name="plus" size={13} />Skill</button><span className="small faint">Steps you have shown stay shown as long as their wording stays.</span></div>
    </div>
  );
}

interface EditStage { id?: number; title: string; outcome: string; units: { id?: number; title: string; aim: string }[] }
function OutlineEditor({ t, onClose }: { t: TopicView; onClose: () => void }) {
  const [stages, setStages] = useState<EditStage[]>(() => {
    const own = t.stages.map((s) => ({ id: s.id, title: s.title, outcome: s.outcome, units: t.units.filter((u) => u.stageId === s.id).map((u) => ({ id: u.id, title: u.title, aim: u.aim })) }));
    return own.length ? own : [{ title: "First stage", outcome: "", units: t.units.map((u) => ({ id: u.id, title: u.title, aim: u.aim })) }];
  });
  const edit = (f: (s: EditStage[]) => void) => { const next = structuredClone(stages); f(next); setStages(next); };
  const swap = (list: unknown[], a: number) => { if (a > 0) [list[a - 1], list[a]] = [list[a], list[a - 1]]; };
  const save = () => attempt(async () => { await put(`/api/topics/${t.id}/outline`, { stages }); onClose(); });
  return (
    <Dialog title="Stages and units" onClose={onClose}>
      <p className="dim small">Removing a unit also removes its skills from the reviews. A new unit is written out by the planner, or by you.</p>
      {stages.map((s, i) => <div key={s.id ?? `n${i}`} style={{ display: "grid", gap: 6 }}>
        <div className="maprow"><input className="input" style={{ fontWeight: 600 }} value={s.title} placeholder="Stage" aria-label="Stage" autoFocus={!s.id && !s.title} onChange={(e) => edit((x) => { x[i].title = e.target.value; })} /><IconButton name="up" label="Move the stage up" onClick={() => edit((x) => swap(x, i))} /><IconButton name="trash" label="Remove the stage" onClick={() => edit((x) => { x.splice(i, 1); })} /></div>
        <textarea className="input grows" rows={1} value={s.outcome} placeholder="What you can do at the end of it" aria-label="What you can do at the end of it" onChange={(e) => edit((x) => { x[i].outcome = e.target.value; })} />
        {s.units.map((u, k) => <div className="maprow" key={u.id ?? `n${k}`} style={{ paddingLeft: 14 }}><input className="input" value={u.title} placeholder="Unit" aria-label="Unit" autoFocus={!u.id && !u.title && !!s.title} onChange={(e) => edit((x) => { x[i].units[k].title = e.target.value; })} />
          <IconButton name="up" label="Move up" onClick={() => edit((x) => { if (k) swap(x[i].units, k); else if (i) x[i - 1].units.push(...x[i].units.splice(0, 1)); })} /><IconButton name="trash" label="Remove the unit" onClick={() => edit((x) => { x[i].units.splice(k, 1); })} /></div>)}
        <button className="btn sm plain" style={{ justifySelf: "start", marginLeft: 8 }} onClick={() => edit((x) => { x[i].units.push({ title: "", aim: "" }); })}><Icon name="plus" size={13} />Unit</button>
      </div>)}
      <button className="btn sm plain" style={{ justifySelf: "start" }} onClick={() => edit((x) => { x.push({ title: "", outcome: "", units: [{ title: "", aim: "" }] }); })}><Icon name="plus" size={13} />Stage</button>
      <div className="ends"><button className="btn plain" onClick={onClose}>Cancel</button><button className="btn go" onClick={() => void save()}>Save</button></div>
    </Dialog>
  );
}
