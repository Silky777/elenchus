import { useEffect, useRef, useState, type CSSProperties } from "react";
import { del, get, patch, post } from "./api.ts";
import { Composer, type ComposerHandle } from "./composer.tsx";
import { Editor } from "./editor/editor.tsx";
import { RightPane } from "./pane.tsx";
import { PlanView } from "./plan.tsx";
import { ChatsPane } from "./chats.tsx";
import { Icon } from "./icons.tsx";
import { attempt, chatPath, closeTab, forget, go, keyOf, loadTopic, narrow, set, useLocal, useStore } from "./store.ts";
import { Conversation } from "./talk.tsx";
import type { TopicView } from "./types.ts";
import { act, Dialog, IconButton, Item, modeName, Popup, Select, Sure, Until } from "./ui.tsx";

export function TopicScreen({ id, chat }: { id: number; chat: number }) {
  const t = useStore((s) => s.topics[keyOf(id, chat)]), row = useStore((s) => s.app?.topics.find((x) => x.id === id));
  const [open, setOpen] = useLocal("pane.open", "1"), [width, setWidth] = useLocal("pane.width", "410"), [wide, setWide] = useLocal("pane.wide", "0");
  const [atPlan, setAtPlan] = useLocal("pane.plan", "0"), side = useStore((s) => s.side === id), route = useStore((s) => s.route), composer = useRef<ComposerHandle>(null), [dialog, setDialog] = useState<"" | "finish" | "edit">("");
  useEffect(() => loadTopic(id, chat), [id, chat]);
  // A chat that was deleted elsewhere leads back to the lessons. One that was opened just now isn't in the list yet, but the server knows it.
  const missing = !!row && chat > 0 && !row.chats.some((c) => c.id === chat);
  useEffect(() => {
    if (!missing) return;
    let here = true;
    void get(`/api/topics/${id}`).then((now: TopicView) => { if (here && !now.chats.some((c) => c.id === chat)) { forget(id, chat); go(chatPath(id)); } }, () => {});
    return () => { here = false; };
  }, [missing, id, chat]);
  useSpent(id);
  if (!t) return <div className="empty"><p>Opening</p></div>;
  // Beside a plan the pane stays closed until something is opened in it.
  const plan = t.chatKind !== "plan" && t.plan.state !== "none" && (!t.plan.ok || /\/plan\b/.test(route)), shown = (plan ? atPlan : open) === "1";
  const toggle = () => { if (narrow()) set({ side: side ? 0 : id }); else (plan ? setAtPlan : setOpen)(shown ? "0" : "1"); };
  const head = <Head t={t} plan={plan} onDialog={setDialog} onPane={toggle} pane={shown} />;
  const dialogs = <>{dialog === "finish" && <Finish t={t} onClose={() => setDialog("")} />}{dialog === "edit" && <EditTopic t={t} onClose={() => setDialog("")} />}</>;
  return (
    <div className={`topic ${!shown ? "solo" : wide === "1" ? "wide" : ""} ${side ? "showside" : ""}`} style={{ "--right": `${width}px` } as CSSProperties}>
      <section className="talk">
        {head}
        {plan ? <PlanView t={t} /> : <Conversation t={t} onQuote={(s) => composer.current?.quote(s)} />}
        {plan ? null : t.held ? <div className="composer-wrap"><div className="column"><div className="problem limit"><div><b>This chat waits</b><div className="dim small">Nothing else is open during an assessment. It goes on here as soon as the assessment is over.</div></div><div><button className="btn sm" onClick={() => go(chatPath(id))}>Back to the assessment</button></div></div></div></div>
          : <Composer t={t} handle={composer} onFinish={() => (t.session?.answers ? setDialog("finish") : void act(t.id, { type: "finish" }))} />}
      </section>
      {(shown || side) && <RightPane t={t} onWrite={plan ? undefined : (s) => composer.current?.write(s)} wide={wide === "1"} onWide={() => setWide(wide === "1" ? "0" : "1")} onClose={toggle} onWidth={(w) => { setWide("0"); setWidth(String(w)); }} />}
      {dialogs}
    </div>
  );
}

