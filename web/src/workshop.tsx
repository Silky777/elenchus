import { useEffect, useState } from "react";
import { Addition, ByHand, EXAMPLES, KINDS, Wish } from "./additions.tsx";
import { get, patch, post, put } from "./api.ts";
import { Editor } from "./editor/editor.tsx";
import { Icon } from "./icons.tsx";
import { Markdown } from "./markdown.tsx";
import { attempt, go, loadWorkshop, useStore } from "./store.ts";
import type { Proposal, WorkshopView } from "./types.ts";
import { ago, ModelPicker, plural, Sure } from "./ui.tsx";

const STATES: Record<string, [string, string]> = {
  suggested: ["Idea", ""], building: ["Building", "purple"], ready: ["Ready to try", "mint"], failed: ["Needs attention", "amber"], applied: ["Part of the app", "mint"], reverted: ["Undone", ""], dismissed: ["Dismissed", ""],
};
const ORIGIN: Record<string, string> = { you: "Your idea", tutor: "From the tutor", scout: "From a look at the app" };
const GROUPS: [string, string[]][] = [["In work", ["building", "ready", "failed"]], ["Ideas", ["suggested"]], ["Part of the app", ["applied"]], ["Put aside", ["reverted", "dismissed"]]];

export function WorkshopPage() {
  const w = useStore((s) => s.workshop), additions = useStore((s) => s.additions?.list) ?? [], route = useStore((s) => s.route), [path, asked] = route.split("?"), params = new URLSearchParams(asked);
  useEffect(() => loadWorkshop(), []);
  if (!w) return <div className="empty"><p>Opening</p></div>;
  const part = path.split("/")[2] ?? "", id = Number(part) || null, open = w.proposals.find((p) => p.id === id), own = additions.find((a) => `a${a.id}` === part);
  return (
    <div className={`shop ${open || own ? "reading" : params.has("wish") ? "asking" : ""}`}>
      <div className="left">
        <div className="top">
          <button className={`btn ${open || own ? "" : "go"}`} onClick={() => go("/workshop?wish=")}><Icon name="plus" size={14} />Ask for something</button>
          {w.scouting ? <div className="thinking"><span className="dot work" /><span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{w.scouting}</span></div>
            : <button className="btn sm" onClick={() => void attempt(() => post("/api/workshop/scout"))}><Icon name="spark" size={14} />Let the app look for improvements</button>}
          {w.last && !w.scouting && <div className="small faint">{w.last}</div>}
          <label className="switch small"><input type="checkbox" checked={w.auto} onChange={(e) => void attempt(() => put("/api/workshop/auto", { on: e.target.checked }))} /><span className="dim">Look by itself every five sessions</span></label>
        </div>
        <div className="list2">
          <div className="pane-head" style={{ padding: "0 2px 0 10px" }}><span>Your additions</span><span className="gap" /><ByHand /></div>
          {additions.map((a) => <button key={a.id} className={`idea ${a === own ? "on" : ""}`} onClick={() => go(`/workshop/a${a.id}`)}><span>{a.name}</span><span className="s"><Icon name={KINDS[a.kind][2]} size={12} /><span>{KINDS[a.kind][0]}{a.topic ? ` for ${a.topic}` : ""}</span>{!a.on && <span>· off</span>}{a.problem && <span className="amber">· reported a mistake</span>}</span></button>)}
          {!additions.length && <p className="small faint" style={{ padding: "0 10px 8px" }}>Looks, commands and tools you ask for are listed here. They work at once.</p>}
          {GROUPS.map(([name, states]) => { const list = w.proposals.filter((p) => states.includes(p.state)); return list.length > 0 && <div key={name}><div className="pane-head" style={{ padding: "0 10px" }}>{name}</div>{list.map((p) => (
            <button key={p.id} className={`idea ${p.id === id ? "on" : ""}`} onClick={() => go(`/workshop/${p.id}`)}><span>{p.title}</span><span className="s">{p.state === "building" && <span className="dot work" />}<span className={STATES[p.state][1]}>{p.state === "building" ? p.status || "Building" : p.state === "suggested" ? ORIGIN[p.origin] : STATES[p.state][0]}</span><span>· {ago(p.updatedAt)}</span></span></button>))}</div>; })}
        </div>
      </div>
      <div className="work">{open ? <Idea key={open.id} p={open} w={w} /> : own ? <Addition key={own.id} a={own} editing={params.has("edit")} /> : <div style={{ gap: 14 }}>
        <button className="btn sm plain back" onClick={() => go("/workshop")}><Icon name="back" size={14} />Workshop</button>
        <h1>Make this app your own</h1>
        <p className="dim" style={{ maxWidth: "62ch" }}>Say what should be different. Colours, commands for the tutor, the way you are taught, and small tools to work with are made at once. What needs the app itself to change is filed as an idea.</p>
        <Wish key={params.get("wish") ?? ""} start={params.get("wish") ?? undefined} examples={EXAMPLES.all} />
        <h2 style={{ marginTop: 14 }}>Changes to the app itself</h2>
        <p className="dim" style={{ maxWidth: "62ch" }}>Ideas come from you, from the tutor when something gets in the way of a lesson, and from an agent that looks at how the app is used. Nothing is built until you say so.</p>
        <ol className="dim" style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 6, maxWidth: "62ch" }}>
          <li>An agent builds the change in a copy of the app. Your learning data isn't in that copy.</li><li>The app runs its tests, builds the page and starts the changed version once.</li><li>You try it in a preview, read what changed and apply it, or not.</li><li>The app restarts with the change. If it doesn't start, the change is undone. You can also undo it later.</li>
        </ol>
      </div>}</div>
    </div>
  );
}

