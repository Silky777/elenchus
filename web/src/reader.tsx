import DOMPurify from "dompurify";
import katex from "katex";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { Colour } from "../../shared/anchor.ts";
import { sameTitle } from "../../shared/markup.ts";
import { get, patch, post } from "./api.ts";
import { LearnWhole } from "./books.tsx";
import { CardDialog } from "./cards.tsx";
import { Editor } from "./editor/editor.tsx";
import { Icon } from "./icons.tsx";
import { Markdown } from "./markdown.tsx";
import { beginOf, Dots, lay, MarkList, MarkPop, marksAsNote, Pins, rangeOf, show, spotUnder, useMarks, usePaint, type Laid, type Marks, type Spot } from "./marks.tsx";
import { describe } from "./pane.tsx";
import type { Selected } from "./pdf.tsx";
import { SpeakButton } from "./speech.tsx";
import { attempt, chatPath, go, peek, toast, useLocal } from "./store.ts";
import type { Mark, SourceDoc, TopicView } from "./types.ts";
import { act, Dialog, IconButton, PickedBar, Popup, showIn, usePicked, type Picked } from "./ui.tsx";
import { Veil } from "./veil.tsx";

const Pdf = lazy(() => import("./pdf.tsx"));

/** Which source is open is kept as "id#section", or "id#=Heading" when a link named the heading. Without a section it opens where it was left. */
export function Reader({ t }: { t: TopicView }) {
  const [at, setAt] = useLocal(`reader.${t.id}`, "");
  const [id, anchor] = at.split("#");
  if (!t.sources.some((s) => s.id === Number(id) && s.state === "ready")) return (
    <div className="empty"><Icon name="reader" size={26} /><p>Nothing is open. Choose something from the library, add a book of your own, or let the app find material.</p><button className="btn sm" onClick={() => showIn(t.id, "library")}>Go to the library</button></div>
  );
  return <Veil t={t} what="The library"><Open key={id} t={t} id={Number(id)} anchor={anchor ?? ""} onThere={() => setAt(id)} /></Veil>;
}

/** What was asked from beside the plan goes on in the lessons. */
const offPlan = (topicId: number) => { if (/\/plan\b/.test(peek().route)) go(chatPath(topicId)); };

/** Where to go in a source. */
interface Goal { anchor: string; mark?: Mark }
type Mode = "note" | "ask" | "card";

function Open({ t, id, anchor, onThere }: { t: TopicView; id: number; anchor: string; onThere: () => void }) {
  const [doc, setDoc] = useState<SourceDoc | null>(null), latest = t.messages.at(-1)?.id;
  // A new answer of the tutor can bring notes in the margin.
  useEffect(() => { void attempt(async () => {
    const fresh = await get(`/api/sources/${id}`) as SourceDoc;
    setDoc((d) => (!d ? fresh : JSON.stringify(d.marks) === JSON.stringify(fresh.marks) ? d : { ...d, marks: fresh.marks }));
  }); }, [id, latest]);
  return doc ? <Loaded t={t} doc={doc} anchor={anchor} onThere={onThere} /> : <div className="empty"><p>Opening</p></div>;
}

