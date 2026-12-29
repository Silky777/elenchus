import { useEffect, useState } from "react";
import { del, get, patch, post, put } from "./api.ts";
import { PLAIN } from "./additions.tsx";
import { Editor } from "./editor/editor.tsx";
import { Logo } from "./icons.tsx";
import { attempt, go, toast, useStore } from "./store.ts";
import type { Choice, Prefs, ProviderId } from "./types.ts";
import { accountLine, ModelPicker, plural, resets, Select, Sure, Switch } from "./ui.tsx";

const ROLES = [["tutor", "Tutor", "Asks, grades and explains. A strong model pays off here."], ["planner", "Planner", "Researches a goal and breaks it down into stages, units, skills and steps. The best model you have pays off here."], ["librarian", "Librarian", "Searches the web for material."], ["builder", "Builder", "Makes your additions and changes the app itself in the workshop."]] as const;
const ACCENTS: [Prefs["accent"], string][] = [["purple", "Purple"], ["blue", "Blue"], ["green", "Green"], ["amber", "Amber"], ["rose", "Rose"]];

/** Kept with the data, and in the browser as well, so that the page has its colours before it asks. */
export function applyLook(p: Pick<Prefs, "theme" | "accent" | "size" | "width" | "reading">) {
  const root = document.documentElement, light = p.theme === "light" || (p.theme === "system" && matchMedia("(prefers-color-scheme: light)").matches);
  root.dataset.theme = light ? "light" : "dark";
  root.dataset.accent = p.accent;
  root.dataset.reading = p.reading;
  root.style.setProperty("--size", `${p.size}px`);
  root.style.setProperty("--width", `${p.width}px`);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#f4f4f6" : "#18181a");
  localStorage.setItem("look", JSON.stringify({ theme: p.theme, accent: p.accent, size: p.size, width: p.width, reading: p.reading }));
}

