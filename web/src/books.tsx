import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { addFile, patch, post, SOURCES } from "./api.ts";
import { Icon } from "./icons.tsx";
import { attempt, go, keyOf, toast, useStore } from "./store.ts";
import type { TopicView } from "./types.ts";
import { openSource } from "./ui.tsx";

type Wanted = TopicView["wants"][number];

/** Adds files to a topic's library and says how it went. */
export function useFiles(topicId: number) {
  const [busy, setBusy] = useState("");
  const add = async (list: Iterable<File>, want?: number) => {
    let last: { id: number; title: string } | undefined;
    for (const f of list) {
      setBusy(`Reading ${f.name}`);
      const r = await attempt(() => addFile(topicId, f, want));
      if (r) { last = r; if (!r.words) toast(`“${r.title}” is added. It has no readable text, so the tutor can't see inside it.`); }
    }
    setBusy("");
    return last;
  };
  return { busy, add };
}
export function FileButton({ children, className = "btn sm", disabled, accept = SOURCES, title, onFiles }: { children: ReactNode; className?: string; disabled?: boolean; accept?: string; title?: string; onFiles: (list: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return <><button type="button" className={className} title={title} disabled={disabled} onClick={() => input.current?.click()}>{children}</button><input ref={input} type="file" accept={accept} multiple hidden onChange={(e) => { const list = [...(e.target.files ?? [])]; e.target.value = ""; if (list.length) onFiles(list); }} /></>;
}

/** Files that were attached on one page and are used on the next. Session storage can't hold them. */
export const handed = { files: [] as File[] };
/** Files dropped anywhere on something. The editor inside would otherwise put their text into what is being written. */
export function useDrop(onFiles: (list: File[]) => void) {
  const [over, setOver] = useState(false), has = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  return { over, on: {
    onDragOver: (e: DragEvent) => { if (has(e)) { e.preventDefault(); setOver(true); } },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); },
    onDropCapture: (e: DragEvent) => { setOver(false); if (!has(e)) return; e.preventDefault(); e.stopPropagation(); onFiles([...e.dataTransfer.files]); },
  } };
}
export function Chosen({ files, onChange }: { files: File[]; onChange: (list: File[]) => void }) {
  if (!files.length) return null;
  return <div className="chips">{files.map((f, i) => <button type="button" key={`${f.name}${i}`} className="chip" title="Take it out" onClick={() => onChange(files.filter((_, k) => k !== i))}><Icon name="book" size={12} /><span>{f.name}</span><Icon name="close" size={11} /></button>)}</div>;
}

/** "Teach me this textbook": within this topic, or as a topic of its own. */
export function LearnWhole({ t, id, onDone }: { t: TopicView; id: number; onDone?: () => void }) {
  const planned = t.plan.state !== "none";
  if (t.planner.books.includes(id)) return <div className="row wrap"><span className="small dim">The plan follows it.</span><button className="btn sm" onClick={() => { onDone?.(); go(`/topic/${t.id}/plan`); }}>Look at the plan</button></div>;
  const here = async () => { if (await attempt(() => post(`/api/topics/${t.id}/plan/books`, { books: [id] }))) { onDone?.(); go(`/topic/${t.id}/plan`); } };
  return (
    <div style={{ display: "grid", gap: 8 }}><div className="small dim">A planner goes through all of its chapters. You read, work out the ideas and solve its exercises with the tutor, until you could teach it.</div>
      <div className="row wrap"><button className="btn sm go" onClick={() => { onDone?.(); go(`/new?book=${id}`); }}>Make it a topic of its own</button><button className="btn sm" disabled={t.planner.busy || t.mode === "assessment"} onClick={() => void here()}>{planned ? "Put it into this plan" : "Make a plan for it here"}</button></div></div>
  );
}
/** Changes the plan so that it goes through a book which is there now. */
const fit = (topicId: number, title: string) => attempt(async () => { await post(`/api/topics/${topicId}/plan`, { wish: `Fit the plan to “${title}”, which is in the library now. Where it covers a unit well, plan the chapters to read for that unit.` }); go(`/topic/${topicId}/plan`); });

/** A book the tutor or the planner would like to have. */
export function Want({ t, w }: { t: TopicView; w: Wanted }) {
  const { busy, add } = useFiles(t.id), put = (state: "open" | "declined") => void attempt(() => patch(`/api/wants/${w.id}`, { state }));
  const send = async (list: File[]) => { const r = await add(list.slice(0, 1), w.id); if (r) toast(`“${r.title}” is in the library, and the tutor can use it now.`); };
  return (
    <div className="card want"><span className={w.state === "open" ? "amber" : ""}><Icon name="book" /></span>
      <div className="body2"><div><b>{w.title}</b>{w.author && ` by ${w.author}`}{w.edition && <span className="dim">, {w.edition}</span>}</div><div className="small dim">{w.why}</div>
        {busy ? <div className="small purple">{busy}</div> : w.state === "open" ? <div className="row wrap"><FileButton className="btn sm go" onFiles={(l) => void send(l)}>Upload it</FileButton><button className="btn sm" onClick={() => put("declined")}>I don't have it</button><span className="small faint">EPUB, PDF, Word or text</span></div>
          : w.state === "got" && w.source_id ? <div className="row wrap"><button className="btn sm" onClick={() => openSource(t.id, w.source_id!)}>Open</button>{t.plan.state === "ready" && t.mode !== "assessment" && <button className="btn sm" disabled={t.planner.busy} onClick={() => void fit(t.id, w.title)}>Fit the plan to it</button>}</div>
          : <div className="row wrap"><span className="small faint">Goes on without it</span><button className="link small faint" onClick={() => put("open")}>I have it after all</button></div>}</div></div>
  );
}
/** The same in a conversation, where only the number of the book is kept. */
export function BookCard({ topicId, chat, id, asked }: { topicId: number; chat: number; id: number; asked: { title: string; author: string; why: string } }) {
  const t = useStore((s) => s.topics[keyOf(topicId, chat)]);
  return t ? <Want t={t} w={t.wants.find((w) => w.id === id) ?? { id, title: asked.title, author: asked.author, edition: "", why: asked.why, state: "declined", source_id: null }} /> : null;
}
export function FollowCard({ topicId, chat, id, title }: { topicId: number; chat: number; id: number; title: string }) {
  const t = useStore((s) => s.topics[keyOf(topicId, chat)]);
  if (!t) return null;
  return <div className="card"><span style={{ marginTop: 2 }}><Icon name="book" /></span><div className="body2"><div>Learn all of <b>{title}</b></div>{t.sources.some((s) => s.id === id) ? <LearnWhole t={t} id={id} /> : <div className="small faint">It isn't in the library any more.</div>}</div></div>;
}
export function Wants({ t }: { t: TopicView }) {
  const open = t.wants.filter((w) => w.state === "open");
  if (!open.length) return null;
  return <div style={{ display: "grid", gap: 8 }}><h3 className="dim">{open.length === 1 ? "A book that would help" : "Books that would help"}</h3>{open.map((w) => <Want key={w.id} t={t} w={w} />)}</div>;
}
