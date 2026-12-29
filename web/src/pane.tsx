import { useEffect, useMemo, useRef, useState } from "react";
import { ToolsTab } from "./additions.tsx";
import { del, get, patch, post, put } from "./api.ts";
import { Editor } from "./editor/editor.tsx";
import { Icon } from "./icons.tsx";
import { Markdown, Place } from "./markdown.tsx";
import { NotesTab } from "./notes.tsx";
import { StepList } from "./plan.tsx";
import { Reader } from "./reader.tsx";
import { FileButton, LearnWhole, useFiles, Wants } from "./books.tsx";
import { openChat } from "./chats.tsx";
import { attempt, chatPath, go, toast, useLocal } from "./store.ts";
import type { SkillDetail, SkillView, Source, TopicView } from "./types.ts";
import { act, ago, Dialog, IconButton, inDays, KIND_WORDS, Meter, modeName, openSource, plural, site, sourceIcon, Sure, VERDICTS } from "./ui.tsx";

const TABS = [["map", "Map"], ["reader", "Reader"], ["library", "Library"], ["notes", "Notes"], ["tools", "Tools"]] as const;

export function RightPane({ t, onWrite, wide, onWide, onClose, onWidth }: { t: TopicView; onWrite?: (text: string) => void; wide: boolean; onWide: () => void; onClose: () => void; onWidth: (w: number) => void }) {
  const [tab, setTab] = useLocal(`pane.${t.id}`, "map");
  const drag = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => onWidth(Math.round(Math.min(innerWidth * 0.62, Math.max(320, innerWidth - m.clientX))));
    const at = e.currentTarget as HTMLElement;
    at.addEventListener("pointermove", move);
    at.addEventListener("pointerup", () => at.removeEventListener("pointermove", move), { once: true });
  };
  const fresh = t.sources.filter((s) => s.state === "suggested").length, place = useMemo(() => ({ topicId: t.id, depth: 0 }), [t.id]);
  return (
    <section className="beside" aria-label="Beside the conversation">
      <div className="grip" onPointerDown={drag} />
      <div className="ptabs" role="tablist">
        {TABS.map(([key, name], i) => <button key={key} title={`${name} (Alt+${i + 1})`} role="tab" aria-selected={tab === key} className={`p ${tab === key ? "on" : ""}`} onClick={() => setTab(key)}>{name}{key === "library" && fresh > 0 && <span className="mint small">{fresh}</span>}</button>)}
        <span style={{ flex: 1 }} />
        <span className="broad"><IconButton name="wide" label={wide ? "Smaller" : "Larger"} on={wide} onClick={onWide} /></span>
        <IconButton name="close" label="Close the side pane (Alt+0)" onClick={onClose} />
      </div>
      <div className="pbody" style={tab === "reader" ? { overflow: "hidden" } : undefined}>
        <Place.Provider value={place}>{tab === "map" ? <MapTab t={t} /> : tab === "library" ? <LibraryTab t={t} /> : tab === "notes" ? <NotesTab t={t} /> : tab === "tools" ? <ToolsTab t={t} onWrite={onWrite} /> : <Reader t={t} />}</Place.Provider>
      </div>
    </section>
  );
}

// ── Map ───────────────────────────────────────────────────────────────────

