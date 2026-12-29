import { useEffect, useMemo, useRef, useState } from "react";
import { del, get, patch, post, put } from "./api.ts";
import { Editor } from "./editor/editor.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { Markdown } from "./markdown.tsx";
import { attempt, go, toast, useStore } from "./store.ts";
import type { AdditionView, Additions, TopicView } from "./types.ts";
import { ago, IconButton, ModelPicker, plural, Popup, Select, Sure, Switch } from "./ui.tsx";
import { Veil } from "./veil.tsx";

/**
 * What the learner added to the app: looks, commands and tools. They live in the database and work
 * at once. Changes to the app's own code are ideas and belong to the workshop.
 */
export const KINDS: Record<string, [string, string, IconName]> = {
  look: ["Look", "Looks", "eye"], command: ["Command", "Commands", "bolt"], tool: ["Tool", "Tools", "tool"],
};

/** The commands that make sense right now. */
export const commandsFor = (list: Additions["list"] | undefined, topicId: number, waiting: boolean) =>
  (list ?? []).filter((a) => a.kind === "command" && a.on && (!a.topicId || a.topicId === topicId) && (a.settings.when !== "question" || waiting));

/** The app without the learner's looks, in case one of them made it unusable. */
export const PLAIN = new URLSearchParams(location.search).has("plain");
export function Looks() {
  const list = useStore((s) => s.additions?.list);
  return PLAIN ? null : (list ?? []).filter((a) => a.kind === "look" && a.on).map((a) => <style key={a.id}>{a.body}</style>);
}

// ── A tool in its frame ───────────────────────────────────────────────────

const COLOURS = ["--bg", "--field", "--line", "--edge", "--hover", "--txt", "--dim", "--purple", "--ink", "--mint", "--amber", "--blue", "--red"];
const theme = () => { const s = getComputedStyle(document.documentElement); return { ...Object.fromEntries(COLOURS.map((c) => [c, s.getPropertyValue(c).trim()])), "color-scheme": s.colorScheme }; };

/** The page of a tool is closed off. It can only send the few messages answered here. */
export function ToolFrame({ a, t, onWrite }: { a: AdditionView; t?: TopicView; onWrite?: (text: string) => void }) {
  const frame = useRef<HTMLIFrameElement>(null), [height, setHeight] = useState(180), now = useRef({ t, onWrite }), kept = useRef<unknown>(null), noted = useRef(0);
  now.current = { t, onWrite };
  const look = useStore((s) => s.app?.prefs), data = () => ({ kept: kept.current, topic: t?.title ?? "", goal: t?.goal ?? "", skills: (t?.skillList ?? []).map((s) => ({ title: s.title, level: s.level, target: t!.target, due: s.due })) });
  const say = (what: string) => frame.current?.contentWindow?.postMessage({ elenchus: what, theme: theme(), data: data() }, "*");
  const told = useRef(say);
  told.current = say;
  useEffect(() => {
    let saving: ReturnType<typeof setTimeout> | undefined, value = "";
    const save = () => { clearTimeout(saving); if (saving) void put(`/api/additions/${a.id}/kept`, { value }).catch(() => {}); saving = undefined; };
    const hear = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || !e.data?.elenchus) return;
      const m = e.data as { elenchus: string; height?: number; value?: string; text?: string; title?: string; message?: string };
      if (m.elenchus === "hello") void get(`/api/additions/${a.id}/kept`).then((r) => { try { kept.current = r.value ? JSON.parse(r.value) : null; } catch { kept.current = null; } }, () => {}).finally(() => told.current("start"));
      if (m.elenchus === "height" && Number.isFinite(m.height)) setHeight(Math.min(3000, Math.max(60, m.height! + 2)));
      if (m.elenchus === "keep" && typeof m.value === "string") { value = m.value; try { kept.current = JSON.parse(value); } catch {} clearTimeout(saving); saving = setTimeout(save, 600); }
      if (m.elenchus === "write" && m.text) { if (now.current.onWrite) now.current.onWrite(m.text.slice(0, 20_000)); else toast("There is no answer to write into here. Use it beside a lesson."); }
      // One at a time: a mistake in a tool must not fill the notebook.
      if (m.elenchus === "note" && m.text && Date.now() - noted.current > 1500) {
        noted.current = Date.now();
        const to = now.current.t?.id ?? a.topicId;
        if (to) void attempt(async () => { await post(`/api/topics/${to}/notes`, { title: m.title?.slice(0, 200) || a.name, text: m.text!.slice(0, 50_000) }); toast("Kept in your notebook."); });
        else toast("Notes belong to a topic. Use it beside a lesson.");
      }
      if (m.elenchus === "error" && m.message) void post(`/api/additions/${a.id}/problem`, { message: m.message.slice(0, 500) }).catch(() => {});
    };
    addEventListener("message", hear);
    addEventListener("pagehide", save);
    return () => { removeEventListener("message", hear); removeEventListener("pagehide", save); save(); };
  }, [a.id]);
  useEffect(() => { told.current("data"); }, [t?.skillList, look]);
  return <iframe key={a.updatedAt} ref={frame} className="tool" title={a.name} src={`/panel/${a.id}?v=${encodeURIComponent(a.updatedAt)}`} sandbox="allow-scripts" style={{ height }} />;
}

