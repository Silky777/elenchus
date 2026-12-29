import { useEffect, useRef, useState, type ReactNode } from "react";
import { addressesIn, pointsAt } from "../../shared/book.ts";
import { addFile, del, get, patch, post } from "./api.ts";
import { Chosen, FileButton, handed, useDrop, useFiles } from "./books.tsx";
import { Editor } from "./editor/editor.tsx";
import { Icon } from "./icons.tsx";
import { describe } from "./pane.tsx";
import { attempt, go, toast, useKept, useLocal, useStore } from "./store.ts";
import type { Choice, Source } from "./types.ts";
import { ago, IconButton, ModelPicker, openSource, Select, sourceIcon, Until } from "./ui.tsx";
import { plainLine } from "../../shared/markup.ts";

const Sheet = ({ children }: { children: ReactNode }) => <div className="pagewrap"><div className="sheet">{children}</div></div>;

// ── New topic ─────────────────────────────────────────────────────────────

/** The first line names the topic. What follows says what it is for. */
export function nameOf(about: string, name: string | null = null): { title: string; goal: string } {
  const all = about.trim(), cut = all.indexOf("\n"), line = plainLine(cut < 0 ? all : all.slice(0, cut)), rest = cut < 0 ? "" : all.slice(cut + 1).trim();
  if (name?.trim()) return { title: name.trim(), goal: line === name.trim() ? rest : all };
  if (line.length <= 90) return { title: line, goal: rest };
  const short = line.slice(0, 80), at = Math.max(short.lastIndexOf(" "), 40);
  return { title: `${short.slice(0, at).replace(/[\s,;:.]+$/, "")}…`, goal: all };
}
const EMPTY = { about: "", name: null as string | null, background: "", target: "5", links: "", begin: "plan", hoursWeek: "", until: "" };
const ASK: Record<string, string> = { little: "One round with the most important questions.", needed: "Up to two rounds. It asks only what would change the plan.", thorough: "Up to five rounds, with small tasks that show where you stand. You can stop at any time and have the plan made." };