export function SettingsPage() {
  const app = useStore((s) => s.app)!, p = app.prefs;
  const [profile, setProfile] = useState<{ id: number; text: string }[]>([]), [fact, setFact] = useState(""), [adding, setAdding] = useState(false);
  const load = () => attempt(async () => setProfile(await get("/api/profile")));
  useEffect(() => { void load(); }, []);
  const choose = (role: string, choice: Choice | null) => void attempt(() => put(`/api/choice/${role}`, { choice }));
  const addAccount = (provider: ProviderId) => { setAdding(false); void attempt(async () => { await post("/api/accounts", { provider, name: "" }); toast("Sign in in the browser window that opens."); }); };
  const pref = (more: Partial<Prefs>) => { applyLook({ ...p, ...more }); void attempt(() => patch("/api/prefs", more)); };
  const notify = async (on: boolean) => {
    if (on && (!("Notification" in window) || await Notification.requestPermission() !== "granted")) { toast("The browser doesn't allow notifications for this page. You can change that beside the address.", true); return; }
    pref({ notify: on });
  };
  const know = () => attempt(async () => { if (!fact.trim()) return; await post("/api/profile", { text: fact }); setFact(""); await load(); });
  const out = () => attempt(async () => { const r = await post("/api/vault"); toast(`${plural(r.notes, "note")} written to ${r.folder}.`); });
  return (
    <div className="pagewrap"><div className="sheet">
      <h1>Settings</h1>
      <section><h2>Look</h2><div className="list">
        <div className="item2 wraps"><span className="grow">Colours</span><Select label="Colours" value={p.theme} options={[["dark", "Dark"], ["light", "Light"], ["system", "Like the system"]]} onChange={(theme) => pref({ theme: theme as Prefs["theme"] })} />
          <div className="swatches" role="radiogroup" aria-label="Accent colour">{ACCENTS.map(([a, name]) => <button key={a} role="radio" aria-checked={p.accent === a} aria-label={name} title={name} data-accent={a} className={p.accent === a ? "on" : ""} onClick={() => pref({ accent: a })} />)}</div></div>
        <Slide name="Text size" about="Of lessons, notes and sources" value={p.size} min={12} max={20} unit="px" onChange={(size) => pref({ size })} />
        <Slide name="Line width" about="Of lessons and plans" value={p.width} min={560} max={1200} step={20} unit="px" onChange={(width) => pref({ width })} />
        <div className="item2 wraps"><span className="grow">Font for reading</span><Select label="Font for reading" value={p.reading} options={[["sans", "Sans"], ["serif", "Serif"]]} onChange={(reading) => pref({ reading: reading as Prefs["reading"] })} /></div>
      </div><p className="small faint">For anything beyond that, say in the <button className="link" onClick={() => go("/workshop?wish=")}>workshop</button> how it should look.{PLAIN ? " You opened the app without your own looks. Remove ?plain from the address to have them back." : ""}</p></section>

      <section><h2>Writing and learning</h2><div className="list">
        <div className="item2 wraps"><span className="grow"><span>Enter while writing to the tutor</span><span className="small faint">Ctrl+Enter always sends, and Shift+Enter always starts a new line</span></span><Select label="What Enter does" value={p.enter} options={[["line", "New line"], ["send", "Sends"]]} onChange={(enter) => pref({ enter: enter as Prefs["enter"] })} /></div>
        <Slide name="New memory cards a day" about="Cards you already know come back as they fall due" value={p.newCards} min={0} max={60} unit="" onChange={(newCards) => pref({ newCards })} />
        <Slide name="Remember cards with a chance of" about="Higher means more repetitions" value={p.retention} min={75} max={97} unit="%" onChange={(retention) => pref({ retention })} />
        <div className="item2"><span className="grow"><span>Notifications</span><span className="small faint">When the tutor or the planner is done and you are somewhere else</span></span><Switch on={p.notify} onChange={(on) => void notify(on)}><span className="sr">Notifications</span></Switch></div>
      </div></section>

      <Manner now={p.manner} onSave={(manner) => pref({ manner })} />

      <section><h2>What the tutor knows about you</h2><p className="small faint">Kept across all topics. Every tutor reads it. Remove what isn't true.</p>
        {profile.length > 0 && <div className="list">{profile.map((f) => <div className="item2" key={f.id}><span className="grow" style={{ whiteSpace: "pre-wrap" }}>{f.text}</span><Sure label="Remove" ask="Remove?" className="btn sm plain" onYes={() => void attempt(async () => { await del(`/api/profile/${f.id}`); await load(); })} /></div>)}</div>}
        <Editor field rows={2} value={fact} onChange={setFact} onSend={() => void know()} label="Something about you" placeholder="For example: I think in pictures, and I know Python well" />{fact.trim() && <button className="btn sm" style={{ justifySelf: "start" }} onClick={() => void know()}>Add</button>}</section>

      <section><h2>Who does what</h2><div className="list">{ROLES.map(([role, name, text]) => (
        <div className="item2" key={role}><span className="grow"><span>{name}</span><span className="small faint">{text}{role !== "tutor" && !app.ownChoices[role] ? " Same as the tutor until you choose." : ""}</span></span>
          <ModelPicker right choice={app.choices[role]} onPick={(c) => choose(role, c)} onReset={role !== "tutor" && app.ownChoices[role] ? () => choose(role, null) : undefined} resetLabel="Same as the tutor" /></div>
      ))}</div><p className="small faint">A topic can have its own model: change it below the conversation.</p></section>

      <section><div className="row"><h2>Accounts</h2><span className="gap" /><button className="btn sm" onClick={() => void attempt(() => post("/api/accounts/refresh", { force: true }))}>Check again</button><button className="btn sm" onClick={() => setAdding(!adding)}>Add an account</button></div>
        {adding && <div className="card" style={{ display: "grid" }}><div className="small dim">A second account of the same kind gets its own sign-in and leaves your normal one alone.</div><div className="row wrap">{(["claude", "codex", "antigravity"] as const).map((x) => <button key={x} className="btn sm" onClick={() => addAccount(x)}><Logo provider={x} />{app.accounts.find((a) => a.provider === x)?.providerName}</button>)}</div></div>}
        <div className="list">{app.accounts.map((a) => <Account key={a.id} id={a.id} />)}</div>
        <p className="small faint">The app uses the command line tools you are already signed in to. It never sees a password and needs no API key.</p></section>

      <section><h2>Your data</h2><p className="dim small">Your topics, answers, notes and files are in the folder <span className="mono">data</span> next to the app. A copy is made every day and before each update.</p>
        <div className="row wrap"><button className="btn sm" onClick={() => void out()}>Write all notes out for Obsidian</button><span className="small faint">As Markdown files in <span className="mono">data/vault</span>, a folder for each topic</span></div></section>
      <section><h2>About</h2><p className="dim small">The teaching method follows the <a href="https://github.com/janestreet/agent_skills" target="_blank" rel="noreferrer">Socratic tutor skill by Jane Street</a> (MIT licence, kept in <span className="mono">prompts/janestreet</span>).</p></section>
    </div></div>
  );
}

