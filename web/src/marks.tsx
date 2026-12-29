import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { COLOURS, locate, type Colour } from "../../shared/anchor.ts";
import { plainLine } from "../../shared/markup.ts";
import { del, patch, post } from "./api.ts";
import { Editor } from "./editor/editor.tsx";
import { Icon } from "./icons.tsx";
import { Markdown } from "./markdown.tsx";
import { attempt } from "./store.ts";
import type { Mark, SourceDoc } from "./types.ts";
import { Sure } from "./ui.tsx";

/** What is marked in a source: by the learner in four colours, and by the tutor in the margin. The text itself stays untouched. */

export const COLOUR_NAMES: Record<Colour, string> = { yellow: "Yellow", green: "Green", blue: "Blue", red: "Red" };

// ── Finding the words in the page ─────────────────────────────────────────

interface Piece { node: Text | Element; text: string; from: number }
export interface Laid { text: string; pieces: Piece[] }
/** Dollar signs only show where a formula begins, so they don't count as text. */
const plain = (s: string) => s.replaceAll("$", "\u200b");
/** The text of an element in one line, with a formula as the TeX it was made from. */
export function lay(root: Node): Laid {
  const pieces: Piece[] = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, (n) => n instanceof Element ? (n.classList.contains("katex") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) : n.parentElement?.closest(".katex") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
  let text = "";
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const own = plain(n instanceof Element ? n.querySelector("annotation")?.textContent ?? "" : (n as Text).data);
    if (own) { pieces.push({ node: n as Text | Element, text: own, from: text.length }); text += own; }
  }
  return { text, pieces };
}
/** Where a selection begins, counted in the text of the whole. */
export function beginOf(laid: Laid, range: Range): number {
  const p = laid.pieces.find((x) => range.intersectsNode(x.node));
  return p ? p.from + (p.node === range.startContainer ? range.startOffset : 0) : -1;
}
export function rangeOf(laid: Laid, quote: string, near: number): Range | null {
  const at = locate(laid.text, plain(quote), near);
  if (!at) return null;
  const range = document.createRange(), first = laid.pieces.findLast((p) => p.from <= at.from)!, last = laid.pieces.findLast((p) => p.from < at.to)!;
  if (first.node instanceof Element) range.setStartBefore(first.node); else range.setStart(first.node, at.from - first.from);
  if (last.node instanceof Element) range.setEndAfter(last.node); else range.setEnd(last.node, at.to - last.from);
  return range;
}

// ── Drawing them ──────────────────────────────────────────────────────────

export interface Spot { mark: Mark; range: Range }
const layerOf = (m: Mark) => (m.by === "tutor" ? "mark-tutor" : `mark-${m.colour}`);
/** The browser draws the colours over the text, so nothing in the page changes. */
export function usePaint(spots: Spot[]) {
  useLayoutEffect(() => {
    if (!("highlights" in CSS)) return;
    for (const [name, list] of Map.groupBy(spots, (s) => layerOf(s.mark))) CSS.highlights.set(name, new Highlight(...list.map((s) => s.range)));
    return () => { for (const name of ["mark-tutor", ...COLOURS.map((c) => `mark-${c}`)]) CSS.highlights.delete(name); };
  }, [spots]);
}
export const spotUnder = (spots: Spot[], x: number, y: number) => spots.findLast((s) => [...s.range.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom));
/** Goes there, and shows for a moment where it stands. */
export function show(box: HTMLElement, range: Range) {
  const r = range.getBoundingClientRect(), b = box.getBoundingClientRect();
  box.scrollTo({ top: box.scrollTop + r.top - b.top - Math.min(b.height / 3, 220) });
  if (!("highlights" in CSS)) return;
  CSS.highlights.set("mark-now", new Highlight(range));
  setTimeout(() => CSS.highlights.delete("mark-now"), 1600);
}

/** Marks with words to them have a button in the margin beside their first line. */
export function Pins({ spots, box, onOpen }: { spots: Spot[]; box: RefObject<HTMLElement | null>; onOpen: (m: Mark, x: number, y: number) => void }) {
  const [at, setAt] = useState<{ mark: Mark; top: number }[]>([]);
  useLayoutEffect(() => {
    const b = box.current;
    if (!b) return;
    const put = () => {
      const edge = b.getBoundingClientRect();
      let below = -Infinity;
      setAt(spots.filter((s) => s.mark.note && s.range.startContainer.isConnected).map((s) => ({ mark: s.mark, top: s.range.getClientRects()[0]?.top - edge.top + b.scrollTop })).filter((p) => Number.isFinite(p.top)).sort((x, y) => x.top - y.top)
        .map((p) => { below = Math.max(p.top, below + 25); return { ...p, top: below }; }));
    };
    put();
    const watch = new ResizeObserver(put);
    watch.observe(b);
    if (b.firstElementChild) watch.observe(b.firstElementChild);
    return () => watch.disconnect();
  }, [spots]);
  return at.map((p) => {
    const name = p.mark.by === "tutor" ? "The tutor's note" : "Your note";
    return <button key={p.mark.id} className={`pin ${p.mark.by === "tutor" ? "tutor" : p.mark.colour}`} style={{ top: p.top }} title={name} aria-label={name} onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); onOpen(p.mark, r.right, r.bottom); }}><Icon name={p.mark.by === "tutor" ? "teach" : "edit"} size={12} /></button>;
  });
}

// ── Keeping them ──────────────────────────────────────────────────────────

