import { useEffect, useRef, useState, type ReactNode } from "react";
import { TodayTools } from "./additions.tsx";
import { addFile, get, post, put, SOURCES } from "./api.ts";
import { Bar, Dot } from "./app.tsx";
import { Editor, type EditorHandle } from "./editor/editor.tsx";
import { Icon, Logo } from "./icons.tsx";
import { describe } from "./pane.tsx";
import { attempt, go, toast, useStore } from "./store.ts";
import type { Choice, Source } from "./types.ts";
import { act, ago, inDays, ModelPicker, modeName, openSource, plural, Select, sourceIcon } from "./ui.tsx";
import { plainLine } from "../../shared/markup.ts";

const Sheet = ({ children }: { children: ReactNode }) => <div className="pagewrap"><div className="sheet">{children}</div></div>;

/** Something half written stays when another page is opened in between. */
function useKept<T>(key: string, start: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => { try { return { ...start, ...JSON.parse(sessionStorage.getItem(key) ?? "{}") }; } catch { return start; } });
  return [v, (next) => { setV(next); sessionStorage.setItem(key, JSON.stringify(next)); }];
}

// ── Today ─────────────────────────────────────────────────────────────────

export function Today() {
  const app = useStore((s) => s.app)!, [kept, keep] = useKept("start", { text: "" }), box = useRef<EditorHandle>(null);
  const topics = app.topics.filter((t) => t.state !== "archived"), due = topics.filter((t) => t.due && t.mode !== "assessment" && t.mode !== "diagnostic");
  const going = topics.filter((t) => !due.includes(t)).slice(0, 6), cards = app.cards.due + app.cards.fresh;
  const review = async (id: number, open: boolean) => { if (open || await act(id, { type: "start", mode: "review" })) go(`/topic/${id}`); };
  const begin = () => { if (!kept.text.trim()) { box.current?.focus(); return; } sessionStorage.setItem("new", JSON.stringify({ about: kept.text, name: null })); keep({ text: "" }); go("/new"); };
  return (
    <Sheet>
      <NoAccount />
      <section>
        <h1>{topics.length ? "What do you want to understand?" : "Learn something by working it out"}</h1>
        {!topics.length && <p className="lead">Name anything: a proof, a language, a chord progression, a paper. It can take an evening or two years. You get a plan down to the single steps, and a tutor who asks instead of telling. What you have shown comes back for review days and weeks later, until it stays.</p>}
        <div className="start">
          <Editor handle={box} autoFocus={innerWidth > 800} quick value={kept.text} onChange={(text) => keep({ text })} onSend={begin} rows={topics.length ? 1 : 3} label="What you want to learn" placeholder={"A topic, a skill or a question.\nThe more you say about what it is for, the better the plan fits."} />
          <button className="send" title={app.prefs.enter === "send" ? "Go on (Enter)" : "Go on (Ctrl+Enter)"} aria-label="Go on" onClick={begin}><Icon name="chevron" /></button>
        </div>
      </section>
      {(due.length > 0 || cards > 0) && <section><h2>Due today</h2><div className="list">{due.map((t) => (
        <div className="item2" key={t.id}><span className="grow"><span className="t">{t.title}</span><span className="small amber">{plural(t.due, "skill")} to recall</span></span>
          <button className="btn" onClick={() => go(`/topic/${t.id}`)}>Open</button><button className="btn go" disabled={t.busy} onClick={() => void review(t.id, t.mode === "review")}>{t.mode === "review" ? "Go on" : "Review"}</button></div>
      ))}{cards > 0 && <div className="item2"><span className="grow"><span className="t">Memory cards</span><span className="small faint">{[app.cards.due && `${app.cards.due} due`, app.cards.fresh && `${app.cards.fresh} new`].filter(Boolean).join(", ")}</span></span><button className={`btn ${due.length ? "" : "go"}`} onClick={() => go("/cards")}>Go over them</button></div>}</div></section>}
      {going.length > 0 && <section><h2>Go on</h2><div className="list">{going.map((t) => (
        <button className="item2" key={t.id} onClick={() => go(`/topic/${t.id}`)}><Dot topic={t} /><span className="grow"><span className="t">{t.title}</span>
          <span className="small faint">{[t.plan.state !== "none" && !t.plan.ok ? (t.plan.state === "asking" ? "The planner has questions for you" : t.plan.busy ? "The plan is being made" : t.plan.state === "ready" ? "The plan is ready to look at" : "The plan isn't finished") : t.busy ? "The tutor is working" : t.waiting ? "A question is waiting for you" : t.mode ? modeName(t.mode, t.checkpoint) : "", t.plan.ok ? t.place : "", t.skills && (t.plan.ok || t.plan.state === "none") ? `${t.atTarget} of ${plural(t.skills, "skill")} at your goal` : "", t.nextDue ? `next review ${inDays(t.nextDue)}` : ""].filter(Boolean).join(" · ") || "Not started"}</span></span>
          {t.skills > 0 && <Bar part={t.progress} />}<span className="small faint" style={{ width: 52, textAlign: "right" }}>{ago(t.touchedAt)}</span></button>
      ))}</div></section>}
      <TodayTools />
      {app.workshop.ideas > 0 && <section><button className="item2" onClick={() => go("/workshop")}><span className="dim"><Icon name="spark" /></span><span className="dim">{plural(app.workshop.ideas, "idea")} for improving this app {app.workshop.ideas === 1 ? "is" : "are"} waiting for your decision</span></button></section>}
    </Sheet>
  );
}

