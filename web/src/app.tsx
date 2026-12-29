import { useEffect } from "react";
import { Looks } from "./additions.tsx";
import { post } from "./api.ts";
import { CardsPage } from "./cards.tsx";
import { Brand, Icon, Logo, type IconName } from "./icons.tsx";
import { NotebookPage } from "./notes.tsx";
import { LibraryPage, NewTopic, Today } from "./pages.tsx";
import { Keys, Palette, useKeys } from "./palette.tsx";
import { ProgressPage } from "./progress.tsx";
import { applyLook, SettingsPage } from "./settings.tsx";
import { attempt, closeTab, go, set, topicOf, useStore } from "./store.ts";
import { TopicScreen } from "./topic.tsx";
import type { AccountView, TopicRow } from "./types.ts";
import { accountLine, ago, IconButton, inDays, modeName, plural, resets, usageOf } from "./ui.tsx";
import { WorkshopPage } from "./workshop.tsx";

export function App() {
  const app = useStore((s) => s.app), route = useStore((s) => s.route), toast = useStore((s) => s.toast), online = useStore((s) => s.online), tabs = useStore((s) => s.tabs), over = useStore((s) => s.over), prefs = app?.prefs;
  const topicId = topicOf(route), page = route.split("?")[0].split("/")[1], topic = app?.topics.find((t) => t.id === topicId);
  useEffect(() => { document.title = topic ? `${topic.title} · Elenchus` : "Elenchus"; }, [topic?.title]);
  useKeys();
  useEffect(() => {
    if (!prefs) return;
    applyLook(prefs);
    if (prefs.theme !== "system") return;
    const now = () => applyLook(prefs), light = matchMedia("(prefers-color-scheme: light)");
    light.addEventListener("change", now);
    return () => light.removeEventListener("change", now);
  }, [prefs]);
  if (!app) return <div className="empty" style={{ height: "100%", alignContent: "center" }}><Brand size={34} /><p>{online ? "Opening" : "The app doesn't answer. Start it again with npm start, or with Start Elenchus.cmd."}</p></div>;
  // The page comes from the disk, so after an update by hand it can be newer than the running server.
  if (!app.prefs) return <div className="empty" style={{ height: "100%", alignContent: "center" }}><Brand size={34} /><p>The app was updated. Close its console window and start it again.</p></div>;

  const working = app.topics.filter((t) => t.busy), due = app.topics.filter((t) => t.state !== "archived").reduce((n, t) => n + t.due, 0);
  const cards = app.cards.due + app.cards.fresh;
  return (
    <div className="frame">
      <Looks />
      <header className="titlebar">
        <button className="brand" onClick={() => go("/today")}><Brand /><span>Elenchus</span></button>
        <nav className="tabs" aria-label="Open topics">
          {tabs.map((id) => app.topics.find((t) => t.id === id)).filter((t) => !!t).map((t) => (
            <div key={t.id} className={`tab ${t.id === topicId ? "on" : ""}`} onAuxClick={(e) => { if (e.button === 1) closeTab(t.id); }}>
              <button onClick={() => go(`/topic/${t.id}`)} title={t.title}><Dot topic={t} /><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.title}</span></button>
              <button className="x" aria-label={`Close ${t.title}`} onClick={() => closeTab(t.id)}><Icon name="close" size={12} /></button>
            </div>
          ))}
        </nav>
        <button className="new" title="Learn something new (Alt+N)" aria-label="Learn something new" onClick={() => go("/new")}><Icon name="plus" /></button>
        <span className="gap" />
        <button className="search" title="Search everything, or do something (Ctrl+K)" onClick={() => set({ over: "search" })}><Icon name="search" size={14} /><span>Search</span><kbd>Ctrl K</kbd></button>
        {app.preview && <span className="banner">Preview with a copy of your data. Nothing here is kept.</span>}
        {!online && <span className="banner">The app doesn't answer. Trying again.</span>}
      </header>
      <div className="body">
        <nav className="rail" aria-label="Pages">
          <Rail to="/today" icon="today" label="Today" on={page === "today"} badge={due} tone="warn" />
          <Rail to="/cards" icon="cards" label="Memory cards" on={page === "cards"} badge={app.cards.due} tone="warn" />
          <Rail to="/notebook" icon="notebook" label="Notebook" on={page === "notebook"} />
          <Rail to="/library" icon="library" label="Library" on={page === "library"} />
          <Rail to="/progress" icon="chart" label="Progress" on={page === "progress"} />
          <Rail to="/workshop" icon="workshop" label="Workshop" on={page === "workshop"} badge={app.workshop.ready} />
          <span className="gap" />
          <button title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts" onClick={() => set({ over: "keys" })}><Icon name="keys" size={19} /></button>
          <Rail to="/settings" icon="settings" label="Settings" on={page === "settings"} />
        </nav>
        <aside className="side">
          <div className="pane-head"><span>Topics</span><span className="gap" /><IconButton name="plus" label="Learn something new" onClick={() => go("/new")} /></div>
          <div className="topics">
            {app.topics.filter((t) => t.state !== "archived").map((t) => <TopicLine key={t.id} t={t} on={t.id === topicId} />)}
            {!app.topics.some((t) => t.state !== "archived") && <p className="faint small" style={{ padding: "4px 8px" }}>Nothing yet. Start with anything you want to understand.</p>}
            {app.topics.some((t) => t.state === "archived") && <details style={{ padding: "10px 8px" }}><summary className="small">Archive · {app.topics.filter((t) => t.state === "archived").length}</summary>{app.topics.filter((t) => t.state === "archived").map((t) => <TopicLine key={t.id} t={t} on={t.id === topicId} />)}</details>}
          </div>
          <div className="pane-head" style={{ borderTop: "1px solid var(--line)" }}><span>Accounts</span><span className="gap" /><IconButton name="refresh" label="Check again" onClick={() => void attempt(() => post("/api/accounts/refresh", { force: true }))} /></div>
          <div className="accounts" style={{ border: 0 }}>{app.accounts.map((a) => <AccountLine key={a.id} a={a} />)}</div>
        </aside>
        <main className="main">
          {topicId ? <TopicScreen key={topicId} id={topicId} />
            : page === "new" ? <NewTopic />
            : page === "library" ? <LibraryPage />
            : page === "notebook" ? <NotebookPage />
            : page === "cards" ? <CardsPage />
            : page === "progress" ? <ProgressPage />
            : page === "workshop" ? <WorkshopPage />
            : page === "settings" ? <SettingsPage />
            : <Today />}
        </main>
      </div>
      <footer className="statusbar">
        {working.map((t) => <span key={t.id} className="purple">The tutor is working on {t.title}</span>)}
        {app.topics.filter((t) => t.plan.busy).map((t) => <span key={`p${t.id}`} className="purple">The planner is working on {t.title}</span>)}
        {app.workshop.building > 0 && <span className="purple">The workshop is building</span>}
        {app.workshop.ready > 0 && <span className="mint">{plural(app.workshop.ready, "change")} ready to try</span>}
        <span className={due ? "amber" : ""}>{due ? `${plural(due, "review")} due` : "No reviews due"}</span>
        {cards > 0 && <span>{plural(cards, "card")} for today</span>}
        <span className="gap" />
        <span>Stored on this computer</span>
      </footer>
      {toast && <div className={`toast ${toast.bad ? "bad" : ""}`} role="status"><span>{toast.text}</span>{toast.act && <button className="link" onClick={() => { toast.act!.run(); set({ toast: null }); }}>{toast.act.name}</button>}</div>}
      {over === "search" && <Palette />}
      {over === "keys" && <Keys />}
    </div>
  );
}