function Loaded({ t, doc, anchor, onThere }: { t: TopicView; doc: SourceDoc; anchor: string; onThere: () => void }) {
  const find = (a: string) => (a.startsWith("=") ? doc.outline.find((o) => sameTitle(o.heading, a.slice(1)))?.anchor ?? "" : a);
  const [here, setHere] = useState(""), [want, setWant] = useState<Goal | null>(() => (find(anchor) ? { anchor: find(anchor) } : null)), marks = useMarks(doc);
  const [writing, setWriting] = useState<{ quote: string; anchor: string; mode: Mode } | null>(null), [fresh, setFresh] = useState<{ id: number; x: number; y: number } | null>(null);
  useEffect(() => { if (!anchor) return; if (find(anchor)) setWant({ anchor: find(anchor) }); onThere(); }, [anchor]);
  const there = useCallback(() => setWant(null), []), place = useCallback((p: string) => { void patch(`/api/sources/${doc.id}`, { place: p }).catch(() => {}); }, [doc.id]);
  const reading = t.readings.find((r) => r.source_id === doc.id), section = doc.outline.find((o) => o.anchor === here), free = !t.live.busy && !t.held;
  // While the plan is still being made there is no lesson to ask in.
  const lessons = t.plan.state === "none" || t.plan.ok;
  const quiz = (a: string) => void act(t.id, { type: "quiz", sourceId: doc.id, anchor: a }).then((ok) => { if (ok) offPlan(t.id); });
  const mark = async (spans: Selected[], colour: Colour) => { let first: number | undefined; for (const s of spans) { const id = await marks.add({ ...s, colour }); first ??= id; } return first; };
  const ask = lessons ? (m: Mark) => setWriting({ quote: m.quote, anchor: m.anchor, mode: "ask" }) : undefined;
  const all = () => attempt(async () => { const n = await post(`/api/topics/${t.id}/notes`, { title: `Marked in ${doc.title}`.slice(0, 180), text: marksAsNote(doc, marks.marks) }); go(`/notebook/${n.id}`); });
  /** What can be done with words that were selected. */
  const bar = (picked: Picked, spans: Selected[], clear: () => void): ReactNode => {
    const to = (mode: Mode) => { setWriting({ quote: picked.text, anchor: spans[0]?.anchor ?? "", mode }); clear(); };
    return (
      <PickedBar at={picked}><Dots onPick={(c) => { clear(); void mark(spans, c); }} />
        <button className="btn sm plain" title="Mark it and write beside it" onClick={() => { const { x, y } = picked; clear(); void mark(spans, "yellow").then((id) => { if (id) setFresh({ id, x, y: y + 20 }); }); }}><Icon name="edit" size={13} />Note</button>
        {lessons && <button className="btn sm plain" title="Talk about it with the tutor" onClick={() => to("ask")}><Icon name="spark" size={13} />Ask</button>}
        <button className="btn sm plain" title="Make a memory card of it" onClick={() => to("card")}><Icon name="cards" size={13} />Card</button>
        <IconButton name="notebook" label="Keep it in the notebook" onClick={() => to("note")} /><SpeakButton text={picked.text} />
      </PickedBar>
    );
  };
  const made = fresh && marks.marks.find((m) => m.id === fresh.id), shared = { doc, marks, topicId: t.id, want, onThere: there, onHere: setHere, onPlace: place, onAsk: ask, bar };
  return (
    <div className="reader">
      <div className="reader-head">
        {doc.outline.length > 1 && <Popup className="down contents" button={(open) => <IconButton name="list" label="Contents" onClick={open} />}>
          {(close) => <Contents doc={doc} here={here} onGo={(a) => { setWant({ anchor: a }); close(); }} />}
        </Popup>}
        <span className="t" title={doc.title}>{doc.title}</span>
        {doc.words > 0 && lessons && <Popup className="down right" button={(open) => <button className="btn sm" disabled={!free} onClick={open}>Question me</button>}>
          {(close) => <>{section && <button className="item" onClick={() => { quiz(here); close(); }}><span className="cut" style={{ maxWidth: 320 }}>On “{section.heading}”</span></button>}{!doc.parts.length && <button className="item" onClick={() => { quiz(""); close(); }}>On all of it</button>}</>}
        </Popup>}
        {doc.kind !== "video" && !t.planner.books.includes(doc.id) && <Popup className="down right learnwhole" button={(open) => <IconButton name="teach" label="Learn all of it" onClick={open} />}>
          {(close) => <div className="inpop"><b>Learn all of it</b><LearnWhole t={t} id={doc.id} onDone={close} /></div>}
        </Popup>}
        {doc.kind !== "video" && <Popup className="down right marksmenu" button={(open) => <button className="iconbtn count" title="Marks and notes" aria-label="Marks and notes" onClick={open}><Icon name="mark" />{marks.marks.length > 0 && <span>{marks.marks.length}</span>}</button>}>
          {(close) => <MarkList doc={doc} marks={marks.marks} onGo={(m) => { setWant({ anchor: m.anchor, mark: m }); close(); }} onNote={() => { close(); void all(); }} />}
        </Popup>}
        <IconButton name="notebook" label="Write a note about this source" onClick={() => setWriting({ quote: "", anchor: here, mode: "note" })} />
        {doc.url && <a className="iconbtn" href={doc.url} target="_blank" rel="noreferrer" title="Open the original" aria-label="Open the original"><Icon name="link" /></a>}
      </div>
      {reading && <div className="purpose">
        <div><b>Read it for this:</b> <Markdown text={reading.purpose} />{reading.heading && <> <button className="link dim" onClick={() => setWant({ anchor: reading.anchor })}>{reading.heading}</button></>}</div>
        <div className="row"><button className="btn sm go" disabled={!free} onClick={() => void act(t.id, { type: "read", readingId: reading.id }).then((ok) => { if (ok) offPlan(t.id); })}>I've read it</button><span className="small faint">Then the tutor asks you about it.</span></div>
      </div>}
      {doc.kind === "video" ? <Video url={doc.url} /> : doc.kind === "pdf" && doc.hasFile ? <Suspense fallback={<div className="empty"><p>Opening</p></div>}><Pdf {...shared} /></Suspense> : <Page {...shared} />}
      {made && <MarkPop key={made.id} write at={fresh} mark={made} marks={marks} topicId={t.id} onAsk={ask} onClose={() => setFresh(null)} />}
      {writing?.mode === "card" ? <CardDialog topicId={t.id} back={writing.quote} onClose={() => setWriting(null)} /> : writing && <Writing t={t} doc={doc} {...writing} mode={writing.mode} onClose={() => setWriting(null)} />}
    </div>
  );
}