function MapTab({ t }: { t: TopicView }) {
  // A link or a search leads to one skill. It opens, with the unit it is in.
  const [wanted, want] = useLocal(`map.${t.id}`, ""), [open, setOpen] = useState<number | null>(Number(wanted) || null), [editing, setEditing] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!wanted) return; setOpen(Number(wanted)); requestAnimationFrame(() => box.current?.querySelector(`[data-skill="${wanted}"]`)?.scrollIntoView({ block: "center" })); want(""); }, [wanted]);
  if (editing) return <MapEditor t={t} onDone={() => setEditing(false)} />;
  // Where the plan is talked over, all of it is at hand.
  if (t.chatKind === "plan") return (
    <div className="pad" ref={box}>{t.stages.map((s, i) => <div key={s.id} style={{ display: "grid", gap: 6 }}>
      <div style={{ padding: "0 8px" }}><div className="small faint">Stage {i + 1} of {t.stages.length}</div><b>{s.title}</b>{s.outcome && <div className="small dim">{s.outcome}</div>}</div>
      <div>{t.units.filter((u) => u.stageId === s.id).map((u) => <Fold key={u.id} u={u} t={t} covered={t.mode === "assessment" || (t.mode === "review" && t.covered)} open={open} setOpen={setOpen} />)}</div>
    </div>)}</div>
  );
  if (!t.skillList.length) return <div className="empty"><Icon name="map" size={26} /><p>The tutor draws a map of what there is to learn once it knows a little about you.</p><button className="btn sm" onClick={() => setEditing(true)}>Draw it myself</button></div>;
  const wrong = t.misconceptions.filter((m) => m.state === "open");
  // Of a long plan the pane shows the stage the learner is in.
  const at = t.skillList.find((s) => s.id === open)?.unitId, planned = t.plan.state !== "none", stage = t.stages.find((s) => s.id === t.units.find((u) => u.id === (at ?? t.unitNow))?.stageId), units = t.units.filter((u) => !stage || u.stageId === stage.id);
  // What was said before would answer the question, so it stays covered like the sources.
  const covered = t.mode === "assessment" || (t.mode === "review" && t.covered);
  return (
    <div className="pad" ref={box}>
      <div style={{ padding: "0 8px", display: "grid", gap: 8 }}>
        <div className="row"><span><b>{t.atTarget}</b> <span className="dim">of {plural(t.skills, "skill")} at level {t.target}</span></span><span className="gap" />{planned ? <button className="btn sm" onClick={() => go(`/topic/${t.id}/plan`)}>Whole plan</button> : <IconButton name="edit" label="Change the map" onClick={() => setEditing(true)} />}</div>
        {t.state === "mastered" ? <div className="small mint">You passed the final assessment.</div>
          : t.readiness.ready ? <button className="btn go" onClick={() => void act(t.id, { type: "start", mode: "assessment" }).then((ok) => { if (ok) go(chatPath(t.id)); })} disabled={t.busy || t.mode === "assessment"}>Take the final assessment</button>
          : <div className="small faint">Final assessment: {t.readiness.left.join(", ")}.</div>}
      </div>
      {planned && stage && <div style={{ padding: "0 8px" }}><div className="small faint">Stage {t.stages.indexOf(stage) + 1} of {t.stages.length}</div><b>{stage.title}</b></div>}
      {planned ? units.map((u) => <Fold key={u.id} u={u} t={t} covered={covered} open={open} setOpen={setOpen} />) : t.units.map((u) => {
        const skills = t.skillList.filter((s) => s.unitId === u.id);
        return <div className="unit" key={u.id}><h3>{u.title}{u.later && !skills.length && <span className="faint" style={{ fontWeight: 400 }}>later</span>}</h3>{skills.map((s) => <Skill key={s.id} s={s} t={t} covered={covered} open={open === s.id} onToggle={() => setOpen(open === s.id ? null : s.id)} />)}</div>;
      })}
      {wrong.length > 0 && <div className="unit"><h3>Misconceptions to clear up</h3>{wrong.map((m) => <div key={m.id} className="small" style={{ padding: "4px 8px" }}>{m.belief}{m.skill && <span className="faint"> · {m.skill}</span>}</div>)}</div>}
      {t.sessions.length > 0 && !covered && <details style={{ padding: "0 8px" }}><summary className="small">Past sessions · {t.sessions.length}</summary>
        <div className="log" style={{ marginTop: 10 }}>{t.sessions.map((s) => <div key={s.id}><div className="faint small">{modeName(s.mode, !!s.stage_id)}, {new Date(s.started_at).toLocaleDateString()}, {plural(s.answers, "answer")}</div>{s.handoff && <Markdown text={s.handoff} />}</div>)}</div></details>}
    </div>
  );
}

