import DOMPurify from "dompurify";
import katex from "katex";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { sameTitle } from "../../shared/markup.ts";
import { get, patch, post } from "./api.ts";
import { CardDialog } from "./cards.tsx";
import { Editor } from "./editor/editor.tsx";
import { Icon } from "./icons.tsx";
import { Markdown } from "./markdown.tsx";
import { describe } from "./pane.tsx";
import { attempt, go, toast, useLocal } from "./store.ts";
import type { SourceDoc, TopicView } from "./types.ts";
import { act, Dialog, IconButton, PickedBar, Popup, showIn, usePicked } from "./ui.tsx";
import { Veil } from "./veil.tsx";

/** Which source is open is kept as "id#section", or "id#=Heading" when a link named the heading. */
export function Reader({ t }: { t: TopicView }) {
  const [at, setAt] = useLocal(`reader.${t.id}`, "");
  const [id, anchor] = at.split("#");
  if (!t.sources.some((s) => s.id === Number(id) && s.state === "ready")) return (
    <div className="empty"><Icon name="reader" size={26} /><p>Nothing is open. Choose something from the library, or let the app find material.</p><button className="btn sm" onClick={() => showIn(t.id, "library")}>Go to the library</button></div>
  );
  return <Veil t={t} what="The library"><Open key={id} t={t} id={Number(id)} anchor={anchor ?? ""} onMove={(a) => setAt(`${id}#${a}`)} /></Veil>;
}