/** Counts the time someone is really at work here: the page is in view and something was done in the last minutes. */
function useSpent(id: number) {
  useEffect(() => {
    let last = Date.now(), seconds = 0;
    const alive = () => { last = Date.now(); }, events = ["pointermove", "keydown", "wheel", "pointerdown"] as const;
    const tell = () => { const n = seconds; seconds = 0; if (n > 4) void post(`/api/topics/${id}/time`, { seconds: n }).catch(() => {}); };
    const tick = setInterval(() => { if (document.visibilityState === "visible" && Date.now() - last < 180_000) seconds += 10; if (seconds >= 60) tell(); }, 10_000);
    for (const e of events) addEventListener(e, alive, { passive: true });
    return () => { clearInterval(tick); for (const e of events) removeEventListener(e, alive); tell(); };
  }, [id]);
}

// ── Head ──────────────────────────────────────────────────────────────────

function Head({ t, onPane, pane, plan, onDialog }: { t: TopicView; onPane?: () => void; pane?: boolean; plan: boolean; onDialog: (d: "finish" | "edit") => void }) {
  const s = t.session, side = t.chat > 0, row = useStore((x) => x.app?.topics.find((y) => y.id === t.id));
  // Where there is no room for the side column, its list opens from the name.
  const list = row && <span className="chatlist"><Popup className="down chatmenu" button={(open) => <IconButton name="list2" label="Chats of this topic" onClick={open} />}>{() => <ChatsPane t={row} chat={t.chat} plan={plan} />}</Popup></span>;
  return (
    <div className="talk-head">
      {list}
      {side && <span className="dim"><Icon name={t.chatKind === "teach" ? "teach" : t.chatKind === "plan" ? "map" : "chat"} /></span>}
      <h2 title={side ? t.chatTitle || t.title : t.title}>{side ? t.chatTitle || (t.chatKind === "teach" ? "Teaching" : "New chat") : t.title}</h2>
      {side ? <span className="small faint cut long">{t.title}</span> : t.plan.state !== "none" && !t.plan.ok ? <span className="chip purple">Planning</span> : s && <span className="chip purple mode">{modeName(s.mode, !!s.stageId)}</span>}
      {s?.minutes && <Clock start={s.startedAt} minutes={s.minutes} />}
      {!side && t.plan.state !== "none" && t.plan.ok && <Select label="What to show" value={plan ? "plan" : "talk"} options={[["talk", "Lesson"], ["plan", "Plan"]]} onChange={(v) => go(`/topic/${t.id}${v === "plan" ? "/plan" : ""}`)} />}
      <span style={{ flex: 1 }} />
      {t.chatKind === "plan" && <button className="btn sm" onClick={() => go(`/topic/${t.id}/plan`)}>Whole plan</button>}
      {!plan && !side && s && s.mode !== "diagnostic" && s.mode !== "assessment" && !t.live.busy && <button className="btn sm" onClick={() => (s.answers ? onDialog("finish") : void act(t.id, { type: "finish" }))}>Finish<span className="long">session</span></button>}
      <Popup className="down right" button={(open) => <IconButton name="dots" label="More" onClick={open} />}>
        {(close) => <>
          <Item icon="edit" onClick={() => { onDialog("edit"); close(); }}>Goal, depth and teaching</Item>
          {t.plan.state === "none" && <Item icon="map" onClick={() => { void attempt(async () => { await post(`/api/topics/${t.id}/plan`, {}); go(`/topic/${t.id}/plan`); }); close(); }}>Make a learning plan</Item>}
          <Item icon="chart" onClick={() => { go(`/progress?topic=${t.id}`); close(); }}>Progress in this topic</Item>
          <Item icon="cards" onClick={() => { go(`/cards?topic=${t.id}`); close(); }}>Memory cards</Item>
          <Item icon="doc" onClick={() => { location.href = `/api/topics/${t.id}/export`; close(); }}>Save as a Markdown file</Item>
          <Item icon="flag" onClick={() => { void attempt(() => patch(`/api/topics/${t.id}`, { state: t.state === "archived" ? "active" : "archived" })); close(); }}>{t.state === "archived" ? "Take out of the archive" : "Move to the archive"}</Item>
        </>}
      </Popup>
      {onPane && <IconButton name="pane" label={pane ? "Hide the side pane" : "Show the side pane"} on={pane} onClick={onPane} />}
    </div>
  );
}