function Fold({ u, t, covered, open, setOpen }: { u: TopicView["units"][number]; t: TopicView; covered: boolean; open: number | null; setOpen: (id: number | null) => void }) {
  const skills = t.skillList.filter((s) => s.unitId === u.id), [shown, setShown] = useState<boolean | null>(null), on = shown ?? (u.id === t.unitNow || skills.some((s) => s.id === open)), due = skills.filter((s) => s.due).length;
  return (
    <div className="unit">
      <button className="fold" aria-expanded={on} onClick={() => setShown(!on)}><Icon name={on ? "down" : "chevron"} size={11} /><span style={{ flex: 1 }}>{u.title}</span>{due > 0 && <span className="n amber">{due} due</span>}<span className="n">{skills.length ? `${skills.filter((s) => s.atTarget).length}/${skills.length}` : "outlined"}</span></button>
      {on && skills.map((s) => <Skill key={s.id} s={s} t={t} covered={covered} open={open === s.id} onToggle={() => setOpen(open === s.id ? null : s.id)} />)}
    </div>
  );
}

function Skill({ s, t, covered, open, onToggle }: { s: SkillView; t: TopicView; covered: boolean; open: boolean; onToggle: () => void }) {
  return (
    <div data-skill={s.id}>
      <button className={`skill ${open ? "open" : ""}`} aria-expanded={open} onClick={onToggle}>
        <span>{s.title}</span><Meter level={s.level} target={t.target} />
        <span className="tags">
          {t.focus === s.id && <span className="purple">Working on this</span>}{s.due ? <span className="amber">Review due</span> : s.dueAt && <span>Review {inDays(s.dueAt)}</span>}
          {s.held && <span className="mint" title="You still knew it in a review, days later">Held</span>}{t.focus !== s.id && !s.dueAt && !s.held && <span>{s.level ? s.levelName : "Not started"}</span>}{s.steps.some((x) => x.shown) && s.steps.some((x) => !x.shown) && <span>{s.steps.filter((x) => x.shown).length} of {s.steps.length} steps</span>}
        </span>
      </button>
      {open && <Detail s={s} t={t} covered={covered} />}
    </div>
  );
}
function Detail({ s, t, covered }: { s: SkillView; t: TopicView; covered: boolean }) {
  const [d, setD] = useState<SkillDetail | null>(null);
  useEffect(() => { void attempt(async () => setD(await get(`/api/skills/${s.id}`))); }, [s.id, s.checks, s.level]);
  return (
    <div className="detail">
      {s.description && <div className="dim"><Markdown text={s.description} /></div>}
      <StepList steps={s.steps} />
      <div><div>Level {s.level}: {s.levelName.toLowerCase()}</div>{s.needs.length > 0 && <><div className="faint" style={{ marginTop: 5 }}>For level {s.level + 1}:</div><ul>{s.needs.map((n) => <li key={n}>{n}</li>)}</ul></>}</div>
      {(t.plan.state === "none" || t.plan.ok) && t.mode !== "assessment" && <div className="row wrap"><button className="btn sm" onClick={() => void openChat(t.id, { kind: "talk", skill: s.id })}><Icon name="chat" size={13} />Talk about it</button><button className="btn sm" title="You explain it to someone who doesn't know it yet" onClick={() => void openChat(t.id, { kind: "teach", skill: s.id })}><Icon name="teach" size={13} />Teach it</button></div>}
      {covered && <div className="faint">Your earlier answers are covered while a question is waiting.</div>}
      {!covered && d?.evidence.map((e) => (
        <div className="ev" key={e.id}>
          <div className="row wrap small"><b className={VERDICTS[e.verdict]?.[1]}>{e.purpose === "diagnostic" ? "Diagnostic" : VERDICTS[e.verdict]?.[0]}</b><span className="faint">{KIND_WORDS[e.kind]}{e.aided ? ", with help" : ""}{e.openBook ? ", sources open" : ""}</span><span className="gap" />{e.after !== e.before && <span className={e.after > e.before ? "mint" : "amber"}>{e.before} → {e.after}</span>}<span className="faint">{ago(e.at)}</span></div>
          <div className="q">{e.prompt}</div>
          {e.quote && <div className="quote" style={{ margin: 0 }}>{e.quote}</div>}
          {e.note && <div className="faint small">{e.note}</div>}
        </div>
      ))}
      {d && !d.evidence.length && <div className="faint">No answers yet.</div>}
    </div>
  );
}

