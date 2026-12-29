import { useEffect, useState } from "react";
import { ABOUT, type AboutQuestion } from "../../shared/about.ts";
import { get, put } from "./api.ts";
import { Editor } from "./editor/editor.tsx";
import { attempt, set, useStore } from "./store.ts";
import { Dialog } from "./ui.tsx";

type Answers = Record<string, string>;
export function useAbout() {
  const app = useStore((s) => s.app), [said, setSaid] = useState<Answers | null>(null);
  useEffect(() => { void attempt(async () => setSaid(await get("/api/about"))); }, [app]);
  return said;
}

/** What was picked, and what was written beside it, in one line: "a; b; own words". */
const split = (q: AboutQuestion, value: string) => {
  const parts = value ? value.split("; ") : [], picked = parts.filter((p) => q.options.includes(p));
  return { picked, own: parts.filter((p) => !q.options.includes(p)).join("; ") };
};
const join = (picked: string[], own: string) => [...picked, own].filter((x) => x.trim()).join("; ");

/** Asked once for all topics, one question at a time. Every one can be left out. */
export function AboutYou({ onClose }: { onClose: () => void }) {
  const [said, setSaid] = useState<Answers | null>(null), [at, setAt] = useState(0), q = ABOUT[at], last = at === ABOUT.length - 1;
  useEffect(() => { void attempt(async () => setSaid(await get("/api/about"))); }, []);
  if (!said) return null;
  const save = () => attempt(() => put("/api/about", said));
  const leave = async () => { await save(); onClose(); };
  const step = (to: number) => { void save(); if (to >= ABOUT.length) onClose(); else setAt(Math.max(0, to)); };
  const { picked, own } = split(q, said[q.key] ?? ""), change = (p: string[], o: string) => setSaid({ ...said, [q.key]: join(p, o) });
  return (
    <Dialog title="About you" onClose={() => void leave()}>
      <div className="row small faint"><span>{at + 1} of {ABOUT.length}</span><span className="gap" /><span>Every tutor and planner reads it. You can change it in the settings.</span></div>
      <div className="progress"><i style={{ width: `${((at + 1) / ABOUT.length) * 100}%` }} /></div>
      <div key={q.key} style={{ display: "grid", gap: 12, minHeight: 190, alignContent: "start" }}>
        <div><b>{q.question}</b><div className="small dim">{q.why}{q.many ? ". Choose as many as fit" : ""}</div></div>
        {q.options.length > 0 && <div className="chips">{q.options.map((o) => { const on = picked.includes(o); return <button type="button" key={o} className={`chip big ${on ? "on" : ""}`} aria-pressed={on} onClick={() => change(on ? picked.filter((x) => x !== o) : q.many ? [...picked, o] : [o], own)}>{o}</button>; })}</div>}
        <Editor field autoFocus={!q.options.length} rows={q.options.length ? 1 : 3} value={own} onChange={(v) => change(picked, v)} onSend={() => step(at + 1)} label={q.question} placeholder={q.options.length ? "In your own words, if nothing fits" : "In your own words"} />
      </div>
      <div className="ends"><button className="btn plain" onClick={() => void leave()}>Finish later</button><span style={{ flex: 1 }} />{at > 0 && <button className="btn" onClick={() => step(at - 1)}>Back</button>}<button className={`btn ${last || said[q.key]?.trim() ? "go" : ""}`} onClick={() => step(at + 1)}>{last ? "Done" : said[q.key]?.trim() ? "Next" : "Skip"}</button></div>
    </Dialog>
  );
}

/** The answers as a list, for the settings. */
export function AboutList() {
  const said = useAbout(), open = () => set({ over: "about" });
  if (!said) return null;
  const known = ABOUT.filter((q) => said[q.key]);
  return (
    <>
      {known.length > 0 && <div className="list">{known.map((q) => <div className="item2" key={q.key}><span className="grow"><span className="small faint">{q.short}</span><span style={{ whiteSpace: "pre-wrap" }}>{said[q.key]}</span></span></div>)}</div>}
      <button className="btn sm" style={{ justifySelf: "start" }} onClick={open}>{known.length ? "Change the answers" : `Answer ${ABOUT.length} questions about yourself`}</button>
    </>
  );
}