function Clock({ start, minutes }: { start: string; minutes: number }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 20_000); return () => clearInterval(t); }, []);
  const left = Math.ceil(minutes - (Date.now() - Date.parse(start)) / 60_000);
  return <span className={`chip ${left <= 0 ? "amber" : ""}`} title={`You set aside ${minutes} minutes`}><span>{left > 0 ? `${left} min left` : "Time is up"}</span></span>;
}

function Finish({ t, onClose }: { t: TopicView; onClose: () => void }) {
  const [text, setText] = useState("");
  const done = async () => { if (await act(t.id, { type: "finish", text })) onClose(); };
  return (
    <Dialog title="Finish this session" onClose={onClose}>
      <p className="dim">Before you go, write down what you now know, without looking back. Recalling it once is what makes it stay. The tutor reads it and the notebook keeps it. You can leave it empty.</p>
      <Editor field autoFocus rows={7} topicId={t.id} value={text} onChange={setText} onSend={() => void done()} label="What you now know" placeholder="What I worked out today" />
      <div className="ends"><button className="btn plain" onClick={onClose}>Keep going</button><button className="btn go" onClick={() => void done()}>{text.trim() ? "Finish" : "Finish without writing"}</button></div>
    </Dialog>
  );
}

function EditTopic({ t, onClose }: { t: TopicView; onClose: () => void }) {
  const [form, setForm] = useState({ title: t.title, goal: t.goal, background: t.background, manner: t.manner, target: t.target, hoursWeek: t.hoursWeek ? String(t.hoursWeek) : "", until: t.until ?? "" });
  const put = (more: Partial<typeof form>) => setForm((f) => ({ ...f, ...more }));
  const save = () => attempt(async () => { await patch(`/api/topics/${t.id}`, form); onClose(); });
  return (
    <Dialog title="Goal, depth and teaching" onClose={onClose}>
      <label className="field"><span>Topic</span><input className="input" value={form.title} onChange={(e) => put({ title: e.target.value })} /></label>
      <div className="field"><span>What you want to be able to do</span><Editor field rows={2} topicId={t.id} value={form.goal} onChange={(goal) => put({ goal })} onSend={() => void save()} label="What you want to be able to do" /></div>
      <div className="field"><span>What you bring</span><Editor field rows={2} topicId={t.id} value={form.background} onChange={(background) => put({ background })} onSend={() => void save()} label="What you bring" /></div>
      <div className="field"><span>How you want to be taught here</span><Editor field rows={2} topicId={t.id} value={form.manner} onChange={(manner) => put({ manner })} onSend={() => void save()} label="How you want to be taught here" placeholder="For example: examples from biology, and let me sketch before I calculate" /></div>
      <div className="row wrap"><span className="dim small">Depth</span><Select label="Depth" value={String(form.target)} options={[["5", "Teach it to others"], ["4", "Do it on my own"]]} onChange={(v) => put({ target: Number(v) })} /></div>
      {t.plan.state !== "none" && <div className="row wrap"><label className="row"><span className="dim small">Hours a week</span><input className="input" style={{ width: 70 }} inputMode="decimal" value={form.hoursWeek} onChange={(e) => put({ hoursWeek: e.target.value })} /></label><Until value={form.until} onChange={(until) => put({ until })} /></div>}
      <div className="ends">
        <Sure label="Delete topic" ask="Delete it with everything in it?" className="btn plain danger" onYes={() => void attempt(async () => { await del(`/api/topics/${t.id}`); closeTab(t.id); go("/today"); })} />
        <span style={{ flex: 1 }} /><button className="btn plain" onClick={onClose}>Cancel</button><button className="btn go" onClick={() => void save()}>Save</button>
      </div>
    </Dialog>
  );
}
