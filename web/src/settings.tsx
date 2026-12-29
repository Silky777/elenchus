import { useEffect, useRef, useState } from "react";
import { AUTO, familyOf, POWERS } from "../../shared/pick.ts";
import { AboutList } from "./about.tsx";
import { del, get, patch, post, put } from "./api.ts";
import { PLAIN } from "./additions.tsx";
import { Editor } from "./editor/editor.tsx";
import { Icon, Logo } from "./icons.tsx";
import { attempt, go, toast, useStore } from "./store.ts";
import { forgetSpeech } from "./speech.tsx";
import type { AccountView, AppState, Choice, Prefs, ProviderId, Role } from "./types.ts";
import { accountLine, ModelPicker, plural, powerName, resets, Select, Sure, Switch } from "./ui.tsx";

const ROLES: [Role, string, string][] = [["tutor", "Tutor", "Asks, grades and explains."], ["planner", "Planner", "Researches a goal and breaks it down into stages, units, skills and steps."], ["librarian", "Librarian", "Searches the web for material."], ["builder", "Builder", "Makes your additions and changes the app itself in the workshop."]];
/** What a job goes back to when nothing is chosen for it. */
const RESET: Record<Role, string> = { tutor: "Automatic, as in the beginning", planner: "Same as the tutor", librarian: "Same as the tutor", builder: "Opus 5.6 with high effort, as in the beginning" };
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
  const app = useStore((s) => s.app)!, p = app.prefs, models = useStore((s) => s.route.includes("?models")), box = useRef<HTMLElement>(null);
  useEffect(() => { if (models) box.current?.scrollIntoView({ block: "start" }); }, [models]);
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
        <Slide name="Learning time a day" about="Today shares it out between reviews, reading and lessons. At 0 it follows the hours a week of your topics" value={p.minutes} min={0} max={360} step={5} unit=" min" onChange={(minutes) => pref({ minutes })} />
        <Slide name="New memory cards a day" about="Cards you already know come back as they fall due" value={p.newCards} min={0} max={60} unit="" onChange={(newCards) => pref({ newCards })} />
        <Slide name="Remember cards with a chance of" about="Higher means more repetitions" value={p.retention} min={75} max={97} unit="%" onChange={(retention) => pref({ retention })} />
        <Speech />
        <div className="item2"><span className="grow"><span>Notifications</span><span className="small faint">When the tutor or the planner is done and you are somewhere else</span></span><Switch on={p.notify} onChange={(on) => void notify(on)}><span className="sr">Notifications</span></Switch></div>
      </div></section>

      <Manner now={p.manner} onSave={(manner) => pref({ manner })} />

      <section><h2>About you</h2><p className="small faint">Every tutor and planner reads it, in all topics.</p><AboutList /></section>

      <section><h2>What else the tutor knows about you</h2><p className="small faint">Noticed while you learned, or written here by you. Remove what isn't true.</p>
        {profile.length > 0 && <div className="list">{profile.map((f) => <div className="item2" key={f.id}><span className="grow" style={{ whiteSpace: "pre-wrap" }}>{f.text}</span><Sure label="Remove" ask="Remove?" className="btn sm plain" onYes={() => void attempt(async () => { await del(`/api/profile/${f.id}`); await load(); })} /></div>)}</div>}
        <Editor field rows={2} value={fact} onChange={setFact} onSend={() => void know()} label="Something about you" placeholder="For example: I think in pictures, and I know Python well" />{fact.trim() && <button className="btn sm" style={{ justifySelf: "start" }} onClick={() => void know()}>Add</button>}</section>

      <section><h2>Who does what</h2><div className="list">{ROLES.map(([role, name, text]) => (
        <div className="item2 wraps" key={role}><span className="grow"><span>{name}</span><span className="small faint">{text}{(role === "planner" || role === "librarian") && !app.ownChoices[role] && app.choices.tutor.accountId !== AUTO ? " Same as the tutor until you choose." : ""}</span></span>
          <ModelPicker right files={role === "builder"} choice={app.choices[role]} now={app.auto[role]} onPick={(c) => choose(role, c)} onReset={app.ownChoices[role] ? () => choose(role, null) : undefined} resetLabel={RESET[role]} /></div>
      ))}</div><p className="small faint">A topic can have its own model: change it below the conversation. Beside every reply stands who gave it, and why that one.</p></section>

      <section><div className="row"><h2>Accounts</h2><span className="gap" /><button className="btn sm" onClick={() => void attempt(() => post("/api/accounts/refresh", { force: true }))}>Check again</button><button className="btn sm" onClick={() => setAdding(!adding)}>Add an account</button></div>
        {adding && <div className="card" style={{ display: "grid" }}><div className="small dim">A second account of the same kind gets its own sign-in and leaves your normal one alone.</div><div className="row wrap">{(["claude", "codex", "antigravity", "omp"] as const).map((x) => <button key={x} className="btn sm" onClick={() => addAccount(x)}><Logo provider={x} />{app.accounts.find((a) => a.provider === x)?.providerName}</button>)}</div></div>}
        <div className="list">{app.accounts.map((a) => <Account key={a.id} id={a.id} />)}</div>
        <p className="small faint">The app uses the command line tools you are already signed in to. It never sees a password and needs no API key.</p></section>

      <section ref={box}><h2>What the automatic choice may use</h2><p className="small faint">It weighs how hard a turn is, what is left of each plan and how often a model had to be corrected here. No model is asked about it.</p>
        <div className="list"><div className="item2 wraps"><span className="grow"><span>It leans towards</span><span className="small faint">{LEAN[p.lean]}</span></span><Select label="What it leans towards" value={p.lean} options={[["best", "The best"], ["balanced", "What fits"], ["save", "Saving"]]} onChange={(lean) => pref({ lean: lean as Prefs["lean"] })} /></div></div>
        <div className="list">{app.accounts.filter((a) => a.models.length > 0).map((a, i) => <Allowed key={a.id} a={a} first={!i} prefs={p} onPref={pref} />)}</div>
        <p className="small faint">Open an account to see what each of its models is taken for, and how it has done here.</p>
      </section>

      <Judge app={app} onPref={pref} />

      <section><h2>Your data</h2><p className="dim small">Your topics, answers, notes and files are in the folder <span className="mono">data</span> next to the app. A copy is made every day and before each update.</p>
        <div className="row wrap"><button className="btn sm" onClick={() => void out()}>Write all notes out for Obsidian</button><span className="small faint">As Markdown files in <span className="mono">data/vault</span>, a folder for each topic</span></div></section>
      <section><h2>About</h2><p className="dim small">The teaching method follows the <a href="https://github.com/janestreet/agent_skills" target="_blank" rel="noreferrer">Socratic tutor skill by Jane Street</a> (MIT licence, kept in <span className="mono">prompts/janestreet</span>).</p></section>
    </div></div>
  );
}

