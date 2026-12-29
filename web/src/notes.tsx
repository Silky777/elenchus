import { useEffect, useMemo, useRef, useState } from "react";
import { del, get, patch, post } from "./api.ts";
import { CardDialog } from "./cards.tsx";
import { Insert } from "./composer.tsx";
import { Editor, type EditorHandle } from "./editor/editor.tsx";
import { Icon } from "./icons.tsx";
import { Markdown, Place } from "./markdown.tsx";
import { attempt, go, toast, useStore } from "./store.ts";
import type { NoteRow, NoteView, TopicView } from "./types.ts";
import { plainLine } from "../../shared/markup.ts";
import { ago, Dialog, IconButton, Item, openSource, PickedBar, plural, Popup, Sure, usePicked } from "./ui.tsx";
import { jumpTo } from "./vault.ts";
import { Veil } from "./veil.tsx";

// ── The notebook ──────────────────────────────────────────────────────────

/** All notes on the left, the open one beside it. */
export function NotebookPage() {
  const route = useStore((s) => s.route), index = useStore((s) => s.index), topics = useStore((s) => s.app)!.topics;
  const [path, ask] = route.split("?"), id = Number(path.split("/")[2]) || null, params = new URLSearchParams(ask), wanted = params.get("q");
  const [q, setQ] = useState(wanted ?? ""), [list, setList] = useState<NoteRow[] | null>(null), [topicId, setTopic] = useState(0), field = useRef<HTMLInputElement>(null);
  useEffect(() => { if (wanted !== null) setQ(wanted); }, [wanted]);
  useEffect(() => { const t = setTimeout(() => void attempt(async () => setList(await get(`/api/notes?q=${encodeURIComponent(q)}${topicId ? `&topic=${topicId}` : ""}`))), q ? 150 : 0); return () => clearTimeout(t); }, [q, topicId, index]);
  const groups = useMemo(() => [...Map.groupBy(list ?? [], (n) => n.topicId)], [list]);
  const tags = useMemo(() => { const n = new Map<string, number>(); for (const x of list ?? []) for (const t of x.tags) n.set(t, (n.get(t) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1]).slice(0, 14); }, [list]);
  const home = topicId || topics.find((t) => t.state !== "archived")?.id;
  const fresh = (to: number) => attempt(async () => { const n = await post(`/api/topics/${to}/notes`, { title: "Untitled" }); go(`/notebook/${n.id}?new`); });
  const [files, setFiles] = useState<File[]>([]), choose = useRef<HTMLInputElement>(null);
  const take = (to: number, list: File[]) => attempt(async () => {
    setFiles([]);
    const r = await post(`/api/topics/${to}/notes/files`, { files: await Promise.all(list.map(async (f) => ({ title: f.name.replace(/\.\w+$/, ""), text: await f.text() }))) });
    toast(r.added ? `${plural(r.added, "note")} added.` : "These notes are here already.");
  });
  const out = () => attempt(async () => { const r = await post("/api/vault"); toast(`${plural(r.notes, "note")} written to ${r.folder}. You can open that folder in Obsidian.`); });
  return (
    <div className={`shop vault ${id ? "reading" : ""}`}>
      <div className="left">
        <div className="top">
          <div className="row"><b style={{ flex: 1 }}>Notebook</b>
            {topics.length > 1 && !topicId ? <Popup className="down right scrolls" button={(open) => <IconButton name="plus" label="New note" onClick={open} />}>{(close) => <><div className="small faint" style={{ padding: "4px 10px" }}>In which topic?</div>{topics.filter((t) => t.state !== "archived").map((t) => <button className="item" key={t.id} onClick={() => { close(); void fresh(t.id); }}>{t.title}</button>)}</>}</Popup>
              : home && <IconButton name="plus" label="New note" onClick={() => void fresh(home)} />}
            <Popup className="down right" button={(open) => <IconButton name="dots" label="More" onClick={open} />}>{(close) => <><Item icon="up" onClick={() => { close(); choose.current?.click(); }}>Take in Markdown files</Item><Item icon="doc" onClick={() => { close(); void out(); }}>Write all notes out for Obsidian</Item></>}</Popup>
            <input ref={choose} type="file" accept=".md,.markdown,.txt" multiple hidden onChange={(e) => { const list = [...(e.target.files ?? [])]; e.target.value = ""; if (!list.length) return; if (home && (topicId || topics.length === 1)) void take(home, list); else setFiles(list); }} />
          </div>
          <input ref={field} className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search, or #tag" aria-label="Search your notes" />
          {topics.length > 1 && <select className="input" value={topicId} aria-label="Topic" onChange={(e) => setTopic(Number(e.target.value))}><option value={0}>All topics</option>{topics.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select>}
          {tags.length > 0 && <div className="chips">{tags.map(([t, n]) => <button key={t} className={`chip ${q.includes(`#${t}`) ? "on" : ""}`} onClick={() => setQ(q.includes(`#${t}`) ? q.replace(`#${t}`, "").trim() : `${q} #${t}`.trim())}>#{t}<span className="faint">{n}</span></button>)}</div>}
        </div>
        <div className="list2">
          {groups.map(([tid, notes]) => <div key={tid}><div className="pane-head" style={{ padding: "0 10px" }}><span className="cut">{notes[0].topic}</span>{notes[0].covered && <span title="A question is waiting there" className="faint"><Icon name="eye" size={13} /></span>}</div>{notes.map((n) => <Line key={n.id} n={n} on={n.id === id} onOpen={() => go(`/notebook/${n.id}`)} />)}</div>)}
          {list && !list.length && <p className="small faint" style={{ padding: "6px 10px" }}>{q ? "No note has that. Notes of a topic where a question is waiting aren't searched." : "Nothing here yet. Keep a passage while you read, write a note beside a lesson, or write down what you know when you finish a session."}</p>}
        </div>
      </div>
      {files.length > 0 && <Dialog title={`Add ${plural(files.length, "note")} to which topic?`} onClose={() => setFiles([])}><div className="list">{topics.filter((t) => t.state !== "archived").map((t) => <button className="item2" key={t.id} onClick={() => void take(t.id, files)}><span className="t">{t.title}</span></button>)}</div></Dialog>}
      <div className="work">{id ? <Note key={id} id={id} heading={params.get("at") ?? ""} fresh={params.has("new")} onBack={() => go("/notebook")} /> : <div style={{ gap: 14 }}>
        <h1>Notebook</h1>
        <p className="dim" style={{ maxWidth: "62ch" }}>Your own words, in all topics. Notes are written like in Obsidian and link to each other.</p>
        <ul className="dim how"><li><code>[[</code> links to a note, a source, a skill or a unit. A link to a note that doesn't exist yet makes it.</li><li><code>#tag</code> sorts across topics.</li><li><code>$x^2$</code> is a formula, <code>- [ ]</code> a task, <code>&gt; [!tip]</code> a box, <code>![[Note]]</code> shows one note inside another.</li><li><code>front :: back</code> on a line of its own makes a memory card, and <code>:::</code> one for each direction.</li></ul>
        <p className="small faint" style={{ maxWidth: "62ch" }}>Notes of a topic are covered while a question is waiting there. You can open them, and the app records it.</p>
      </div>}</div>
    </div>
  );
}

function Line({ n, on, onOpen }: { n: NoteRow; on?: boolean; onOpen: () => void }) {
  return (
    <button className={`idea ${on ? "on" : ""}`} onClick={onOpen}>
      <span className="row" style={{ gap: 6 }}>{n.pinned && <span className="purple"><Icon name="pin" size={12} /></span>}<span className="cut" style={{ flex: 1 }}>{n.title}</span><span className="small faint">{ago(n.updatedAt)}</span></span>
      {n.excerpt && n.excerpt !== n.title && <span className="s"><span className="cut">{n.excerpt}</span></span>}
    </button>
  );
}

// ── One note ──────────────────────────────────────────────────────────────

/** Saved while you write. */
export function Note({ id, heading = "", fresh, onBack, narrow }: { id: number; heading?: string; fresh?: boolean; onBack: () => void; narrow?: boolean }) {
  const [n, setN] = useState<NoteView | null>(null), [problem, setProblem] = useState(""), [title, setTitle] = useState(""), [text, setText] = useState(""), [reading, setReading] = useState(false), [state, setState] = useState("");
  const [links, setLinks] = useState<NoteView["backlinks"]>([]), [cards, setCards] = useState(0), [card, setCard] = useState<string | null>(null);
  const save = useRef<ReturnType<typeof setTimeout>>(undefined), pending = useRef<{ title?: string; text?: string }>({}), box = useRef<HTMLDivElement>(null), editor = useRef<EditorHandle>(null);
  const { picked, look, clear } = usePicked(box), topic = useStore((s) => s.app!.topics.find((t) => t.id === n?.topicId)), topics = useStore((s) => s.app)!.topics, wide = useStore((s) => s.index);
  const load = () => get(`/api/notes/${id}`).then((x: NoteView) => { setN(x); setTitle(x.given || (x.text ? "" : x.title)); setText(x.text); setLinks(x.backlinks); setCards(x.cards); setProblem(""); }, (e: Error) => setProblem(e.message));
  useEffect(() => { void load(); }, [id]);
  // Links from other notes may have come or gone, but what is being written here stays.
  useEffect(() => { if (n) get(`/api/notes/${id}`).then((x: NoteView) => setLinks(x.backlinks), () => {}); }, [wide]);
  useEffect(() => { if (n && heading) setTimeout(() => box.current && jumpTo(box.current, heading), 80); }, [n?.id, heading]);

  const flush = async () => {
    clearTimeout(save.current);
    const what = pending.current;
    if (!Object.keys(what).length) return;
    pending.current = {};
    setState("Saving");
    try { const r = await patch(`/api/notes/${id}`, what); setCards(r.cards); setState("Saved"); }
    catch (e) { pending.current = { ...what, ...pending.current }; setState(e instanceof Error ? e.message : "Not saved"); save.current = setTimeout(() => void flush(), 4000); }
  };
  const change = (more: { title?: string; text?: string }) => { Object.assign(pending.current, more); clearTimeout(save.current); setState("Saving"); save.current = setTimeout(() => void flush(), 500); };
  useEffect(() => { const now = () => void flush(); addEventListener("pagehide", now); return () => { removeEventListener("pagehide", now); void flush(); }; }, []);

  if (problem) return (
    <div><button className="btn sm plain back" onClick={onBack}><Icon name="back" size={14} />All notes</button><div className="empty"><Icon name="eye" size={26} /><p>{problem}</p>
      {/covered/.test(problem) && <Uncover id={id} onDone={() => void load()} />}</div></div>
  );
  if (!n) return <div />;
  const place = { topicId: n.topicId, depth: 0 };
  return (
    <div className={`noteview ${narrow ? "narrow" : ""}`} ref={box}>
      <div className="row bar2">
        <button className="btn sm plain back" onClick={onBack}><Icon name="back" size={14} />All notes</button>
        {!narrow && topic && <button className="small dim cut" onClick={() => go(`/topic/${topic.id}`)}>{topic.title}</button>}<span className="gap" />
        <span className="small faint" role="status">{state === "Saving" || state === "Saved" ? state : state && <span className="amber">{state}</span>}</span>
        <Insert down onPick={(s) => { setReading(false); requestAnimationFrame(() => editor.current?.insert(s)); }} />
        <IconButton name="reader" label={reading ? "Write" : "Reading view"} on={reading} onClick={() => setReading(!reading)} />
        <IconButton name="pin" label={n.pinned ? "Unpin" : "Pin to the top"} on={n.pinned} onClick={() => void attempt(async () => { await patch(`/api/notes/${id}`, { pinned: !n.pinned }); setN({ ...n, pinned: !n.pinned }); })} />
        <Popup className="down right scrolls" button={(open) => <IconButton name="dots" label="More" onClick={open} />}>
          {(close) => <>
            {!narrow && <Item icon="search" onClick={() => { close(); setReading(false); requestAnimationFrame(() => editor.current?.find()); }}>Find in this note</Item>}
            <Item icon="doc" onClick={() => { close(); void navigator.clipboard.writeText(text).then(() => toast("Copied as Markdown.")); }}>Copy as Markdown</Item>
            {topics.filter((t) => t.id !== n.topicId && t.state !== "archived").length > 0 && <><div className="small faint" style={{ padding: "6px 10px 2px" }}>Move to</div>{topics.filter((t) => t.id !== n.topicId && t.state !== "archived").slice(0, 12).map((t) => <button key={t.id} className="item" onClick={() => { close(); void attempt(async () => { await flush(); await patch(`/api/notes/${id}`, { topicId: t.id }); await load(); }); }}>{t.title}</button>)}</>}
            <div style={{ borderTop: "1px solid var(--line)", marginTop: 4, paddingTop: 4 }}><Sure className="item red" label="Delete note" ask="Delete it for good?" onYes={() => void attempt(async () => { pending.current = {}; await del(`/api/notes/${id}`); onBack(); })} /></div>
          </>}
        </Popup>
      </div>
      <input className="notetitle" value={title} autoFocus={fresh} onFocus={(e) => { if (fresh) e.target.select(); }} placeholder={n.title || "Title"} aria-label="Title" onChange={(e) => { setTitle(e.target.value); change({ title: e.target.value }); }} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); editor.current?.focus(); } }} />
      {n.quote && <div className="quote">{n.quote}{n.source && <div><button className="dim small" onClick={() => n.sourceId && openSource(n.topicId, n.sourceId, n.anchor)}>{n.source}</button></div>}</div>}
      <Place.Provider value={place}>
        {reading ? <div onMouseUp={look} onDoubleClick={() => setReading(false)}><Markdown text={text || "*Empty*"} /></div>
          : <Editor long handle={editor} topicId={n.topicId} value={text} onChange={(v) => { setText(v); change({ text: v }); }} onBlur={() => void flush()} label="Note" placeholder="Write it in your own words" rows={narrow ? 5 : 10} />}
      </Place.Provider>
      {picked && <PickedBar at={picked}><button className="btn sm plain" onClick={() => { setCard(picked.text); clear(); }}><Icon name="cards" size={13} />Card</button></PickedBar>}
      {card !== null && <CardDialog topicId={n.topicId} back={card} onClose={() => setCard(null)} />}
      <div className="notefoot small faint">
        <span>{n.kind === "recall" ? "Written at the end of a session" : `Begun ${new Date(n.createdAt).toLocaleDateString()}`}</span><span>{plural(text.trim() ? text.trim().split(/\s+/).length : 0, "word")}</span>{cards > 0 && <button onClick={() => go(`/cards?topic=${n.topicId}&list`)}>{plural(cards, "memory card")}</button>}
      </div>
      {links.length > 0 && <section className="backlinks"><h3>Linked from</h3>{links.map((l) => <button key={l.id} onClick={() => go(`/notebook/${l.id}`)}><b>{l.title}</b><span className="small dim">{plainLine(l.line)}</span></button>)}</section>}
    </div>
  );
}
function Uncover({ id, onDone }: { id: number; onDone: () => void }) {
  const entry = useStore((s) => s.index)?.find((e) => e.type === "note" && e.id === id);
  if (!entry) return null;
  return <><button className="btn" onClick={() => void attempt(async () => { await post(`/api/topics/${entry.topicId}/opened`); onDone(); })}>Open it anyway</button><p className="small faint">Your answer there still counts. It just won't show that you know it from memory.</p></>;
}

// ── Notes beside a lesson ─────────────────────────────────────────────────

export function NotesTab({ t }: { t: TopicView }) {
  const [open, setOpen] = useState<number | null>(null), [text, setText] = useState(""), [find, setFind] = useState("");
  const add = () => attempt(async () => { if (!text.trim()) return; await post(`/api/topics/${t.id}/notes`, { text }); setText(""); });
  const shown = t.notes.filter((n) => `${n.title} ${n.excerpt} ${n.tags.map((x) => `#${x}`).join(" ")}`.toLowerCase().includes(find.toLowerCase()));
  return (
    <Veil t={t} what="Your notebook">
      {open ? <div className="pad"><Note key={open} id={open} narrow onBack={() => setOpen(null)} /></div> : <div className="pad">
        <div style={{ display: "grid", gap: 8 }}><Editor field rows={3} topicId={t.id} value={text} onChange={setText} onSend={() => void add()} label="New note" placeholder="Write it in your own words. [[ links, $x$ is a formula" />{text.trim() && <div className="row"><button className="btn sm go" onClick={() => void add()}>Keep</button><span className="small faint">Ctrl+Enter</span></div>}</div>
        {t.notes.length > 6 && <input className="input" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Filter" aria-label="Filter notes" />}
        <div className="unit">{shown.map((n) => <Line key={n.id} n={n} onOpen={() => setOpen(n.id)} />)}</div>
        {!t.notes.length && <p className="small faint">Notes, passages you keep from a source and what you write at the end of a session are collected here.</p>}
        {t.notes.length > 0 && <button className="btn sm plain" style={{ justifySelf: "start" }} onClick={() => go("/notebook")}>Whole notebook</button>}
      </div>}
    </Veil>
  );
}