interface EditUnit { id?: number; title: string; later: boolean; skills: { id?: number; title: string; description: string }[] }
function MapEditor({ t, onDone }: { t: TopicView; onDone: () => void }) {
  const [units, setUnits] = useState<EditUnit[]>(() => t.units.length ? t.units.map((u) => ({ ...u, skills: t.skillList.filter((s) => s.unitId === u.id).map((s) => ({ id: s.id, title: s.title, description: s.description })) })) : [{ title: "First unit", later: false, skills: [{ title: "", description: "" }] }]);
  const edit = (f: (u: EditUnit[]) => void) => { const next = structuredClone(units); f(next); setUnits(next); };
  const save = () => attempt(async () => { await put(`/api/topics/${t.id}/map`, { units: units.map((u) => ({ ...u, later: u.later && !u.skills.some((s) => s.title.trim()) })) }); onDone(); });
  const swap = (list: unknown[], a: number, b: number) => { if (b >= 0 && b < list.length) [list[a], list[b]] = [list[b], list[a]]; };
  return (
    <div className="pad">
      <p className="small dim">Name what you want to be able to do. Levels stay with a skill when you rename it. Removing a skill also removes it from the reviews.</p>
      {units.map((u, i) => <div key={u.id ?? `n${i}`} style={{ display: "grid", gap: 6 }}>
        <div className="maprow"><input className="input" style={{ fontWeight: 600 }} value={u.title} placeholder="Unit" aria-label="Unit" autoFocus={!u.id && !u.title} onChange={(e) => edit((x) => { x[i].title = e.target.value; })} /><IconButton name="up" label="Move the unit up" onClick={() => edit((x) => swap(x, i, i - 1))} /><IconButton name="trash" label="Remove the unit" onClick={() => edit((x) => { x.splice(i, 1); })} /></div>
        {u.skills.map((s, k) => <div className="maprow" key={s.id ?? `n${k}`} style={{ paddingLeft: 14 }}><input className="input" value={s.title} placeholder="Skill" aria-label="Skill" title={s.description} autoFocus={!s.id && !s.title && !!u.title} onChange={(e) => edit((x) => { x[i].skills[k].title = e.target.value; })} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && s.title.trim()) edit((x) => { x[i].skills.push({ title: "", description: "" }); }); }} /><IconButton name="up" label="Move up" onClick={() => edit((x) => { if (k) swap(x[i].skills, k, k - 1); else if (i) { x[i - 1].skills.push(...x[i].skills.splice(0, 1)); } })} /><IconButton name="trash" label="Remove the skill" onClick={() => edit((x) => { x[i].skills.splice(k, 1); })} /></div>)}
        <button className="btn sm plain" style={{ justifySelf: "start", marginLeft: 8 }} onClick={() => edit((x) => { x[i].skills.push({ title: "", description: "" }); })}><Icon name="plus" size={13} />Skill</button>
      </div>)}
      <button className="btn sm plain" style={{ justifySelf: "start" }} onClick={() => edit((x) => { x.push({ title: "", later: false, skills: [{ title: "", description: "" }] }); })}><Icon name="plus" size={13} />Unit</button>
      <div className="row"><button className="btn sm go" disabled={t.live.busy} title={t.live.busy ? "Wait until the tutor is done" : undefined} onClick={() => void save()}>Save the map</button><button className="btn sm plain" onClick={onDone}>Cancel</button></div>
    </div>
  );
}

// ── Library ───────────────────────────────────────────────────────────────