/** The tools beside a lesson. */
export function ToolsTab({ t, onWrite }: { t: TopicView; onWrite?: (text: string) => void }) {
  const list = useStore((s) => s.additions?.list), tools = (list ?? []).filter((a) => a.kind === "tool" && a.on && a.settings.place !== "today" && (!a.topicId || a.topicId === t.id));
  const [at, setAt] = useState(() => Number(localStorage.getItem(`tool.${t.id}`)) || 0), [more, setMore] = useState(false), shown = tools.find((a) => a.id === at) ?? tools[0];
  const frame = shown && <ToolFrame key={shown.id} a={shown} t={t} onWrite={onWrite} />;
  return (
    <div className="pad">
      {tools.length > 0 && <div className="row"><div className="chips" style={{ flex: 1 }}>{tools.map((a) => <button key={a.id} className={`chip ${a === shown ? "on" : ""}`} title={a.description} onClick={() => { localStorage.setItem(`tool.${t.id}`, String(a.id)); setAt(a.id); setMore(false); }}>{a.name}</button>)}</div>
        <IconButton name="edit" label="Change this tool" onClick={() => go(`/workshop/a${shown.id}`)} /><IconButton name="plus" label="Another tool" on={more} onClick={() => setMore(!more)} /></div>}
      {shown && !more && (shown.settings.material ? <Veil t={t} what={shown.name}>{frame}</Veil> : frame)}
      {shown?.problem && !more && <div className="small amber">It reported a mistake: {shown.problem} <button onClick={() => void attempt(async () => { await post("/api/make", { wish: "It reports a mistake. Find it and repair it.", additionId: shown.id, topicId: t.id }); setMore(true); })}>Have it repaired</button></div>}
      {(!tools.length || more) && <>
        <div style={{ padding: "0 8px", display: "grid", gap: 6 }}><b>Tools for this topic</b><p className="small dim">Say what you want to have at hand, and it is made for you: something to play with, to draw on or to practise with. It works here at once.</p></div>
        <Wish topicId={t.id} examples={EXAMPLES.tool} onPlain={() => setMore(false)} />
      </>}
    </div>
  );
}

/** Tools the learner put on Today. */
export function TodayTools() {
  const list = useStore((s) => s.additions?.list), tools = (list ?? []).filter((a) => a.kind === "tool" && a.on && a.settings.place === "today");
  return tools.map((a) => <section key={a.id}><div className="row"><h2>{a.name}</h2><span className="gap" /><IconButton name="edit" label="Change this tool" onClick={() => go(`/workshop/a${a.id}`)} /></div><ToolFrame a={a} /></section>);
}

// ── Asking for something ──────────────────────────────────────────────────

export const EXAMPLES = {
  tool: ["A function plotter with sliders", "A piano keyboard that names the chord", "A place to sort terms into two groups"],
  all: ["Ask me for a real-world example after every right answer", "A button that asks for a counterexample", "Larger text and a serif font for reading", "A unit circle I can drag", "Warmer colours in the evening", "A list of my open mistakes on Today"],
};