/** Without a signed-in account nothing works, so this comes first. */
function NoAccount() {
  const app = useStore((s) => s.app)!;
  const mine = app.accounts.find((a) => a.id === app.choices.tutor.accountId);
  if (!mine || mine.signedIn !== false || mine.busy) return null;
  const others = app.accounts.filter((a) => a.signedIn);
  return (
    <div className="problem limit"><div><b>{mine.installed ? `${mine.name} isn't signed in` : `${mine.name} isn't installed`}</b><div className="dim small">The tutor runs on one of your own accounts.{others.length ? " Choose one that is ready." : ""}</div></div>
      <div className="row wrap">{others.map((a) => <button key={a.id} className="btn sm" onClick={() => void attempt(() => put("/api/choice/tutor", { choice: { accountId: a.id, model: "", effort: "" } }))}><Logo provider={a.provider} />Use {a.name}</button>)}
        {mine.installed && <button className="btn sm" onClick={() => void attempt(() => post(`/api/accounts/${mine.id}/signin`))}>Sign in to {mine.name}</button>}<button className="btn sm plain" onClick={() => go("/settings")}>Settings</button></div></div>
  );
}

// ── New topic ─────────────────────────────────────────────────────────────

/** The first line names the topic. What follows says what it is for. */
export function nameOf(about: string, name: string | null = null): { title: string; goal: string } {
  const all = about.trim(), cut = all.indexOf("\n"), line = plainLine(cut < 0 ? all : all.slice(0, cut)), rest = cut < 0 ? "" : all.slice(cut + 1).trim();
  if (name?.trim()) return { title: name.trim(), goal: line === name.trim() ? rest : all };
  if (line.length <= 90) return { title: line, goal: rest };
  const short = line.slice(0, 80), at = Math.max(short.lastIndexOf(" "), 40);
  return { title: `${short.slice(0, at).replace(/[\s,;:.]+$/, "")}…`, goal: all };
}
const EMPTY = { about: "", name: null as string | null, background: "", target: "4", links: "", begin: "plan", hoursWeek: "" };