function Contents({ doc, here, onGo }: { doc: SourceDoc; here: string; onGo: (anchor: string) => void }) {
  const [find, setFind] = useState(""), box = useRef<HTMLDivElement>(null), words = find.trim().toLowerCase();
  // A PDF counts every page. Those without a name of their own only help when there is nothing else.
  const named = doc.outline.filter((o) => !/^Page \d+$/.test(o.heading)), all = named.length > 1 ? named : doc.outline;
  const list = words ? doc.outline.filter((o) => o.heading.toLowerCase().includes(words)) : all;
  useEffect(() => { box.current?.querySelector(".on")?.scrollIntoView({ block: "center" }); }, []);
  return (
    <div ref={box}>
      {all.length > 14 && <input className="input" autoFocus value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a heading" aria-label="Find a heading" />}
      {list.slice(0, 600).map((o) => <button key={o.anchor} className={`item ${o.anchor === here ? "on" : ""}`} style={{ paddingLeft: 10 + Math.max(0, o.depth - 1) * 14 }} onClick={() => onGo(o.anchor)}>{o.heading}</button>)}
    </div>
  );
}

function Video({ url }: { url: string }) {
  const id = /[?&]v=([\w-]{11})/.exec(url)?.[1];
  return <iframe src={`https://www.youtube-nocookie.com/embed/${id}`} title="Video" allow="fullscreen; picture-in-picture; encrypted-media" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />;
}

// ── Pages and books ───────────────────────────────────────────────────────

/** The text comes from other people's pages and books. Only what DOMPurify lets through is shown. */
function clean(html: string, sourceId: number): DocumentFragment {
  const content = DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ["style", "form", "input", "button", "iframe", "svg"], FORBID_ATTR: ["style"] })!;
  for (const e of content.querySelectorAll<HTMLElement>("[data-tex]")) katex.render(e.dataset.tex!, e, { displayMode: e.hasAttribute("data-block"), throwOnError: false, strict: false });
  for (const a of content.querySelectorAll("a[href]")) if (!a.getAttribute("href")!.startsWith("#")) { a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener noreferrer"); }
  for (const i of content.querySelectorAll("img")) { i.loading = "lazy"; if (i.dataset.in) i.src = `/api/sources/${sourceId}/in/${encodeURIComponent(i.dataset.in)}`; }
  return content;
}

interface PageProps {
  doc: SourceDoc; marks: Marks; topicId: number; want: Goal | null; onThere: () => void; onHere: (anchor: string) => void; onPlace: (place: string) => void; onAsk?: (m: Mark) => void;
  bar: (picked: Picked, spans: Selected[], clear: () => void) => ReactNode;
}
const jump = (e?: Element | null) => { if (!e) return; e.scrollIntoView({ block: "start" }); e.classList.remove("flash"); requestAnimationFrame(() => e.classList.add("flash")); };
const follows = (e: Element, n: Node) => e.contains(n) || !!(e.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);