function Open({ t, id, anchor, onMove }: { t: TopicView; id: number; anchor: string; onMove: (anchor: string) => void }) {
  const [doc, setDoc] = useState<SourceDoc | null>(null), [here, setHere] = useState(anchor), [writing, setWriting] = useState<{ quote: string; anchor: string; mode: Mode } | null>(null);
  useEffect(() => { void attempt(async () => setDoc(await get(`/api/sources/${id}`))); }, [id]);
  useEffect(() => { if (doc && anchor.startsWith("=")) onMove(doc.outline.find((o) => sameTitle(o.heading, anchor.slice(1)))?.anchor ?? ""); }, [doc, anchor]);
  if (!doc) return <div className="empty"><p>Opening</p></div>;
  const reading = t.readings.find((r) => r.source_id === id), section = doc.outline.find((o) => o.anchor === here);
  const canAsk = !t.live.busy;
  const quiz = (a: string) => void act(t.id, { type: "quiz", sourceId: id, anchor: a });
  return (
    <div className="reader">
      <div className="reader-head">
        {doc.outline.length > 1 && <Popup className="down models" button={(open) => <IconButton name="notebook" label="Contents" onClick={open} />}>
          {(close) => doc.outline.map((o) => <button key={o.anchor} className={`item ${o.anchor === here ? "on" : ""}`} style={{ paddingLeft: 10 + Math.max(0, o.depth - 1) * 14 }} onClick={() => { onMove(""); requestAnimationFrame(() => onMove(o.anchor)); setHere(o.anchor); close(); }}>{o.heading}</button>)}
        </Popup>}
        <span className="t" title={doc.title}>{doc.title}</span>
        {doc.words > 0 && <Popup className="down right" button={(open) => <button className="btn sm" disabled={!canAsk} onClick={open}>Question me</button>}>
          {(close) => <>{section && <button className="item" onClick={() => { quiz(here); close(); }}>On “{section.heading.slice(0, 60)}”</button>}<button className="item" onClick={() => { quiz(""); close(); }}>On all of it</button></>}
        </Popup>}
        <IconButton name="edit" label="Write a note about this source" onClick={() => setWriting({ quote: "", anchor: here, mode: "note" })} />
        {doc.url && <a className="iconbtn" href={doc.url} target="_blank" rel="noreferrer" title="Open the original" aria-label="Open the original"><Icon name="link" /></a>}
      </div>
      {reading && <div className="purpose"><div><b>Read it for this:</b> <Markdown text={reading.purpose} />{reading.heading && <span className="dim"> ({reading.heading})</span>}</div><div className="row"><button className="btn sm go" disabled={!canAsk} onClick={() => void act(t.id, { type: "read", readingId: reading.id })}>I've read it</button><span className="small faint">Then the tutor asks you about it.</span></div></div>}
      {doc.kind === "video" ? <Video url={doc.url} /> : doc.hasFile ? <Pdf doc={doc} anchor={anchor} /> : <Page doc={doc} anchor={anchor} onHere={setHere} onPick={(quote, a, mode) => setWriting({ quote, anchor: a, mode })} />}
      {writing?.mode === "card" ? <CardDialog topicId={t.id} back={writing.quote} onClose={() => setWriting(null)} /> : writing && <Writing t={t} doc={doc} {...writing} mode={writing.mode} onClose={() => setWriting(null)} />}
    </div>
  );
}

type Mode = "note" | "ask" | "card";
function Video({ url }: { url: string }) {
  const id = /[?&]v=([\w-]{11})/.exec(url)?.[1];
  return <iframe src={`https://www.youtube-nocookie.com/embed/${id}`} title="Video" allow="fullscreen; picture-in-picture; encrypted-media" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />;
}
function Pdf({ doc, anchor }: { doc: SourceDoc; anchor: string }) {
  const page = /^p(\d+)$/.exec(anchor)?.[1] ?? "1";
  return <iframe key={page} src={`/api/sources/${doc.id}/file#page=${page}`} title={doc.title} />;
}

function Page({ doc, anchor, onHere, onPick }: { doc: SourceDoc; anchor: string; onHere: (anchor: string) => void; onPick: (quote: string, anchor: string, mode: Mode) => void }) {
  const article = useRef<HTMLElement>(null), page = useRef<HTMLDivElement>(null), save = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { picked, look, clear } = usePicked(article);

  useLayoutEffect(() => {
    // The text comes from other people's pages. Only what DOMPurify lets through is shown.
    const content = DOMPurify.sanitize(doc.html, { RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ["style", "form", "input", "button", "iframe", "svg"], FORBID_ATTR: ["style"] })!;
    for (const e of content.querySelectorAll<HTMLElement>("[data-tex]")) katex.render(e.dataset.tex!, e, { displayMode: e.hasAttribute("data-block"), throwOnError: false, strict: false });
    for (const a of content.querySelectorAll("a[href]")) if (!a.getAttribute("href")!.startsWith("#")) { a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener noreferrer"); }
    for (const i of content.querySelectorAll("img")) i.loading = "lazy";
    article.current!.replaceChildren(content);
    const p = page.current!, part = Number(doc.place);
    if ((!anchor || anchor.startsWith("=")) && part > 0) p.scrollTop = part * p.scrollHeight;
  }, [doc]);
  const jump = (e?: Element | null) => { if (!e) return; e.scrollIntoView({ block: "start" }); e.classList.remove("flash"); requestAnimationFrame(() => e.classList.add("flash")); };
  useEffect(() => { if (anchor && !anchor.startsWith("=")) jump(article.current!.querySelector(`[data-section="${CSS.escape(anchor)}"]`)); }, [doc, anchor]);

  const headings = () => [...article.current!.querySelectorAll<HTMLElement>("[data-section]")];
  const scrolled = () => {
    if (picked) clear();
    clearTimeout(save.current);
    save.current = setTimeout(() => {
      const p = page.current;
      if (!p) return;
      const top = p.getBoundingClientRect().top + 60;
      onHere(headings().findLast((h) => h.getBoundingClientRect().top <= top)?.dataset.section ?? doc.outline[0]?.anchor ?? "");
      void patch(`/api/sources/${doc.id}`, { place: (p.scrollTop / Math.max(1, p.scrollHeight)).toFixed(4) }).catch(() => {});
    }, 400);
  };
  useEffect(() => () => clearTimeout(save.current), []);
  const pick = (mode: Mode) => {
    const at = picked!.range.startContainer, before = headings().findLast((h) => h.contains(at) || !!(h.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING));
    onPick(picked!.text, before?.dataset.section ?? "", mode);
    clear();
  };
  return (
    <div className="page" ref={page} tabIndex={0} onScroll={scrolled} onMouseUp={look} onKeyUp={(e) => { if (e.shiftKey) look(); }}
      onClick={(e) => { const to = (e.target as Element).closest('a[href^="#"]'); if (to) { e.preventDefault(); jump(article.current!.querySelector(`[id="${CSS.escape(decodeURIComponent(to.getAttribute("href")!.slice(1)))}"]`)); } }}>
      <div style={{ maxWidth: 700, margin: "0 auto 18px" }}><h1 style={{ margin: 0 }}>{doc.title}</h1><div className="small faint" style={{ marginTop: 4 }}>{describe(doc)}</div></div>
      <article ref={article} />
      {picked && <PickedBar at={picked}><button className="btn sm plain" onClick={() => pick("note")}><Icon name="notebook" size={13} />Keep</button><button className="btn sm plain" onClick={() => pick("card")}><Icon name="cards" size={13} />Card</button><button className="btn sm plain" onClick={() => pick("ask")}><Icon name="spark" size={13} />Ask the tutor</button></PickedBar>}
    </div>
  );
}

function Writing({ t, doc, quote, anchor, mode, onClose }: { t: TopicView; doc: SourceDoc; quote: string; anchor: string; mode: "note" | "ask"; onClose: () => void }) {
  const [text, setText] = useState("");
  const done = async () => {
    const ok = mode === "ask" ? await act(t.id, { type: "discuss", sourceId: doc.id, quote, text })
      : await attempt(async () => { const n = await post(`/api/topics/${t.id}/notes`, { text, quote, sourceId: doc.id, anchor }); toast("Kept in the notebook.", false, { name: "Open", run: () => go(`/notebook/${n.id}`) }); return true; });
    if (ok) onClose();
  };
  return (
    <Dialog title={mode === "ask" ? "Ask about this passage" : "Keep in the notebook"} onClose={onClose}>
      {quote && <div className="quote" style={{ margin: 0, maxHeight: 180, overflow: "auto" }}>{quote}</div>}
      <Editor field autoFocus rows={4} topicId={t.id} value={text} onChange={setText} onSend={() => { if (quote || text.trim()) void done(); }} placeholder={mode === "ask" ? "What is unclear, or what do you make of it?" : "What does it say, in your own words?"} label={mode === "ask" ? "Your question" : "Your note"} />
      {mode === "ask" && t.question?.state === "open" && <p className="small amber">The question that is waiting will be set aside.</p>}
      <div className="ends"><button className="btn plain" onClick={onClose}>Cancel</button><button className="btn go" disabled={(mode === "ask" && t.live.busy) || (!quote && !text.trim())} onClick={() => void done()}>{mode === "ask" ? "Ask" : "Keep"}</button></div>
    </Dialog>
  );
}