export function NewTopic() {
  const app = useStore((s) => s.app)!, route = useStore((s) => s.route), query = new URLSearchParams(route.split("?")[1]), asked = query.get("title"), book = Number(query.get("book")) || 0;
  const [form, setForm] = useKept("new", EMPTY), [files, setFiles] = useState(handed.files), [given, setGiven] = useState<{ id: number; title: string } | null>(null), [choice, setChoice] = useState<Choice | null>(null), [busy, setBusy] = useState(""), [asking, setAsking] = useLocal("asking", "thorough");
  const now = useRef(form);
  now.current = form;
  const put1 = (more: Partial<typeof form>) => setForm({ ...now.current, ...more }), attach = (list: File[]) => { handed.files = list; setFiles(list); };
  const { over, on } = useDrop((list) => attach([...handed.files, ...list]));
  useEffect(() => { if (asked) put1({ about: asked, name: null }); }, [asked]);
  useEffect(() => { if (book) void get("/api/sources").then((all: Source[]) => { const s = all.find((x) => x.id === book); if (s) { setGiven({ id: s.id, title: s.title }); put1({ about: "", name: null }); } }, () => {}); }, [book]);

  // "Teach me this textbook": the book gives the topic its name, and the plan goes through all of it.
  const inside = addressesIn(form.about), links = [...new Set([...inside.links, ...form.links.split(/\s+/).filter(Boolean)])], material = !!given || files.length > 0 || links.length > 0;
  const at = pointsAt(inside.rest, material), whole = material && (!!at || !inside.rest), missing = !material && (at === "it" || (query.has("book") && !inside.rest)), named = nameOf(inside.rest, form.name);
  const title = form.name?.trim() || (whole ? given?.title ?? files[0]?.name.replace(/\.[^.]+$/, "") ?? links[0] : missing ? "" : named.title), goal = whole ? inside.rest : named.goal;
  const start = async () => {
    if (!title || busy) return;
    setBusy("Preparing");
    await attempt(async () => {
      const r = await post("/api/topics", { title, goal, background: form.background, target: Number(form.target), hoursWeek: form.hoursWeek, until: form.until, asking, plan: form.begin === "plan", choice, hold: material });
      const got: { id: number; title: string }[] = [], failed: string[] = [];
      const add = async (name: string, work: () => Promise<{ id: number; title: string }>) => { setBusy(`Reading ${name}`); await work().then((s) => got.push(s), (e: Error) => failed.push(`${name}: ${e.message}`)); };
      if (given) await add(given.title, () => post(`/api/topics/${r.id}/sources`, { from: given.id }));
      for (const f of files) await add(f.name, () => addFile(r.id, f));
      for (const url of links) await add(url, () => post(`/api/topics/${r.id}/sources`, { url }));
      if (failed.length) toast(`Couldn't be added. ${failed.join(" ")}`, true);
      if (whole && !got.length) { await del(`/api/topics/${r.id}`); return; }
      if (whole && !form.name?.trim()) await patch(`/api/topics/${r.id}`, { title: got.length > 1 ? `${got[0].title} and ${got.length - 1} more` : got[0].title });
      if (form.begin === "plan" && whole) await post(`/api/topics/${r.id}/plan/books`, { books: got.map((s) => s.id) });
      else if (material) await (form.begin === "plan" ? post(`/api/topics/${r.id}/plan`, {}) : post(`/api/topics/${r.id}/act`, { type: "go" }));
      sessionStorage.removeItem("new");
      handed.files = [];
      go(`/topic/${r.id}`);
    });
    setBusy("");
  };
  return (
    <Sheet>
      <div className={`drops ${over ? "drop" : ""}`} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 20 }} {...on}>
        <h1>{given ? `Learn “${given.title}”` : "Learn something new"}</h1>
        <div className="field"><span>{given ? "What do you want from it? (optional)" : "What do you want to learn, and what do you want to be able to do with it?"}</span><Editor field autoFocus rows={given ? 3 : 5} value={form.about} onChange={(about) => put1({ about })} onSend={() => void start()} label="What you want to learn" placeholder={given ? "All of it, and be able to explain it to someone else. Or say which parts matter most to you, and what for." : "Read and write proofs in real analysis\n\nI want to follow a first graduate course, and I keep getting stuck where a proof needs an idea."} /></div>
        <div className="field">{missing || (at === "more" && !material) ? <span className="amber">Which one? Add the file or a link to it. If you don't have it yet, write its title above instead, and the planner asks you for it.</span> : <span>Do you have books or other material for it? (optional)</span>}
          <div className="row" style={{ alignItems: "flex-start" }}><textarea className="input grows" rows={1} value={form.links} onChange={(e) => put1({ links: e.target.value })} placeholder="Links to pages, PDFs, papers or videos, one on each line" aria-label="Links to material" />
            <FileButton className={`btn ${missing ? "go" : ""}`} onFiles={(l) => attach([...files, ...l])}><Icon name="book" />Books and files</FileButton></div>
          {given && <div className="chips"><button type="button" className="chip" title="Take it out" onClick={() => { setGiven(null); go("/new"); }}><Icon name="book" size={12} /><span>{given.title}</span><Icon name="close" size={11} /></button></div>}<Chosen files={files} onChange={attach} />
          <span className="small faint">EPUB, PDF, Word, web pages and text. You can also drop them anywhere on this page. Add a textbook and write “Teach me this textbook”, and the plan follows it chapter by chapter.</span></div>
        {(title || form.name !== null) && <label className="field"><span>Name of the topic</span><input className="input" value={form.name ?? (whole && !given ? "" : title)} placeholder={whole && !given ? "The title of the book" : title} onChange={(e) => put1({ name: e.target.value })} /></label>}
        <div className="field"><span>What do you already know that is close to it? (optional)</span><Editor field rows={2} value={form.background} onChange={(background) => put1({ background })} onSend={() => void start()} label="What you already know" /></div>
        <div className="field"><span>How deep?</span><div className="row wrap"><Select label="Depth" value={form.target} options={[["5", "Teach it to others"], ["4", "Do it on my own"]]} onChange={(target) => put1({ target })} /><span className="small faint" style={{ flex: "1 1 260px" }}>{form.target === "5" ? "You really know what you can teach. Every skill takes an edge case and an explanation from memory, to someone who doesn't know it yet." : "Every skill takes three answers without help, one of them from memory."}</span></div></div>
        <div className="field"><span>How do you want to begin?</span><div className="row wrap"><Select label="Beginning" value={form.begin} options={[["plan", "With a learning plan"], ["quick", "Right away"]]} onChange={(begin) => put1({ begin })} />{form.begin === "plan" && <label className="row"><input className="input" style={{ width: 56, padding: "4px 8px" }} inputMode="decimal" value={form.hoursWeek} onChange={(e) => put1({ hoursWeek: e.target.value })} aria-label="Hours a week" /><span className="small dim">hours a week (optional)</span></label>}{form.begin === "plan" && <Until value={form.until} onChange={(until) => put1({ until })} />}</div>
          <span className="small faint">{form.begin === "plan" ? whole ? "A planner goes through all chapters and works out the way, each skill with its steps. You look it over before you start." : "A planner works out the whole way to your goal, from a few skills to several hundred, each with its steps. You look it over before you start." : "For something small. The tutor asks a few questions and sketches a short map."}</span></div>
        {form.begin === "plan" && <div className="field"><span>How much may the planner ask you first?</span><div className="row wrap"><Select label="How much the planner asks" value={asking} options={[["little", "A little"], ["needed", "What it needs"], ["thorough", "A lot"]]} onChange={setAsking} /><span className="small faint" style={{ flex: "1 1 260px" }}>{ASK[asking]}</span></div></div>}
        <div className="row wrap"><button className="btn go" disabled={!!busy || !title} onClick={() => void start()}>Start</button>{busy && <span className="small purple cut">{busy}</span>}<span className="gap" /><span className="small faint">Tutor</span><ModelPicker right up choice={choice ?? app.choices.tutor} now={app.auto.tutor} onPick={setChoice} /></div>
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
      <section><h1>Library</h1><p className="lead">Everything you read from, sorted by topic. Books keep your place, your marks and your notes.</p><Add />{!!list?.length && <input className="input" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Filter by title, author or topic" aria-label="Filter" />}</section>
      {[...Map.groupBy(shown, (s) => s.topic_id)].map(([id, items]) => <section key={id}><h2>{items[0].topic}</h2><div className="list">{items.map((s) => <div className="row" key={s.id}><button className="item2" onClick={() => openSource(id, s.id)}><span className="dim"><Icon name={sourceIcon(s.kind)} /></span><span className="grow"><span className="t">{s.title}</span><span className="small faint">{describe(s)}</span></span><span className="small faint">{ago(s.created_at)}</span></button>{s.kind !== "video" && <IconButton name="teach" label="Learn all of it, as a topic of its own" onClick={() => go(`/new?book=${s.id}`)} />}</div>)}</div></section>)}
      {list && !shown.length && <p className="dim">{list.length ? "Nothing matches." : "No sources yet."}</p>}
    </Sheet>
  );
}