/** One box for every wish. The maker finds out what it takes. */
/** `start`: opened to write a wish, perhaps with its first words. */
export function Wish({ topicId, additionId, examples, start, placeholder, onPlain }: { topicId?: number; additionId?: number; examples?: string[]; start?: string; placeholder?: string; onPlain?: () => void }) {
  const [wish, setWish] = useState(start ?? ""), maker = useStore((s) => s.additions?.maker), app = useStore((s) => s.app)!;
  const send = () => { if (wish.trim() && !maker?.busy) void attempt(async () => { await post("/api/make", { wish, topicId, additionId }); setWish(""); }); };
  const file = () => attempt(async () => { const r = await post("/api/workshop", { title: "", idea: wish }); setWish(""); go(`/workshop/${r.id}`); });
  return (
    <div className="wish">
      <Editor field rows={2} autoFocus={start !== undefined} value={wish} onChange={setWish} onSend={send} label="What should be different?" placeholder={placeholder ?? "What should be different? Say it in your own words."} />
      <div className="row wrap"><button className="btn sm go" disabled={!wish.trim() || maker?.busy} onClick={send}>Make it</button>
        {!additionId && !topicId && wish.trim() && <button className="btn sm plain" title="For a change to the app's own code. It is kept as an idea until you have it built." onClick={() => void file()}>File it as an idea</button>}
        <span className="gap" /><ModelPicker right files choice={app.choices.builder} now={app.auto.builder} onPick={(c) => void attempt(() => put("/api/choice/builder", { choice: c }))} /></div>
      {!wish && !maker?.busy && !maker?.wish && examples && <div className="chips">{examples.map((e) => <button key={e} className="chip" onClick={() => setWish(e)}>{e}</button>)}</div>}
      <Making onDone={onPlain} />
    </div>
  );
}
const WHERE: Record<string, (id: number) => [string, string]> = {
  look: (id) => [`/workshop/a${id}`, "It is on now"], command: (id) => [`/workshop/a${id}`, "Below the conversation, and as /name while you write"], tool: (id) => [`/workshop/a${id}`, "Beside the lesson, under Tools"],
  manner: (id) => [id ? `/topic/${id}` : "/settings", "The tutor follows it from the next turn on"], settings: () => ["/settings", "In the settings"], idea: (id) => [`/workshop/${id}`, "It needs a change to the app. You decide in the workshop whether it is built"],
};
/** What the maker is doing, or did last. */
export function Making({ onDone }: { onDone?: () => void }) {
  const m = useStore((s) => s.additions?.maker), list = useStore((s) => s.additions?.list);
  if (!m || (!m.busy && !m.wish)) return null;
  return (
    <div className="card making">
      <div className="small faint">{m.wish}</div>
      {m.busy ? <div className="row"><span className="thinking"><span className="dot work" /><span className="cut">{m.status || "Working"}</span></span><span className="gap" /><button className="btn sm" onClick={() => void attempt(() => post("/api/make/stop"))}>Stop</button></div> : null}
      {m.made.map((x) => { const [to, where] = WHERE[x.what](x.id), a = list?.find((l) => l.id === x.id && l.kind === x.what), today = a?.settings.place === "today"; return (
        <div className="row" key={`${x.what}${x.id}`}><span className="mint"><Icon name="check" size={14} /></span><span className="grow"><button className="t" onClick={() => go(to)}>{x.name}</button><span className="small faint">{today ? "On Today" : where}</span></span>
          {a && <button className="btn sm plain" onClick={() => void attempt(() => patch(`/api/additions/${a.id}`, { on: !a.on }))}>{a.on ? "Switch off" : "Switch on"}</button>}</div>); })}
      {!m.busy && m.said.trim() && <Markdown text={m.said} />}
      {m.problem && <div className="small amber" style={{ overflowWrap: "anywhere" }}>{m.problem}</div>}
      {!m.busy && <div className="row"><button className="btn sm plain" onClick={() => void attempt(async () => { await post("/api/make/clear"); onDone?.(); })}>Done</button></div>}
    </div>
  );
}

// ── One addition ──────────────────────────────────────────────────────────

const STARTS = {
  command: { name: "New command", description: "What it is for", body: "Ask me for a counterexample to what I just said, and tell me only whether it works." },
  look: { name: "New look", description: "What it changes", body: ":root {\n  --purple: #8ab8f5;\n}\n" },
  tool: { name: "New tool", description: "What it does", body: "<button class=\"go\" id=\"b\">Count</button> <span id=\"n\">0</span>\n<script>\n(async () => {\n  const start = await elenchus.ready;\n  let n = start.kept ?? 0;\n  const show = () => { document.getElementById(\"n\").textContent = n; };\n  document.getElementById(\"b\").onclick = () => { n++; show(); elenchus.keep(n); };\n  show();\n})();\n</script>\n" },
};
/** For those who would rather write it themselves. */
export function ByHand() {
  const make = (kind: keyof typeof STARTS) => attempt(async () => { const r = await post("/api/additions", { kind, ...STARTS[kind], settings: kind === "tool" ? { place: "beside", material: false } : {} }); go(`/workshop/a${r.id}?edit`); });
  return <Popup className="down right" button={(open) => <IconButton name="plus" label="Write one by hand" onClick={open} />}>{(close) => (["command", "look", "tool"] as const).map((k) => <button key={k} className="item" onClick={() => { close(); void make(k); }}><Icon name={KINDS[k][2]} />{KINDS[k][0]}</button>)}</Popup>;
}

