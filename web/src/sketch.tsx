import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Dialog, IconButton } from "./ui.tsx";

interface Stroke { colour: string; width: number; rub: boolean; points: [number, number, number][] }
const INKS = ["ink", "#d64545", "#2f7dd1", "#2c9a5f"], NAMES = ["Ink", "Red", "Blue", "Green"];
const RUB = 26;

function draw(c: CanvasRenderingContext2D, strokes: Stroke[], ink: string) {
  c.lineCap = c.lineJoin = "round";
  for (const s of strokes) {
    c.globalCompositeOperation = s.rub ? "destination-out" : "source-over";
    c.strokeStyle = c.fillStyle = s.colour === "ink" ? ink : s.colour;
    const [x, y, p] = s.points[0];
    if (s.points.length === 1) { c.beginPath(); c.arc(x, y, (s.width * p) / 2 + 0.4, 0, 7); c.fill(); continue; }
    // Each piece has its own width, so that a pen's pressure shows.
    for (let i = 1; i < s.points.length; i++) { const a = s.points[i - 1], b = s.points[i]; c.lineWidth = s.width * ((a[2] + b[2]) / 2); c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke(); }
  }
  c.globalCompositeOperation = "source-over";
}
/** What was drawn, cut to its size, dark on white paper so that any model can read it. */
async function picture(strokes: Stroke[]): Promise<File> {
  const seen = strokes.filter((s) => !s.rub).flatMap((s) => s.points), edge = 28, x0 = Math.min(...seen.map((p) => p[0])) - edge, y0 = Math.min(...seen.map((p) => p[1])) - edge, w = Math.max(...seen.map((p) => p[0])) + edge - x0, h = Math.max(...seen.map((p) => p[1])) + edge - y0, scale = Math.min(2, 1800 / Math.max(w, h));
  const make = () => Object.assign(document.createElement("canvas"), { width: Math.round(w * scale), height: Math.round(h * scale) }), layer = make(), paper = make();
  const l = layer.getContext("2d")!, c = paper.getContext("2d")!;
  l.setTransform(scale, 0, 0, scale, -x0 * scale, -y0 * scale);
  draw(l, strokes, "#16161a");
  c.fillStyle = "#fff"; c.fillRect(0, 0, paper.width, paper.height); c.drawImage(layer, 0, 0);
  return new File([await new Promise<Blob>((done) => paper.toBlob((b) => done(b!), "image/png"))], "drawing.png", { type: "image/png" });
}

/** A sheet to draw on: for what is slow to say in words. It is attached to the answer as a picture. */
export function Sketch({ onDone, onClose }: { onDone: (png: File) => void; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null), [strokes, setStrokes] = useState<Stroke[]>([]), [undone, setUndone] = useState<Stroke[]>([]), [ink, setInk] = useState("ink"), [rub, setRub] = useState(false), [grid, setGrid] = useState(true), now = useRef<Stroke | null>(null);
  const paint = () => {
    const el = canvas.current!, c = el.getContext("2d")!, ratio = devicePixelRatio || 1, w = Math.round(el.clientWidth * ratio), h = Math.round(el.clientHeight * ratio);
    if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
    c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, el.width, el.height); c.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw(c, now.current ? [...strokes, now.current] : strokes, getComputedStyle(el).color);
  };
  useEffect(paint);
  useEffect(() => { addEventListener("resize", paint); return () => removeEventListener("resize", paint); });
  const back = () => { const last = strokes.at(-1); if (last) { setStrokes(strokes.slice(0, -1)); setUndone([...undone, last]); } };
  const again = () => { const last = undone.at(-1); if (last) { setUndone(undone.slice(0, -1)); setStrokes([...strokes, last]); } };
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) again(); else back(); } };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });
  const at = (e: PointerEvent | globalThis.PointerEvent): [number, number, number] => { const b = canvas.current!.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top, rub ? 1 : e.pointerType === "pen" ? 0.4 + e.pressure * 1.2 : 1]; };
  const down = (e: PointerEvent) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); now.current = { colour: ink, width: rub ? RUB : 2.4, rub, points: [at(e)] }; paint(); };
  const move = (e: PointerEvent) => { if (!now.current) return; for (const p of e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent]) now.current.points.push(at(p)); paint(); };
  const up = () => { if (!now.current) return; const s = now.current; now.current = null; setStrokes((all) => [...all, s]); setUndone([]); };
  const empty = !strokes.some((s) => !s.rub);
  return (
    <Dialog title="Draw" wide onClose={onClose}>
      <canvas ref={canvas} className={`sheet2 ${grid ? "grid" : ""}`} aria-label="Sheet to draw on" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
      <div className="row wrap">
        <div className="chips">{INKS.map((c, i) => <button key={c} className={`chip inkb ${ink === c && !rub ? "on" : ""}`} onClick={() => { setInk(c); setRub(false); }}><i style={{ background: c === "ink" ? "var(--txt)" : c }} /><span>{NAMES[i]}</span></button>)}<button className={`chip ${rub ? "on" : ""}`} onClick={() => setRub(!rub)}>Eraser</button><button className={`chip ${grid ? "on" : ""}`} onClick={() => setGrid(!grid)}>Squares</button></div>
        <IconButton name="undo" label="Undo (Ctrl+Z)" onClick={back} /><button className="btn sm plain" disabled={!strokes.length} onClick={() => { setStrokes([]); setUndone([]); }}>Clear</button>
        <span className="gap" /><button className="btn plain" onClick={onClose}>Cancel</button><button className="btn go" disabled={empty} onClick={() => void picture(strokes).then(onDone)}>Attach</button>
      </div>
    </Dialog>
  );
}