/** A web page or text as a whole, or one part of a book after the other. The place is kept as "part:how far down". */
function Page({ doc, marks, topicId, want, onThere, onHere, onPlace, onAsk, bar }: PageProps) {
  const book = doc.parts.length > 0, partOf = (a: string) => doc.outline.find((o) => o.anchor === a)?.part ?? 0, opening = (n: number) => doc.outline.find((o) => (o.part ?? 0) === n)?.anchor ?? "";
  const left = useRef({ part: book ? Math.min(Number(doc.place.split(":")[0]) || 0, doc.parts.length - 1) : 0, down: Number(doc.place.split(":").at(-1)) || 0 });
  const [part, setPart] = useState(want ? partOf(want.anchor) : left.current.part), [text, setText] = useState<{ part: number; html: string } | null>(book ? null : { part: 0, html: doc.html });
  const article = useRef<HTMLElement>(null), page = useRef<HTMLDivElement>(null), save = useRef<ReturnType<typeof setTimeout>>(undefined), laid = useRef<Laid>({ text: "", pieces: [] }), target = useRef("");
  const [spots, setSpots] = useState<Spot[]>([]), [open, setOpen] = useState<{ mark: Mark; x: number; y: number } | null>(null), [shown, setShown] = useState(-1), { picked, look, clear } = usePicked(article);
  const byId = (id: string) => article.current!.querySelector(`[id="${CSS.escape(id)}"]`), sectionAt = (a: string) => article.current!.querySelector<HTMLElement>(`[data-section="${CSS.escape(a)}"]`);

  useEffect(() => {
    if (!book || text?.part === part) return;
    let on = true;
    void attempt(async () => { const r = await get(`/api/sources/${doc.id}/part/${part}`); if (on) setText({ part, html: r.html }); });
    return () => { on = false; };
  }, [part]);
  useLayoutEffect(() => {
    if (!text) return;
    article.current!.replaceChildren(clean(text.html, doc.id));
    laid.current = lay(article.current!);
    const p = page.current!, first = opening(text.part);
    // Back where it was left, but only the first time.
    p.scrollTop = !want && !target.current && left.current.part === text.part ? left.current.down * p.scrollHeight : 0;
    left.current.down = 0;
    if (target.current) { jump(byId(target.current)); target.current = ""; }
    onHere(first);
    setShown(text.part);
  }, [text]);
  useEffect(() => {
    if (shown < 0) return;
    // When the same words stand there twice, the nearest place counts: where they were selected, or the section the tutor named.
    const from = (m: Mark) => { const s = m.at >= 0 ? null : sectionAt(m.anchor); return m.at >= 0 ? m.at : s ? laid.current.pieces.find((p) => follows(s, p.node))?.from ?? -1 : -1; };
    setSpots(marks.marks.filter((m) => partOf(m.anchor) === shown).flatMap((m) => { const range = rangeOf(laid.current, m.quote, from(m)); return range ? [{ mark: m, range }] : []; }));
  }, [shown, marks.marks]);
  usePaint(spots);
  useEffect(() => {
    if (!want) return;
    const to = partOf(want.anchor);
    if (to !== part) { setPart(to); return; }
    if (shown !== to) return;
    const spot = want.mark && spots.find((s) => s.mark.id === want.mark!.id);
    if (spot) show(page.current!, spot.range); else if (want.mark && !spots.length) return; else jump(sectionAt(want.anchor));
    onThere();
  }, [want, shown, part, spots]);

  const headings = () => [...article.current!.querySelectorAll<HTMLElement>("[data-section]")];
  const scrolled = () => {
    if (picked) clear();
    clearTimeout(save.current);
    save.current = setTimeout(() => {
      const p = page.current;
      if (!p || shown < 0) return;
      const top = p.getBoundingClientRect().top + 60, down = (p.scrollTop / Math.max(1, p.scrollHeight)).toFixed(4);
      onHere(headings().findLast((h) => h.getBoundingClientRect().top <= top)?.dataset.section ?? opening(shown));
      onPlace(book ? `${shown}:${down}` : down);
    }, 400);
  };
  useEffect(() => () => clearTimeout(save.current), []);
  const turn = (n: number) => { if (n < 0 || n >= doc.parts.length) return; setPart(n); onPlace(`${n}:0`); page.current?.focus({ preventScroll: true }); };
  const spans = (p: Picked): Selected[] => [{ anchor: headings().findLast((h) => follows(h, p.range.startContainer))?.dataset.section ?? opening(part), at: beginOf(laid.current, p.range), quote: p.text }];
  const click = (e: MouseEvent) => {
    const link = (e.target as Element).closest("a[href]"), to = link?.getAttribute("data-to"), inside = link?.getAttribute("href")?.startsWith("#");
    if (link && (to || inside)) e.preventDefault();
    if (to) {
      const [n, id] = to.split("#");
      if (Number(n) === part) jump(id ? byId(id) : article.current!.firstElementChild); else { target.current = id; turn(Number(n)); }
    } else if (inside) jump(byId(decodeURIComponent(link!.getAttribute("href")!.slice(1))));
    else if (!link && getSelection()?.isCollapsed) { const s = spotUnder(spots, e.clientX, e.clientY); if (s) setOpen({ mark: s.mark, x: e.clientX, y: e.clientY }); }
  };
  return (
    <>
      <div className="page" ref={page} tabIndex={0} onScroll={scrolled} onMouseUp={look} onClick={click} onKeyUp={(e) => { if (e.shiftKey) look(); }}
        onKeyDown={(e) => { if (!book || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.target !== e.currentTarget) return; if (e.key === "ArrowRight") turn(part + 1); if (e.key === "ArrowLeft") turn(part - 1); }}>
        <div className="paper">
          {(!book || part === 0) && <div style={{ marginBottom: 18 }}><h1 style={{ margin: 0 }}>{doc.title}</h1><div className="small faint" style={{ marginTop: 4 }}>{describe(doc)}</div></div>}
          <article ref={article} />
          {book && shown >= 0 && part + 1 < doc.parts.length && <button className="btn nextpart" onClick={() => turn(part + 1)}><span className="dim">Next</span><span className="cut">{doc.parts[part + 1]}</span><Icon name="chevron" size={14} /></button>}
        </div>
        <Pins spots={spots} box={page} onOpen={(mark, x, y) => setOpen({ mark, x, y })} />
      </div>
      {book && <div className="pdfbar"><IconButton name="left" label="Previous part (Left arrow)" onClick={() => turn(part - 1)} /><span className="small dim cut" style={{ flex: 1, textAlign: "center" }}>{doc.parts[part]}</span><span className="small faint">{part + 1} of {doc.parts.length}</span><IconButton name="chevron" label="Next part (Right arrow)" onClick={() => turn(part + 1)} /></div>}
      {picked && bar(picked, spans(picked), clear)}
      {open && <MarkPop key={open.mark.id} at={open} mark={marks.marks.find((m) => m.id === open.mark.id) ?? open.mark} marks={marks} topicId={topicId} onAsk={onAsk} onClose={() => setOpen(null)} />}
    </>
  );
}