export function NewTopic() {
  const app = useStore((s) => s.app)!, asked = useStore((s) => new URLSearchParams(s.route.split("?")[1]).get("title"));
  const [form, setForm] = useKept("new", EMPTY), [files, setFiles] = useState<File[]>([]), [choice, setChoice] = useState<Choice | null>(null), [busy, setBusy] = useState(false);
  const now = useRef(form);
  now.current = form;
  const put1 = (more: Partial<typeof form>) => setForm({ ...now.current, ...more });
  useEffect(() => { if (asked) put1({ about: asked, name: null }); }, [asked]);
  const { title, goal } = nameOf(form.about, form.name), links = form.links.split(/\s+/).filter(Boolean);
  const start = async () => {
    if (!title || busy) return;
    setBusy(true);
    await attempt(async () => {
      const hold = files.length > 0 || links.length > 0;
      const r = await post("/api/topics", { title, goal, background: form.background, target: Number(form.target), hoursWeek: form.hoursWeek, plan: form.begin === "plan", choice, hold });
      const failed: string[] = [];
      for (const url of links) await post(`/api/topics/${r.id}/sources`, { url }).catch((e: Error) => failed.push(`${url}: ${e.message}`));
      for (const f of files) await addFile(r.id, f).catch((e: Error) => failed.push(`${f.name}: ${e.message}`));
      if (failed.length) toast(`Couldn't be added. ${failed.join(" ")}`, true);
      if (hold) await (form.begin === "plan" ? post(`/api/topics/${r.id}/plan`, {}) : post(`/api/topics/${r.id}/act`, { type: "go" }));
      sessionStorage.removeItem("new");
      go(`/topic/${r.id}`);
    });
    setBusy(false);
  };
  return (
    <Sheet>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 20 }}>
        <h1>Learn something new</h1>
        <div className="field"><span>What do you want to learn, and what do you want to be able to do with it?</span><Editor field autoFocus rows={5} value={form.about} onChange={(about) => put1({ about })} onSend={() => void start()} label="What you want to learn" placeholder={"Read and write proofs in real analysis\n\nI want to follow a first graduate course, and I keep getting stuck where a proof needs an idea."} /></div>
        {(title || form.name !== null) && <label className="field"><span>Name of the topic</span><input className="input" value={form.name ?? title} placeholder={title} onChange={(e) => put1({ name: e.target.value })} /></label>}
        <div className="field"><span>What do you already know that is close to it? (optional)</span><Editor field rows={2} value={form.background} onChange={(background) => put1({ background })} onSend={() => void start()} label="What you already know" /></div>
        <div className="field"><span>How deep?</span><div className="row wrap"><Select label="Depth" value={form.target} options={[["4", "Do it on my own"], ["5", "Teach it to others"]]} onChange={(target) => put1({ target })} /><span className="small faint">{form.target === "5" ? "Every skill also needs an edge case and an explanation from memory." : "Every skill needs three answers without help, one of them from memory."}</span></div></div>
        <div className="field"><span>How do you want to begin?</span><div className="row wrap"><Select label="Beginning" value={form.begin} options={[["plan", "With a learning plan"], ["quick", "Right away"]]} onChange={(begin) => put1({ begin })} />{form.begin === "plan" && <label className="row"><input className="input" style={{ width: 56, padding: "4px 8px" }} inputMode="decimal" value={form.hoursWeek} onChange={(e) => put1({ hoursWeek: e.target.value })} aria-label="Hours a week" /><span className="small dim">hours a week (optional)</span></label>}</div>
          <span className="small faint">{form.begin === "plan" ? "A planner works out the whole way to your goal, from a few skills to several hundred, each with its steps. You look it over before you start." : "For something small. The tutor asks a few questions and sketches a short map."}</span></div>
        <div className="field"><span>Do you have material you want to work through? (optional)</span>
          <div className="row" style={{ alignItems: "flex-start" }}><textarea className="input grows" rows={1} value={form.links} onChange={(e) => put1({ links: e.target.value })} placeholder="Links to pages, PDFs, papers or videos, one on each line" aria-label="Links to material" />
            <label className="btn" style={{ cursor: "pointer" }}><Icon name="doc" />Files<input type="file" accept={SOURCES} multiple hidden onChange={(e) => { setFiles([...files, ...(e.target.files ?? [])]); e.target.value = ""; }} /></label></div>
          {files.length > 0 && <div className="chips">{files.map((f, i) => <button key={i} className="chip" title="Remove" onClick={() => setFiles(files.filter((_, k) => k !== i))}><span>{f.name}</span><Icon name="close" size={11} /></button>)}</div>}</div>
        <div className="row"><button className="btn go" disabled={busy || !title} onClick={() => void start()}>{busy ? "Preparing" : "Start"}</button><span className="gap" /><span className="small faint">Tutor</span><ModelPicker right up choice={choice ?? app.choices.tutor} onPick={setChoice} /></div>
      </div>
    </Sheet>
  );
}

// ── Library over all topics ───────────────────────────────────────────────

export function LibraryPage() {
  const app = useStore((s) => s.app), [list, setList] = useState<Source[] | null>(null), [find, setFind] = useState("");
  useEffect(() => { void attempt(async () => setList(await get("/api/sources"))); }, [app]);
  const shown = list?.filter((s) => `${s.title} ${s.byline} ${s.topic} ${s.url}`.toLowerCase().includes(find.toLowerCase())) ?? [];
  return (
    <Sheet>
      <section><h1>Library</h1><p className="lead">Everything you read from, sorted by topic. Add and find material in a topic's own library.</p>{!!list?.length && <input className="input" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Filter by title, author or topic" aria-label="Filter" />}</section>
      {[...Map.groupBy(shown, (s) => s.topic_id)].map(([id, items]) => <section key={id}><h2>{items[0].topic}</h2><div className="list">{items.map((s) => <button className="item2" key={s.id} onClick={() => openSource(id, s.id)}><span className="dim"><Icon name={sourceIcon(s.kind)} /></span><span className="grow"><span className="t">{s.title}</span><span className="small faint">{describe(s)}</span></span><span className="small faint">{ago(s.created_at)}</span></button>)}</div></section>)}
      {list && !shown.length && <p className="dim">{list.length ? "Nothing matches." : "No sources yet."}</p>}
    </Sheet>
  );
}