/** Shows at once what it does, and is saved when it is let go. */
function Slide({ name, about, value, min, max, step = 1, unit, onChange }: { name: string; about: string; value: number; min: number; max: number; step?: number; unit: string; onChange: (n: number) => void }) {
  const [now, setNow] = useState(value);
  useEffect(() => setNow(value), [value]);
  const done = () => { if (now !== value) onChange(now); };
  return <label className="item2 slide"><span className="grow"><span>{name}</span><span className="small faint">{about}</span></span><input type="range" min={min} max={max} step={step} value={now} onChange={(e) => setNow(Number(e.target.value))} onPointerUp={done} onKeyUp={done} onBlur={done} /><span className="n">{now}{unit}</span></label>;
}

function Manner({ now, onSave }: { now: string; onSave: (manner: string) => void }) {
  const [text, setText] = useState(now);
  useEffect(() => setText(now), [now]);
  return (
    <section><h2>How you want to be taught</h2><p className="small faint">Every tutor follows it, as far as the learning stays yours: it still asks before it tells. A topic can have its own under “Goal, depth and teaching”.</p>
      <Editor field rows={3} value={text} onChange={setText} onSend={() => onSave(text)} label="How you want to be taught" placeholder="For example: speak German with me, keep questions short, take examples from cooking, and be strict with proofs" />
      {text !== now && <div className="row"><button className="btn sm go" onClick={() => onSave(text)}>Save</button><button className="btn sm plain" onClick={() => setText(now)}>Cancel</button></div>}</section>
  );
}

function Account({ id }: { id: string }) {
  const a = useStore((s) => s.app)!.accounts.find((x) => x.id === id)!, line = accountLine(a);
  const [name, setName] = useState<string | null>(null);
  const rename = () => { if (name !== null && name.trim() && name !== a.name) void attempt(() => patch(`/api/accounts/${a.id}`, { name })); setName(null); };
  return (
    <div className="item2"><Logo provider={a.provider} size={18} />
      <span className="grow">{name !== null ? <input className="input" autoFocus value={name} aria-label="Name" onChange={(e) => setName(e.target.value)} onBlur={rename} onKeyDown={(e) => { if (e.key === "Enter") rename(); if (e.key === "Escape") setName(null); }} /> : <button className="t" title="Rename" onClick={() => setName(a.name)}>{a.name}</button>}
        <span className={`small ${line.tone || "faint"}`}>{line.text}</span></span>
      {a.usage.length > 0 && !line.tone && <span className="small faint" style={{ textAlign: "right" }}>{a.usage.filter((u) => u.resetsAt).slice(0, 2).map((u) => <span key={u.label} style={{ display: "block" }}>{u.label} resets {resets(u.resetsAt!)}</span>)}</span>}
      {a.installed && a.signedIn === false && !a.busy && <button className="btn sm go" onClick={() => void attempt(() => post(`/api/accounts/${a.id}/signin`))}>Sign in</button>}
      {a.own && <Sure label="Remove" ask="Remove this account and its sign-in?" className="btn sm plain" onYes={() => void attempt(() => del(`/api/accounts/${a.id}`))} />}
    </div>
  );
}