const LEAN: Record<Prefs["lean"], string> = { best: "One rung stronger than a turn needs, and more time to think. Uses your plans up faster", balanced: "The model a turn needs, and a stronger one where a mistake would stay", save: "One rung lighter where a mistake does no harm. Plans, tests and contested grades keep a strong model" };

/** One account in the automatic choice: whether it is used, and what each of its families of models is taken for. */
function Allowed({ a, first, prefs: p, onPref }: { a: AccountView; first: boolean; prefs: Prefs; onPref: (more: Partial<Prefs>) => void }) {
  const list = a.models.filter((m) => m.auto), on = a.inAuto, [open, setOpen] = useState(false), changed = list.filter((m) => p.powers[`${a.provider}:${familyOf(m.id)}`] !== undefined).length;
  const rank = (id: string, value: string) => { const key = `${a.provider}:${familyOf(id)}`, powers = { ...p.powers }; if (value === "") delete powers[key]; else powers[key] = Number(value); onPref({ powers }); };
  // A share says nothing yet when there were only a few turns.
  const wrong = (m: AccountView["models"][number]) => m.trouble >= 0.02 && (m.runs === 1 ? "failed or corrected" : m.runs < 8 ? "some failed or corrected" : `${Math.round(m.trouble * 100)}% failed or corrected`);
  const record = (m: AccountView["models"][number]) => (m.rests ? `Your plan has nothing left for it. Tried again ${resets(m.rests)}` : m.runs ? [plural(m.runs, "turn"), wrong(m), m.seconds && `about ${Math.round(m.seconds)} s for an answer`].filter(Boolean).join(", ") : "Not used here yet");
  return (
    <>
      <div className="item2 wraps"><Logo provider={a.provider} size={16} /><button className="grow unfold" aria-expanded={open && on} disabled={!on} onClick={() => setOpen(!open)}><span className="t">{a.name}{on && <Icon name={open ? "down" : "chevron"} size={12} />}</span><span className="small faint">{a.signedIn === false ? "Isn't signed in, so it is left out for now" : !on ? "Only when you choose it" : `${plural(list.length, "model")}${changed ? `, ${changed} set by you` : ""}`}</span></button>
        {!first && on && <button className="btn sm plain" title="Between two that fit equally well, the first account is taken" onClick={() => void attempt(() => patch(`/api/accounts/${a.id}`, { first: true }))}>Put first</button>}
        <Switch on={on} onChange={(yes) => onPref({ notAuto: yes ? p.notAuto.filter((x) => x !== a.id) : [...p.notAuto, a.id] })}><span className="sr">Use {a.name}</span></Switch></div>
      {on && open && list.map((m) => { const own = p.powers[`${a.provider}:${familyOf(m.id)}`]; return (
        <label className="item2 wraps" key={m.id} style={{ paddingLeft: 43 }}><span className="grow"><span className="t">{m.name}</span><span className="small faint">{record(m)}</span></span>
          <select className="input" style={{ width: 210 }} value={own ?? ""} onChange={(e) => rank(m.id, e.target.value)}><option value="">{own === undefined ? powerName(m.power) : "As the app sees it"}</option>{[4, 3, 2, 1, 0].filter((n) => own !== undefined || n !== m.power).map((n) => <option key={n} value={n}>{n ? POWERS[n as 1] : "Never"}</option>)}</select></label>); })}
    </>
  );
}