export function Addition({ a, editing }: { a: AdditionView; editing?: boolean }) {
  const [edit, setEdit] = useState<{ name: string; description: string; body: string } | null>(null), [kind] = KINDS[a.kind];
  const begin = () => attempt(async () => { const full = await get(`/api/additions/${a.id}`) as AdditionView; setEdit({ name: full.name, description: full.description, body: full.body }); });
  useEffect(() => { if (editing) void begin(); }, [a.id]);
  const save = () => attempt(async () => { await patch(`/api/additions/${a.id}`, edit!); setEdit(null); });
  const settings = (more: object) => void attempt(() => patch(`/api/additions/${a.id}`, { settings: { ...a.settings, ...more } }));
  const frame = useMemo(() => (a.kind === "tool" && !edit ? <ToolFrame a={a} /> : null), [a.id, a.updatedAt, !!edit]);
  return (
    <div>
      <button className="btn sm plain back" onClick={() => go("/workshop")}><Icon name="back" size={14} />Workshop</button>
      <div><div className="row small" style={{ marginBottom: 6 }}><span className={a.on ? "mint" : "faint"}>{a.on ? "On" : "Off"}</span><span className="faint">· {kind}{a.topic ? ` for ${a.topic}` : ""} · {ago(a.updatedAt)}</span></div><h1>{a.name}</h1>{a.description && <p className="dim" style={{ marginTop: 6 }}>{a.description}</p>}</div>
      <div className="row wrap">
        <Switch on={a.on} onChange={(on) => void attempt(() => patch(`/api/additions/${a.id}`, { on }))}>In use</Switch><span className="gap" />
        {!edit && <button className="btn sm" onClick={() => void begin()}>Edit by hand</button>}
        {a.earlier > 0 && <Sure className="btn sm" label="Go back a version" ask={`Go back? ${plural(a.earlier, "earlier version")}`} onYes={() => { setEdit(null); void attempt(() => post(`/api/additions/${a.id}/back`)); }} />}
        <Sure className="btn sm plain danger" label="Delete" ask="Delete it for good?" onYes={() => void attempt(async () => { await del(`/api/additions/${a.id}`); go("/workshop"); })} />
      </div>
      {a.kind === "command" && <div className="row wrap"><span className="small dim">Offered</span><Select label="When it is offered" value={a.settings.when ?? "always"} options={[["always", "Always"], ["question", "While a question waits"]]} onChange={(when) => settings({ when })} /></div>}
      {a.kind === "tool" && <div className="row wrap"><span className="small dim">Stands</span><Select label="Where it stands" value={a.settings.place ?? "beside"} options={[["beside", "Beside lessons"], ["today", "On Today"]]} onChange={(place) => settings({ place })} /><Switch on={!!a.settings.material} onChange={(material) => settings({ material })}><span className="small">It can answer questions, so it is covered while one waits</span></Switch></div>}
      {a.problem && <div className="problem limit"><div>It reported a mistake: {a.problem}</div><div><button className="btn sm" onClick={() => void attempt(() => post("/api/make", { wish: "It reports a mistake. Find it and repair it.", additionId: a.id }))}>Have it repaired</button></div></div>}
      {edit ? <section>
        <input className="input" value={edit.name} aria-label="Name" onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
        <input className="input" value={edit.description} aria-label="What it does" placeholder="What it does" onChange={(e) => setEdit({ ...edit, description: e.target.value })} />
        <Editor field code={a.kind !== "command"} rows={a.kind === "command" ? 5 : 16} value={edit.body} onChange={(body) => setEdit((e) => ({ ...e!, body }))} onSend={() => void save()} label={a.kind === "command" ? "What the tutor is asked" : "Its text"} />
        <div className="row"><button className="btn sm go" onClick={() => void save()}>Save</button><button className="btn sm plain" onClick={() => setEdit(null)}>Cancel</button>{a.kind === "look" && <span className="small faint">If a look makes the app unusable, open it with ?plain at the end of the address.</span>}</div>
      </section> : a.kind === "tool" ? <section><h2>How it looks</h2><div className="toolbox">{frame}</div></section> : <section><h2>{a.kind === "command" ? "What the tutor is asked" : "Its rules"}</h2>{a.kind === "command" ? <Markdown text={a.body} /> : <Markdown text={`\`\`\`css\n${a.body}\n\`\`\``} />}</section>}
      <section><h2>Change it</h2><Wish additionId={a.id} placeholder="What should be different about it?" /></section>
    </div>
  );
}
