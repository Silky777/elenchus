import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnnotationMode, getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import { EventBus, LinkTarget, PDFLinkService, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
import { beginOf, lay, MarkPop, Pins, rangeOf, show, spotUnder, usePaint, type Laid, type Marks, type Spot } from "./marks.tsx";
import { useLocal } from "./store.ts";
import type { Mark, SourceDoc } from "./types.ts";
import { IconButton, usePicked, type Picked } from "./ui.tsx";

GlobalWorkerOptions.workerSrc = workerSrc;

export interface Selected { anchor: string; at: number; quote: string }
interface Props {
  doc: SourceDoc; marks: Marks; topicId: number;
  /** Where to go: a page as "p12", and perhaps a mark on it. */
  want: { anchor: string; mark?: Mark } | null; onThere: () => void;
  onHere: (anchor: string) => void; onPlace: (place: string) => void; onAsk?: (m: Mark) => void;
  bar: (picked: Picked, spans: Selected[], clear: () => void) => ReactNode;
}

/** A PDF as it was laid out, with text that can be marked. Only the pages near the one in view are drawn. */
export default function Pdf({ doc, marks, topicId, want, onThere, onHere, onPlace, onAsk, bar }: Props) {
  const box = useRef<HTMLDivElement>(null), viewer = useRef<PDFViewer>(null!), texts = useRef(new Map<number, Laid>()), save = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [ready, setReady] = useState(false), [page, setPage] = useState(1), [drawn, setDrawn] = useState(0), [spots, setSpots] = useState<Spot[]>([]), [problem, setProblem] = useState("");
  const [open, setOpen] = useState<{ mark: Mark; x: number; y: number } | null>(null), [typed, setTyped] = useState<string | null>(null), { picked, look, clear } = usePicked(box);
  const [scale, setScale] = useLocal("pdf.scale", "page-width"), [dark, setDark] = useLocal("pdf.dark", "0"), tell = useRef({ onHere, onPlace });
  tell.current = { onHere, onPlace };
  const pageBox = (n: number) => viewer.current.getPageView(n - 1)?.div as HTMLElement | undefined;

  useEffect(() => {
    const container = box.current!, eventBus = new EventBus(), linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK, externalLinkRel: "noopener noreferrer" });
    const v = new PDFViewer({ container, eventBus, linkService, annotationMode: AnnotationMode.ENABLE });
    let gone = false;
    linkService.setViewer(v);
    viewer.current = v;
    eventBus.on("pagesinit", () => {
      v.currentScaleValue = localStorage.getItem("pdf.scale") ?? "page-width";
      const [n, down] = doc.place.split(":").map(Number), at = n > 0 ? pageBox(n) : undefined;
      if (at) container.scrollTop = at.offsetTop + (down || 0) * at.offsetHeight;
      setReady(true);
    });
    eventBus.on("textlayerrendered", (e: { pageNumber: number }) => { const layer = pageBox(e.pageNumber)?.querySelector(".textLayer"); if (layer) { texts.current.set(e.pageNumber, lay(layer)); setDrawn((n) => n + 1); } });
    eventBus.on("pagechanging", (e: { pageNumber: number }) => { setPage(e.pageNumber); tell.current.onHere(`p${e.pageNumber}`); });
    const task = getDocument({ url: `/api/sources/${doc.id}/file`, cMapUrl: "/pdfjs/cmaps/", standardFontDataUrl: "/pdfjs/standard_fonts/", wasmUrl: "/pdfjs/wasm/", iccUrl: "/pdfjs/iccs/" });
    task.promise.then((pdf) => { if (gone) return; v.setDocument(pdf); linkService.setDocument(pdf, null); },
      (e: Error) => { if (!gone) setProblem(/password/i.test(e.message) ? "This PDF is locked with a password. Save a copy without one and add that." : `This PDF can't be shown: ${e.message}`); });
    let wide = container.clientWidth;
    const watch = new ResizeObserver(() => {
      if (!container.clientWidth || container.clientWidth === wide || !v.pagesCount) return;
      wide = container.clientWidth;
      const s = v.currentScaleValue;
      if (Number.isNaN(Number(s))) v.currentScaleValue = s; else v.update();
    });
    watch.observe(container);
    return () => { gone = true; watch.disconnect(); clearTimeout(save.current); v.setDocument(null as never); void task.destroy(); };
  }, [doc.id]);

  useEffect(() => {
    const list: Spot[] = [];
    for (const [n, laid] of texts.current) {
      if (!laid.pieces[0]?.node.isConnected) { texts.current.delete(n); continue; }
      for (const m of marks.marks) if (m.anchor === `p${n}`) { const range = rangeOf(laid, m.quote, m.at); if (range) list.push({ mark: m, range }); }
    }
    setSpots(list);
  }, [drawn, marks.marks]);
  usePaint(spots);

  // First the page, and once its text is there, the mark on it.
  useEffect(() => {
    if (!ready || !want) return;
    const n = Number(/^p(\d+)$/.exec(want.anchor)?.[1]) || 1, spot = want.mark && spots.find((s) => s.mark.id === want.mark!.id);
    if (spot) { show(box.current!, spot.range); onThere(); return; }
    if (viewer.current.currentPageNumber !== n || !want.mark) viewer.current.scrollPageIntoView({ pageNumber: n });
    if (!want.mark) { onThere(); return; }
    // When the words aren't found on the page, the page itself has to do.
    const t = setTimeout(onThere, 4000);
    return () => clearTimeout(t);
  }, [ready, want, spots]);

  const zoom = (by: number) => { const v = viewer.current; if (by) v.currentScale = Math.min(5, Math.max(0.3, v.currentScale * by)); else v.currentScaleValue = "page-width"; setScale(v.currentScaleValue); };
  const jump = () => { const n = Number(typed); if (n >= 1 && n <= viewer.current.pagesCount) viewer.current.scrollPageIntoView({ pageNumber: Math.round(n) }); setTyped(null); };
  const scrolled = () => {
    if (picked) clear();
    clearTimeout(save.current);
    save.current = setTimeout(() => {
      const n = viewer.current.currentPageNumber, p = viewer.current.pagesCount ? pageBox(n) : undefined;
      if (p && box.current) tell.current.onPlace(`${n}:${Math.min(1, Math.max(0, (box.current.scrollTop - p.offsetTop) / p.offsetHeight)).toFixed(3)}`);
    }, 500);
  };
  /** A selection over several pages becomes a mark on each. */
  const spans = (range: Range): Selected[] => [...texts.current].sort((a, b) => a[0] - b[0]).flatMap(([n, laid]) => {
    const quote = laid.pieces.filter((p) => p.node.isConnected && range.intersectsNode(p.node)).map((p) => p.text.slice(p.node === range.startContainer ? range.startOffset : 0, p.node === range.endContainer ? range.endOffset : undefined)).join(" ").trim();
    return quote ? [{ anchor: `p${n}`, at: beginOf(laid, range), quote }] : [];
  });
  return (
    <div className={`pdfbox ${dark === "1" ? "night" : ""}`}>
      <div className="pdfwhole">
        <div className="pdfscroll" ref={box} tabIndex={0} onScroll={scrolled} onMouseUp={look} onKeyUp={(e) => { if (e.shiftKey) look(); }}
          onClick={(e) => { if (!getSelection()?.isCollapsed) return; const s = spotUnder(spots, e.clientX, e.clientY); if (s) setOpen({ mark: s.mark, x: e.clientX, y: e.clientY }); }}>
          <div className="pdfViewer" /><Pins spots={spots} box={box} onOpen={(mark, x, y) => setOpen({ mark, x, y })} />
        </div>
        {problem ? <div className="veil"><p>{problem}</p><a className="btn" href={`/api/sources/${doc.id}/file`} target="_blank" rel="noreferrer">Open it in the browser</a></div> : !ready && <div className="veil"><p>Opening</p></div>}
      </div>
      {ready && <div className="pdfbar">
        <IconButton name="left" label="Previous page" onClick={() => viewer.current.previousPage()} />
        <input className="input" inputMode="numeric" aria-label="Page" value={typed ?? page} onFocus={(e) => e.target.select()} onChange={(e) => setTyped(e.target.value)} onBlur={() => setTyped(null)} onKeyDown={(e) => { if (e.key === "Enter") jump(); }} /><span className="small faint">of {viewer.current.pagesCount}</span>
        <IconButton name="chevron" label="Next page" onClick={() => viewer.current.nextPage()} />
        <span className="gap" /><IconButton name="eye" label={dark === "1" ? "Pages as they are" : "Dark pages"} on={dark === "1"} onClick={() => setDark(dark === "1" ? "0" : "1")} />
        <button className="iconbtn" title="Smaller" aria-label="Smaller" onClick={() => zoom(1 / 1.15)}>−</button><button className="btn sm plain" disabled={scale === "page-width"} title="As wide as the pane" onClick={() => zoom(0)}>Fit</button><button className="iconbtn" title="Larger" aria-label="Larger" onClick={() => zoom(1.15)}>+</button>
      </div>}
      {picked && bar(picked, spans(picked.range), clear)}
      {open && <MarkPop key={open.mark.id} at={open} mark={marks.marks.find((m) => m.id === open.mark.id) ?? open.mark} marks={marks} topicId={topicId} onAsk={onAsk} onClose={() => setOpen(null)} />}
    </div>
  );
}