/** Jev judges single things in under a second. What it gets is said here, because it goes to another company. */
function Judge({ app, onPref }: { app: AppState; onPref: (more: Partial<Prefs>) => void }) {
  const omp = app.accounts.find((a) => a.provider === "omp");
  if (!omp?.installed) return null;
  return (
    <section><h2>Small checks by Jev</h2><div className="list"><div className="item2"><span className="grow"><span>Let Jev check single things</span><span className="small faint">{!app.prefs.jev ? "Off" : app.jev ? "On" : "Works once OMP Pass is signed in"}</span></span><Switch on={app.prefs.jev} onChange={(jev) => onPref({ jev })}><span className="sr">Let Jev check single things</span></Switch></div></div>
      <p className="small faint">Jev is a small model that comes with OMP Pass. It judges in under a second and writes nothing. The app asks it whether a reply of the tutor gives the answer away, whether an answer takes care to judge, and whether what you typed on a card means the same as its back. For that it is sent the text in question, with keys, mail addresses and your user name taken out. Without it the lessons go on in the same way.</p></section>
  );
}

function Speech() {
  const [asked, setAsked] = useState(() => !!localStorage.getItem("speech.ok"));
  return asked && <div className="item2"><span className="grow"><span>Speaking an answer</span><span className="small faint">Your browser turns it into text, usually with the help of Google or Microsoft</span></span><button className="btn sm" onClick={() => { forgetSpeech(); setAsked(false); }}>Ask me again before the next time</button></div>;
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