function Writing({ t, doc, quote, anchor, mode, onClose }: { t: TopicView; doc: SourceDoc; quote: string; anchor: string; mode: "note" | "ask"; onClose: () => void }) {
  const [text, setText] = useState("");
  const done = async () => {
    const ok = mode === "ask" ? await act(t.id, { type: "discuss", sourceId: doc.id, quote, text })
      : await attempt(async () => { const n = await post(`/api/topics/${t.id}/notes`, { text, quote, sourceId: doc.id, anchor }); toast("Kept in the notebook.", false, { name: "Open", run: () => go(`/notebook/${n.id}`) }); return true; });
    if (!ok) return;
    onClose();
    if (mode === "ask") offPlan(t.id);
  };
  return (
    <Dialog title={mode === "ask" ? "Ask about this passage" : "Keep in the notebook"} onClose={onClose}>
      {quote && <div className="quote" style={{ margin: 0, maxHeight: 180, overflow: "auto" }}>{quote}</div>}
      <Editor field autoFocus rows={4} topicId={t.id} value={text} onChange={setText} onSend={() => { if (quote || text.trim()) void done(); }} placeholder={mode === "ask" ? "What is unclear, or what do you make of it?" : "What does it say, in your own words?"} label={mode === "ask" ? "Your question" : "Your note"} />
      {mode === "ask" && t.question?.state === "open" && <p className="small amber">The question that is waiting will be set aside.</p>}
      <div className="ends"><button className="btn plain" onClick={onClose}>Cancel</button><button className="btn go" disabled={(mode === "ask" && (t.live.busy || t.held)) || (!quote && !text.trim())} onClick={() => void done()}>{mode === "ask" ? "Ask" : "Keep"}</button></div>
    </Dialog>
  );
}