/** Books and files go into the library of one topic, where its tutor can use them. */
function Add() {
  const app = useStore((s) => s.app)!, last = useStore((s) => s.last), topics = app.topics.filter((t) => t.state !== "archived"), [to, setTo] = useState(0);
  const id = to || (topics.some((t) => t.id === last) ? last : topics[0]?.id ?? 0), { busy, add } = useFiles(id), [over, setOver] = useState(false);
  if (!id) return null;
  const take = async (files: File[]) => { const r = await add(files); if (r) toast(`“${r.title}” is in the library.`, false, { name: "Open", run: () => openSource(id, r.id) }); };
  return (
    <div className={`card dropzone ${over ? "drop" : ""}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void take([...e.dataTransfer.files]); }}>
      <Icon name="book" /><div className="body2"><div className="row wrap"><FileButton disabled={!!busy} onFiles={(l) => void take(l)}>{busy || "Add books and files"}</FileButton>
        {topics.length > 1 && <label className="row"><span className="small dim">to</span><select className="input" style={{ width: "auto", maxWidth: 260, padding: "3px 8px" }} value={id} onChange={(e) => setTo(Number(e.target.value))}>{topics.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select></label>}
        <span className="small faint">EPUB, PDF, Word, web pages or text. You can also drop them here.</span></div></div></div>
  );
}