function Idea({ p, w }: { p: Proposal; w: WorkshopView }) {
  const [wish, setWish] = useState(""), [edit, setEdit] = useState<{ title: string; problem: string; idea: string } | null>(null), [busy, setBusy] = useState("");
  const run = async (what: string, words: string, body: object = {}) => { setBusy(words); const r = await attempt(async () => (await post(`/api/workshop/${p.id}/${what}`, body)) ?? {}); setBusy(""); return r; };
  const build = async () => { if (await run("build", "Starting", { wish })) setWish(""); };
  const preview = async () => {
    // Opened first, because a window that opens after a wait is blocked.
    const tab = open("about:blank", "_blank"), r = await run("preview", "Starting the preview");
    if (r?.url && tab) tab.location.href = r.url; else tab?.close();
  };
  const [state, tone] = STATES[p.state], trying = w.trying?.id === p.id, { choices, auto } = useStore((s) => s.app)!;
  const picker = <ModelPicker files choice={choices.builder} now={auto.builder} onPick={(c) => void attempt(() => put("/api/choice/builder", { choice: c }))} />;
  return (
    <div>
      <button className="btn sm plain back" onClick={() => go("/workshop")}><Icon name="back" size={14} />Workshop</button>
      <div><div className="row small" style={{ marginBottom: 6 }}><span className={tone || "faint"}>{state}</span><span className="faint">· {ORIGIN[p.origin]}{p.topic ? `, while learning ${p.topic}` : ""} · {ago(p.updatedAt)}</span></div><h1>{p.title}</h1></div>

      {p.state === "building" && <div className="card" style={{ alignItems: "center" }}><span className="thinking" style={{ flex: 1, minWidth: 0 }}><span className="dot work" /><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.status || "Building"}</span></span><button className="btn sm" onClick={() => void run("stop", "Stopping")}>Stop</button></div>}
      {p.problemNow && <div className="problem limit"><div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{p.problemNow.slice(0, 1500)}</div></div>}

      {edit ? <section><input className="input" value={edit.title} aria-label="Title" onChange={(e) => setEdit({ ...edit, title: e.target.value })} /><Editor field rows={3} value={edit.problem} placeholder="What is wrong or missing now?" label="The problem" onChange={(problem) => setEdit((e) => e && { ...e, problem })} /><Editor field rows={6} value={edit.idea} placeholder="What should it do?" label="The idea" onChange={(idea) => setEdit((e) => e && { ...e, idea })} />
        <div className="row"><button className="btn sm go" onClick={() => void attempt(async () => { await patch(`/api/workshop/${p.id}`, edit); setEdit(null); })}>Save</button><button className="btn sm plain" onClick={() => setEdit(null)}>Cancel</button></div></section>
        : <>{p.problem && <section><h2>The problem</h2><Markdown text={p.problem} /></section>}{p.idea && p.idea !== p.title && <section><h2>The idea</h2><Markdown text={p.idea} /></section>}</>}

      {p.report && <section><h2>What changed</h2><Markdown text={p.report.summary} /><h3 style={{ marginTop: 6 }}>How to see it</h3><Markdown text={p.report.try_it} />{p.report.concerns && <><h3 style={{ marginTop: 6 }}>Worth knowing</h3><Markdown text={p.report.concerns} /></>}</section>}
      {p.checks.length > 0 && <section><h2>Checks</h2>{p.checks.map((c) => <div key={c.name}><div className="row small"><span className={c.ok ? "mint" : "red"}><Icon name={c.ok ? "check" : "close"} size={14} /></span>{c.name}<span className="faint">{c.seconds.toFixed(0)} s</span></div>{!c.ok && c.output && <pre className="out">{c.output}</pre>}</div>)}</section>}
      {p.files.length > 0 && <Files p={p} />}

      {["suggested", "failed", "ready"].includes(p.state) && !edit && <section style={{ borderTop: "1px solid var(--line)", paddingTop: 18, gap: 12 }}>
        {p.state === "ready" && <div className="row wrap">
          {trying ? <><a className="btn go" href={w.trying!.url} target="_blank" rel="noreferrer">Open the preview</a><button className="btn" onClick={() => void attempt(() => post("/api/workshop/preview/stop"))}>Stop the preview</button></> : <button className="btn go" disabled={!!busy} onClick={() => void preview()}>Try it</button>}
          <Sure className="btn" label="Apply" ask="Apply and restart the app?" onYes={() => void run("apply", "Applying. This takes a minute")} />
          <span className="small faint">The preview uses a copy of your data.</span>
        </div>}
        <Editor field rows={2} value={wish} onChange={setWish} placeholder={p.state === "suggested" ? "Anything to add for the builder? (optional)" : "What should be different?"} label="For the builder" />
        <div className="row wrap">
          <button className={`btn ${p.state === "ready" ? "" : "go"}`} disabled={!!busy || (p.state === "ready" && !wish.trim())} onClick={() => void build()}>{p.state === "suggested" ? "Build it" : p.state === "ready" ? "Ask for the change" : "Try again"}</button>{picker}<span className="gap" />
          {p.state === "suggested" && <button className="btn plain" onClick={() => setEdit({ title: p.title, problem: p.problem, idea: p.idea })}>Edit</button>}
          <Sure className="btn plain" label="Dismiss" ask={p.state === "suggested" ? "Dismiss it?" : "Throw this change away?"} onYes={() => void run("dismiss", "Dismissing")} />
        </div>
      </section>}
      {p.state === "applied" && <div className="row"><Sure className="btn" label="Undo this change" ask="Undo it and restart the app?" onYes={() => void run("revert", "Undoing. This takes a minute")} /></div>}
      {["dismissed", "reverted"].includes(p.state) && <div className="row">{p.state === "dismissed" ? <button className="btn" onClick={() => void run("restore", "Restoring")}>Bring it back</button> : <button className="btn" disabled={!!busy} onClick={() => void build()}>Build it again</button>}</div>}
      {busy && <div className="thinking"><span className="dot work" />{busy}</div>}

      {p.log.length > 0 && <details open={p.state === "building"}><summary>What the builder said · {p.log.length}</summary><div className="log" style={{ marginTop: 12 }}>{p.log.map((l, i) => <div key={i}><div className="faint small">{l.role === "you" ? "You" : "Builder"}, {ago(l.created_at)}</div><Markdown text={l.text} /></div>)}</div></details>}
    </div>
  );
}