function LibraryTab({ t }: { t: TopicView }) {
  const files = useFiles(t.id), [drop, setDrop] = useState(false), [link, setLink] = useState(""), [adding, setBusy] = useState(""), [wish, setWish] = useState(""), [paste, setPaste] = useState<{ title: string; text: string } | null>(null);
  const [learn, setLearn] = useState<Source | null>(null), [query, setQuery] = useState(""), [hits, setHits] = useState<{ source_id: number; title: string; heading: string; anchor: string; text: string }[] | null>(null);
  const busy = files.busy || adding, waiting = t.covered, locked = t.mode === "assessment";
  const add = async (what: string, work: () => Promise<{ id: number; words?: number }>) => {
    setBusy(what);
    const r = await attempt(work);
    setBusy("");
    if (r?.words === 0) toast("Added. This PDF has no readable text, so the tutor can't see inside it.");
    return !!r;
  };
  /** What can't be opened stays in the field. */
  const addLinks = async () => {
    const left: string[] = [], links = link.split(/\s+/).filter(Boolean);
    for (const [i, url] of links.entries()) if (!await add(links.length > 1 ? `Opening ${i + 1} of ${links.length}` : "Opening the link", () => post(`/api/topics/${t.id}/sources`, { url }))) left.push(url);
    setLink(left.join("\n"));
  };
  const find = () => attempt(async () => {
    if (!query.trim()) { setHits(null); return; }
    if (waiting) await post(`/api/topics/${t.id}/opened`);
    setHits(await get(`/api/topics/${t.id}/find?q=${encodeURIComponent(query)}`));
  });
  // The page on its own site is a source as well, so visiting it while a question waits is recorded like opening it here.
  const original = (s: Source) => { const label = waiting ? "Open the original. It counts as opening a source" : "Open the original"; return s.url && !locked && <a className="iconbtn" href={s.url} target="_blank" rel="noreferrer" title={label} aria-label={label} onClick={() => { if (waiting) void attempt(() => post(`/api/topics/${t.id}/opened`)); }}><Icon name="link" size={14} /></a>; };
  const ready = t.sources.filter((s) => s.state === "ready") as Source[], fresh = t.sources.filter((s) => s.state === "suggested") as Source[];
  return (
    <div className={`pad drops ${drop ? "drop" : ""}`} onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDrop(true); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(false); }} onDrop={(e) => { setDrop(false); if (e.dataTransfer.files.length) { e.preventDefault(); void files.add([...e.dataTransfer.files]); } }}>
      <Wants t={t} />
      {learn && <Dialog title={`Learn “${learn.title}”`} onClose={() => setLearn(null)}><LearnWhole t={t} id={learn.id} onDone={() => setLearn(null)} /></Dialog>}
      <form style={{ display: "grid", gap: 8 }} onSubmit={(e) => { e.preventDefault(); void addLinks(); }}>
        <div className="row" style={{ alignItems: "flex-start" }}><textarea className="input grows" rows={1} value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void addLinks(); } }} placeholder="Add a web page, PDF, paper or video by link, or several" aria-label="Links, one on each line" /><button className="btn" disabled={!link.trim() || !!busy}>Add</button></div>
        <div className="row small dim">
          <FileButton className="btn sm" onFiles={(l) => void files.add(l)}><Icon name="book" size={14} />Books and files</FileButton>
          <button type="button" className="btn sm plain" onClick={() => setPaste(paste ? null : { title: "", text: "" })}><Icon name="edit" size={14} />Paste text</button>
          {busy && <span className="purple cut">{busy}</span>}
        </div>
        {!busy && <div className="small faint">EPUB, PDF, Word, web pages, Markdown, text and code. You can also drop them here.</div>}
      </form>
      {paste && <div style={{ display: "grid", gap: 8 }}><input className="input" placeholder="Title" value={paste.title} onChange={(e) => setPaste({ ...paste, title: e.target.value })} /><Editor field rows={6} topicId={t.id} value={paste.text} onChange={(text) => setPaste((p) => p && { ...p, text })} label="Text" placeholder="Text, Markdown is fine" /><button className="btn sm" style={{ justifySelf: "start" }} disabled={!paste.text.trim() || !!busy} onClick={() => void add("Adding", () => post(`/api/topics/${t.id}/sources`, paste)).then((ok) => { if (ok) setPaste(null); })}>Add the text</button></div>}

      <form className="card" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 9 }} onSubmit={(e) => { e.preventDefault(); void attempt(() => post(`/api/topics/${t.id}/search`, { wish })); }}>
        <div><b>Find material</b><div className="small dim">Searches the web for good sources on this topic. Every link is opened first, so what you see can be read here.</div></div>
        {t.search.busy ? <div className="row"><span className="thinking" style={{ minWidth: 0, flex: 1 }}><span className="dot work" /><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.search.status || "Searching"}</span></span><span className="small faint">{t.search.found} found</span><button type="button" className="btn sm" onClick={() => void attempt(() => post(`/api/topics/${t.id}/search/stop`))}>Stop</button></div>
          : <div className="row" style={{ alignItems: "flex-start" }}><textarea className="input grows" rows={1} value={wish} onChange={(e) => setWish(e.target.value)} placeholder="Anything special? For example: with exercises" aria-label="What kind of material" /><button className="btn">Find</button></div>}
        {t.search.problem && !t.search.busy && <div className="small amber">{t.search.problem}</div>}
      </form>

      {fresh.length > 0 && <div className="unit"><h3>Found for you</h3>{fresh.map((s) => (
        <div className="src link" key={s.id}><Icon name={sourceIcon(s.kind)} /><button className="t" title="Keep it and read it here" onClick={() => void attempt(() => patch(`/api/sources/${s.id}`, { state: "ready" })).then((r) => { if (r) openSource(t.id, s.id); })}>{s.title}</button>
          <span className="acts">{original(s)}<IconButton name="check" label="Keep in the library" onClick={() => void attempt(() => patch(`/api/sources/${s.id}`, { state: "ready" }))} /><IconButton name="close" label="Don't keep" onClick={() => void attempt(() => del(`/api/sources/${s.id}`))} /></span>
          <span className="s">{s.why}<br />{describe(s)}</span></div>
      ))}</div>}

      {ready.length > 0 ? <>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void find(); }}><input className="input" value={query} disabled={locked} onChange={(e) => { setQuery(e.target.value); if (!e.target.value) setHits(null); }} placeholder="Search inside your sources" aria-label="Search inside your sources" /><button className="btn" disabled={locked}>Search</button></form>
        {query && waiting && <div className="small amber" style={{ marginTop: -8 }}>A question is waiting. Searching counts as opening a source.</div>}
        {hits && <div className="unit">{hits.map((h, i) => <button className="src link" key={i} onClick={() => openSource(t.id, h.source_id, h.anchor)}><Icon name="search" size={14} /><span className="t">{h.heading || h.title}</span><span /><span className="s">{h.text}…<br />{h.title}</span></button>)}{!hits.length && <div className="faint small" style={{ padding: "0 8px" }}>Nothing found.</div>}</div>}
        <div className="unit"><h3>In this library</h3>{ready.map((s) => (
          <div className="src link" key={s.id}><Icon name={sourceIcon(s.kind)} /><button className="t" onClick={() => openSource(t.id, s.id)}>{s.title}</button>
            <span className="acts">{original(s)}{s.kind !== "video" && !t.planner.books.includes(s.id) && <IconButton name="teach" label="Learn all of it" onClick={() => setLearn(s)} />}<Sure label="Remove" ask="Remove?" onYes={() => void attempt(() => del(`/api/sources/${s.id}`))} className="btn sm plain" /></span>
            <span className="s">{describe(s)}{t.planner.books.includes(s.id) && <span className="purple"> · the plan follows it</span>}{!s.opened_at && <span className="mint"> · new</span>}</span></div>
        ))}</div>
      </> : <p className="small faint" style={{ padding: "0 8px" }}>No sources yet. The tutor can use what is here, send you to a passage and question you on it.</p>}
    </div>
  );
}
export const describe = (s: Source) => [s.byline, site(s.url), s.kind === "video" ? "video" : s.words ? `${Math.max(1, Math.round(s.words / 230))} min read` : ""].filter(Boolean).join(" · ");
