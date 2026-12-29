import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { post } from "./api.ts";
import { layers } from "../../shared/plan.ts";
import { attempt } from "./store.ts";
import type { TopicView } from "./types.ts";
import { Meter, plural, showSkill } from "./ui.tsx";

const WIDE = 178, HIGH = 62, ACROSS = 14, ROW = 12, DOWN = 46;

/** What builds on what in one stage: everything stands below what it needs. The rest of the plan is one click away. */
export function Graph({ t }: { t: TopicView }) {
  const now = t.units.find((u) => u.id === t.unitNow)?.stageId, [stageId, setStage] = useState(now ?? t.stages[0]?.id ?? null), [at, setAt] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null), [width, setWidth] = useState(0);
  useLayoutEffect(() => { const b = box.current; if (!b) return; const see = () => setWidth(b.clientWidth); see(); const watch = new ResizeObserver(see); watch.observe(b); return () => watch.disconnect(); }, [stageId]);
  const units = t.units.filter((u) => u.stageId === stageId || (stageId === null && !u.stageId)), order = new Map(units.map((u, i) => [u.id, i])), skills = t.skillList.filter((s) => order.has(s.unitId));
  const known = t.skillList.some((s) => s.builds.length), inside = new Set(skills.map((s) => s.id));

  const { places, tall, lines } = useMemo(() => {
    const cols = Math.max(1, Math.floor((width + ACROSS) / (WIDE + ACROSS))), places = new Map<number, { x: number; y: number }>();
    let y = 0;
    for (const layer of layers(skills.map((s) => ({ id: s.id, builds: s.builds.filter((b) => inside.has(b)) })))) {
      for (let i = 0; i < layer.length; i += cols) {
        const row = layer.slice(i, i + cols), left = (width - row.length * WIDE - (row.length - 1) * ACROSS) / 2;
        row.forEach((id, k) => places.set(id, { x: Math.max(0, left) + k * (WIDE + ACROSS), y }));
        y += HIGH + ROW;
      }
      y += DOWN - ROW;
    }
    return { places, tall: Math.max(HIGH, y - DOWN), lines: skills.flatMap((s) => s.builds.filter((b) => inside.has(b)).map((b) => ({ from: b, to: s.id }))) };
  }, [t.mark, stageId, width]);

  /** Everything a skill rests on, and everything that rests on it. */
  const near = useMemo(() => {
    if (at === null) return null;
    const walk = (next: (id: number) => number[]) => { const seen = new Set<number>(), todo = [at]; while (todo.length) for (const n of next(todo.pop()!)) if (!seen.has(n)) { seen.add(n); todo.push(n); } return seen; };
    return { below: walk((id) => lines.filter((l) => l.to === id).map((l) => l.from)), above: walk((id) => lines.filter((l) => l.from === id).map((l) => l.to)) };
  }, [at, lines]);
  const part = (id: number) => !near || id === at || near.below.has(id) || near.above.has(id);
  const path = (l: { from: number; to: number }) => { const a = places.get(l.from)!, b = places.get(l.to)!, x1 = a.x + WIDE / 2, y1 = a.y + HIGH, x2 = b.x + WIDE / 2, y2 = b.y, bend = Math.max(18, (y2 - y1) / 2); return `M${x1} ${y1}C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`; };

  return (
    <section>
      {t.stages.length > 1 && <div className="chips">{t.stages.map((s, i) => <button key={s.id} className={`chip ${s.id === stageId ? "on" : ""}`} aria-pressed={s.id === stageId} onClick={() => { setStage(s.id); setAt(null); }}><span>{i + 1}. {s.title}</span></button>)}</div>}
      {!skills.length ? <p className="dim">This stage isn't written out yet.</p> : <>
        <p className="small dim">{known ? "Every skill stands below what it needs. Point at one to see what it rests on and what rests on it, and open it with a click." : "The plan doesn't say yet what builds on what."}{!known && t.plan.state === "ready" && !t.planner.busy && <> <button className="link" onClick={() => void attempt(() => post(`/api/topics/${t.id}/plan`, { wish: "Say for every skill what it builds on. Leave the rest as it is." }))}>Let the planner work it out</button></>}</p>
        <div className="graph" ref={box} style={{ height: tall }} onPointerLeave={() => setAt(null)}>
          {width > 0 && <>
            <svg width={width} height={tall} aria-hidden="true">{lines.map((l) => <path key={`${l.from}-${l.to}`} d={path(l)} className={near ? (part(l.from) && part(l.to) ? "on" : "off") : ""} />)}</svg>
            {skills.map((s) => { const p = places.get(s.id)!, other = s.builds.filter((b) => !inside.has(b)).length; return (
              <button key={s.id} className={`node ${s.atTarget ? "done" : ""} ${t.focus === s.id ? "now" : ""} ${part(s.id) ? "" : "off"}`} style={{ left: p.x, top: p.y, width: WIDE, height: HIGH }} onPointerEnter={() => setAt(s.id)} onFocus={() => setAt(s.id)} onBlur={() => setAt(null)} onClick={() => showSkill(t.id, s.id)}
                title={`${s.title}\n${units.find((u) => u.id === s.unitId)?.title ?? ""}${s.builds.length ? `\nBuilds on ${s.builds.map((b) => t.skillList.find((x) => x.id === b)?.title).filter(Boolean).join(", ")}` : ""}`}>
                <span className="name">{s.title}</span><span className="row"><Meter level={s.level} target={t.target} /><span className="gap" />{other > 0 && <span className="faint" style={{ fontSize: 11 }}>{plural(other, "earlier skill")}</span>}</span>
              </button>); })}
          </>}
        </div>
      </>}
    </section>
  );
}