export function useMarks(doc: SourceDoc) {
  const [marks, setMarks] = useState<Mark[]>(doc.marks);
  // The tutor may have written something in the meantime.
  useEffect(() => setMarks(doc.marks), [doc]);
  return {
    marks,
    add: (m: { anchor: string; at: number; quote: string; colour: Colour; note?: string }) => attempt(async () => { const r = await post(`/api/sources/${doc.id}/marks`, m) as { id: number; marks: Mark[] }; setMarks(r.marks); return r.id; }),
    change: (id: number, more: { colour?: Colour; note?: string }) => attempt(async () => setMarks((await patch(`/api/marks/${id}`, more)).marks)),
    remove: (id: number) => attempt(async () => setMarks((await del(`/api/marks/${id}`)).marks)),
  };
}
export type Marks = ReturnType<typeof useMarks>;

export const Dots = ({ now, onPick }: { now?: string; onPick: (c: Colour) => void }) => (
  <span className="dots" role="group" aria-label="Colour">{COLOURS.map((c) => <button key={c} type="button" className={`${c} ${now === c ? "on" : ""}`} title={`Mark in ${COLOUR_NAMES[c].toLowerCase()}`} aria-label={COLOUR_NAMES[c]} aria-pressed={now === c} onClick={() => onPick(c)} />)}</span>
);

/** One mark, opened by a click on it or on its pin. */
export function MarkPop({ at, mark: m, marks, write, topicId, onAsk, onClose }: { at: { x: number; y: number }; mark: Mark; marks: Marks; write?: boolean; topicId: number; onAsk?: (m: Mark) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null), mine = m.by === "learner", [note, setNote] = useState<string | null>(write ? m.note : null), now = useRef({ note, was: m.note, onClose });
  now.current = { note, was: m.note, onClose };
  // A note that was begun is kept when the box is closed.
  const leave = () => { const { note: n, was } = now.current; if (n !== null && n.trim() !== was) void marks.change(m.id, { note: n }); now.current.onClose(); };
  useLayoutEffect(() => {
    const b = box.current!, put = () => {
      b.style.left = `${Math.max(8, Math.min(innerWidth - b.offsetWidth - 8, at.x - b.offsetWidth / 2))}px`;
      b.style.top = `${at.y + 8 + b.offsetHeight > innerHeight - 8 ? Math.max(8, at.y - b.offsetHeight - 26) : at.y + 8}px`;
    };
    put();
    const watch = new ResizeObserver(put);
    watch.observe(b);
    return () => watch.disconnect();
  }, [at]);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node) && !(e.target as Element).closest?.(".cm-tooltip, .pop")) leave(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); leave(); } };
    addEventListener("mousedown", away);
    addEventListener("keydown", key);
    return () => { removeEventListener("mousedown", away); removeEventListener("keydown", key); };
  }, []);
  return createPortal(
    <div className="markpop" ref={box} role="dialog" aria-label="Mark">
      {!mine && <div className="row small dim"><Icon name="teach" size={13} />The tutor's note</div>}
      {note !== null ? <Editor field autoFocus rows={2} topicId={topicId} value={note} onChange={setNote} onSend={leave} label="Your note" placeholder="What do you make of it?" /> : m.note ? <div onDoubleClick={() => { if (mine) setNote(m.note); }}><Markdown text={m.note} /></div> : null}
      <div className="row">{mine && <Dots now={m.colour} onPick={(colour) => void marks.change(m.id, { colour })} />}
        {mine && note === null && <button className="btn sm plain" onClick={() => setNote(m.note)}>{m.note ? "Edit" : "Write a note"}</button>}
        {note !== null && <button className="btn sm go" onClick={leave}>Keep</button>}
        <span className="gap" />
        {onAsk && <button className="btn sm plain" onClick={() => { leave(); onAsk(m); }}>Ask</button>}
        <Sure label="Remove" ask="Remove?" className="btn sm plain" onYes={() => { onClose(); void marks.remove(m.id); }} /></div>
    </div>, document.body);
}

const inOrder = (doc: SourceDoc, marks: Mark[]) => { const places = new Map(doc.outline.map((o, i) => [o.anchor, i])); return marks.toSorted((a, b) => (places.get(a.anchor) ?? 0) - (places.get(b.anchor) ?? 0) || a.at - b.at || a.id - b.id); };

/** All marks of a source in the order of the text. */
export function MarkList({ doc, marks, onGo, onNote }: { doc: SourceDoc; marks: Mark[]; onGo: (m: Mark) => void; onNote: () => void }) {
  if (!marks.length) return <p className="small dim" style={{ padding: "8px 10px", maxWidth: 300 }}>Nothing is marked yet. Select some text to mark it, or to write beside it.</p>;
  return (
    <><div className="marklist">{inOrder(doc, marks).map((m) => (
      <button key={m.id} className={m.by === "tutor" ? "tutor" : m.colour} onClick={() => onGo(m)}><span className="q">{m.quote}</span>{m.note && <span className="small dim n">{m.by === "tutor" ? "Tutor: " : ""}{plainLine(m.note)}</span>}<span className="small faint cut">{doc.outline.find((o) => o.anchor === m.anchor)?.heading}</span></button>
    ))}</div>
      <button className="item" onClick={onNote}><Icon name="notebook" />Put them all into a note</button></>
  );
}
export function marksAsNote(doc: SourceDoc, marks: Mark[]): string {
  const out = [`From [[${doc.title}]]`];
  let head = "";
  for (const m of inOrder(doc, marks)) {
    const h = doc.outline.find((o) => o.anchor === m.anchor)?.heading ?? "";
    if (h && h !== head) out.push(`## ${h}`);
    head = h;
    out.push(`> ${m.quote.trim().replace(/\n/g, "\n> ")}`);
    if (m.note) out.push(m.by === "tutor" ? `Tutor: ${m.note}` : m.note);
  }
  return out.join("\n\n");
}