function Files({ p }: { p: Proposal }) {
  const [diff, setDiff] = useState<string | null>(null);
  useEffect(() => setDiff(null), [p.updatedAt]);
  const close = p.files.filter((f) => f.note);
  return (
    <section>
      <h2>{plural(p.files.length, "file")}</h2>
      {close.length > 0 && <div className="small amber">Look at {close.length === 1 ? "one of them" : `${close.length} of them`} before you apply this.</div>}
      <div>{p.files.map((f) => <div className="file" key={f.path}><span className="faint">{f.status}</span><span className="mono" style={{ overflowWrap: "anywhere" }}>{f.path}</span><span className="mono"><span className="mint">+{f.added}</span> <span className="red">−{f.removed}</span></span>{f.note && <span className="w amber">This {f.note}.</span>}</div>)}</div>
      {diff === null ? <button className="btn sm" style={{ justifySelf: "start" }} onClick={() => void attempt(async () => setDiff((await get(`/api/workshop/${p.id}/diff`)).diff))}>Show the code</button>
        : <div className="diff">{diff.split("\n").filter((l) => !/^(index |--- |\+\+\+ |new file|deleted file)/.test(l)).map((l, i) => <div key={i} className={l.startsWith("diff ") ? "f" : l.startsWith("@@") ? "h" : l.startsWith("+") ? "a" : l.startsWith("-") ? "d" : ""}>{l.startsWith("diff ") ? l.replace(/^diff --git a\/(.*) b\/.*$/, "$1") : l || " "}</div>)}</div>}
    </section>
  );
}