const Rail = ({ to, icon, label, on, badge, tone }: { to: string; icon: IconName; label: string; on: boolean; badge?: number; tone?: string }) => (
  <button className={on ? "on" : ""} title={label} aria-label={label} aria-current={on ? "page" : undefined} onClick={() => go(to)}><Icon name={icon} size={19} />{!!badge && <span className={`badge ${tone ?? ""}`}>{badge}</span>}</button>
);

export function Dot({ topic: t }: { topic: TopicRow }) {
  return <span className={`dot ${t.busy || (t.plan.busy && !t.plan.ok) ? "work" : t.problem ? "bad" : t.due && !t.mode ? "need" : t.state === "mastered" ? "new" : ""}`} />;
}
function lineOf(t: TopicRow): [string, string] {
  if (t.plan.state !== "none" && !t.plan.ok) return t.plan.state === "asking" ? ["The planner has questions", "amber"] : t.plan.busy ? ["Making the plan", "purple"] : t.plan.state === "ready" ? ["The plan is ready to look at", "amber"] : ["The plan isn't finished", "amber"];
  if (t.busy) return ["Working", "purple"];
  if (t.problem) return ["Stopped by a problem", "red"];
  if (t.mode) return [`${modeName(t.mode, t.checkpoint)}${t.waiting ? ", waiting for your answer" : ""}`, ""];
  if (t.due) return [`${plural(t.due, "review")} due`, "amber"];
  if (t.state === "mastered") return ["Assessment passed", "mint"];
  if (t.nextDue) return [`Next review ${inDays(t.nextDue)}`, ""];
  return [t.skills ? plural(t.skills, "skill") : "Not started", ""];
}
function TopicLine({ t, on }: { t: TopicRow; on: boolean }) {
  const [text, tone] = lineOf(t);
  return (
    <button className={`trow ${on ? "on" : ""}`} onClick={() => go(`/topic/${t.id}`)}>
      <Dot topic={t} /><span className="t">{t.title}</span><span className="when">{ago(t.touchedAt)}</span>
      <span className="s"><span className={tone}>{text}</span>{t.skills > 0 && <><Bar part={t.progress} /><span>{t.atTarget}/{t.skills}</span></>}</span>
    </button>
  );
}
export const Bar = ({ part, kind = "" }: { part: number; kind?: string }) => <span className={`bar ${kind || (part >= 1 ? "full" : "")}`}><i style={{ width: `${Math.round(part * 100)}%` }} /></span>;

function AccountLine({ a }: { a: AccountView }) {
  const line = accountLine(a), used = usageOf(a);
  return (
    <button className="arow" onClick={() => go("/settings")} title={a.usage.map((u) => `${u.label}: ${Math.round(u.usedPercent)}%${u.resetsAt ? `, resets ${resets(u.resetsAt)}` : ""}`).join("\n")}>
      <Logo provider={a.provider} size={15} /><span>{a.name}</span>{a.usage.length > 0 ? <Bar part={used / 100} kind={used >= 99.5 ? "out" : "usage"} /> : <span />}
      <span className={`s ${line.tone}`}>{line.text}</span>
    </button>
  );
}
