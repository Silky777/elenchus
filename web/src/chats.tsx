import { useEffect, useState } from "react";
import { patch, post } from "./api.ts";
import { lineOf } from "./app.tsx";
import { Icon } from "./icons.tsx";
import { attempt, chatPath, forget, go, loadTopic, useStore } from "./store.ts";
import type { ChatRow, TopicRow } from "./types.ts";
import { ago, Dialog, IconButton, Item, Meter, Popup } from "./ui.tsx";

/** The chats of one topic: its lessons, and what the learner opened beside them. The topics themselves are at the top of the window. */
export function ChatsPane({ t, chat, plan }: { t: TopicRow; chat: number; plan: boolean }) {
  const open = t.chats.filter((c) => c.state === "open"), closed = t.chats.filter((c) => c.state !== "open").toReversed();
  return (
    <>
      <div className="pane-head"><button className="cut" title={t.title} onClick={() => go(chatPath(t.id))}>{t.title}</button><span className="gap" /><NewChat t={t} /></div>
      <div className="topics">
        {open.map((c) => <ChatLine key={c.id} t={t} c={c} on={c.id === chat && !plan} />)}
        {t.plan.state !== "none" && t.plan.ok && <button className={`trow ${plan ? "on" : ""}`} onClick={() => go(`/topic/${t.id}/plan`)}><span className="dim"><Icon name="map" size={13} /></span><span className="t">Learning plan</span><span className="when">{t.atTarget}/{t.skills}</span></button>}
        {closed.length > 0 && <details style={{ padding: "10px 8px" }} open={closed.some((c) => c.id === chat) || undefined}><summary className="small">Closed · {closed.length}</summary>{closed.map((c) => <ChatLine key={c.id} t={t} c={c} on={c.id === chat} />)}</details>}
      </div>
    </>
  );
}

/** Other chats need something to talk about: a map or a plan the learner has agreed to. */
const ready = (t: TopicRow) => t.skills > 0 && (t.plan.state === "none" || t.plan.ok) && t.mode !== "assessment";
export const openChat = (topicId: number, o: { kind: "talk" | "teach" | "plan"; skill?: number }) => attempt(async () => { const { id } = await post(`/api/topics/${topicId}/chats`, o); if (o.kind === "plan") localStorage.setItem(`pane.${topicId}`, "map"); go(chatPath(topicId, id)); });

export function NewChat({ t }: { t: TopicRow }) {
  const [teach, setTeach] = useState(false);
  if (!ready(t)) return <span title={t.mode === "assessment" ? "Other chats open again after the assessment" : "Other chats open once the lessons have begun"} style={{ opacity: 0.4 }}><IconButton name="plus" label="New chat" onClick={() => {}} /></span>;
  return (
    <>
      <Popup className="down kinds" button={(open) => <IconButton name="plus" label="New chat in this topic (Alt+Enter)" onClick={open} />}>{(close) => <>
        <button className="item two" onClick={() => { close(); void openChat(t.id, { kind: "talk" }); }}><Icon name="chat" /><span><b>New chat</b><span className="small dim">Ask, try something out or follow a side road. It knows your plan and your library.</span></span></button>
        <button className="item two" onClick={() => { close(); setTeach(true); }}><Icon name="teach" /><span><b>Teach it</b><span className="small dim">You explain, and the tutor plays someone who doesn't know it yet and asks back.</span></span></button>
        {t.plan.state !== "none" && <button className="item two" onClick={() => { close(); void openChat(t.id, { kind: "plan" }); }}><Icon name="map" /><span><b>Question the plan</b><span className="small dim">Go over it as a whole: its order, its depth, what is missing. It stays as it is until you agree to a change.</span></span></button>}
      </>}</Popup>
      {teach && <TeachDialog topicId={t.id} onClose={() => setTeach(false)} />}
    </>
  );
}

export function TeachDialog({ topicId, onClose }: { topicId: number; onClose: () => void }) {
  const t = useStore((s) => Object.values(s.topics).find((x) => x.id === topicId)), [find, setFind] = useState("");
  useEffect(() => { if (!t) loadTopic(topicId); }, []);
  // What is nearly there gains most from being explained: high levels first, those that can already be taught last.
  const skills = (t?.skillList ?? []).filter((s) => s.level >= 1 && s.title.toLowerCase().includes(find.toLowerCase())).sort((a, b) => Number(a.level >= 5) - Number(b.level >= 5) || b.level - a.level);
  const start = (skill?: number) => { onClose(); void openChat(topicId, { kind: "teach", skill }); };
  return (
    <Dialog title="What do you want to teach?" onClose={onClose}>
      <p className="dim small">Explaining from memory shows what you have really understood, and it counts: the last level of a skill needs it.</p>
      {(t?.skillList.length ?? 0) > 9 && <input className="input" autoFocus value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a skill" aria-label="Find a skill" />}
      <div className="list" style={{ maxHeight: "44vh", overflow: "auto" }}>{skills.slice(0, 60).map((s) => <button key={s.id} className="item2" onClick={() => start(s.id)}><span className="grow"><span className="t">{s.title}</span><span className="small faint">{s.levelName}</span></span><Meter level={s.level} target={t!.target} /></button>)}
        {!skills.length && <p className="small faint">{find ? "Nothing matches." : "Nothing has been worked on yet. You can still begin with what you know."}</p>}</div>
      <div className="ends"><button className="btn plain" onClick={onClose}>Cancel</button><button className="btn" onClick={() => start()}>Let the tutor choose</button></div>
    </Dialog>
  );
}

function ChatLine({ t, c, on }: { t: TopicRow; c: ChatRow; on: boolean }) {
  const [name, setName] = useState<string | null>(null), lessons = c.id === 0, [text, tone] = lessons ? lineOf({ ...t, busy: c.busy, problem: c.problem, waiting: c.waiting }) : c.busy ? ["Working", "purple"] : c.problem ? ["Stopped by a problem", "red"] : c.waiting && c.state === "open" ? ["Waiting for your answer", ""] : [c.kind === "teach" ? "You teach" : "", ""];
  const rename = () => { if (name?.trim() && name !== c.title) void attempt(() => patch(`/api/topics/${t.id}/chats/${c.id}`, { title: name })); setName(null); };
  const put = (state: "open" | "closed") => attempt(async () => { await patch(`/api/topics/${t.id}/chats/${c.id}`, { state }); if (state === "closed") { forget(t.id, c.id); if (on) go(chatPath(t.id)); } });
  const title = lessons ? "Lessons" : c.title || (c.kind === "teach" ? "Teaching" : "New chat");
  if (name !== null) return <input className="input" autoFocus value={name} aria-label="Name of the chat" onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} onBlur={rename} onKeyDown={(e) => { if (e.key === "Enter") rename(); if (e.key === "Escape") setName(null); }} />;
  return (
    <div className={`trow chatrow ${on ? "on" : ""} ${text ? "" : "one"}`}>
      <button className="open" aria-current={on ? "page" : undefined} title={title} onClick={() => go(chatPath(t.id, c.id))} onDoubleClick={() => { if (!lessons) setName(c.title); }}><span className="sr">{title}</span></button>
      <ChatDot c={c} on={on} lessons={lessons} planning={t.plan.busy && !t.plan.ok} /><span className="t">{title}</span><span className="when">{ago(c.touchedAt)}</span>
      {text && <span className="s"><span className={tone}>{text}</span></span>}
      {!lessons && <Popup className="down" button={(open) => <IconButton name="dots" label={`More about ${title}`} onClick={open} />}>{(close) => <>
        <Item icon="edit" onClick={() => { close(); setName(c.title); }}>Rename</Item>
        {c.state === "open" ? <Item icon="close" onClick={() => { close(); void put("closed"); }}>Close</Item> : <Item icon="undo" onClick={() => { close(); void put("open"); }}>Open again</Item>}
      </>}</Popup>}
    </div>
  );
}
function ChatDot({ c, on, lessons, planning }: { c: ChatRow; on: boolean; lessons: boolean; planning: boolean }) {
  if (c.busy || (lessons && planning)) return <span className="dot work" />;
  if (c.problem) return <span className="dot bad" />;
  if (c.waiting && !on && c.state === "open") return <span className="dot need" title="A question is waiting" />;
  return <span className="faint"><Icon name={lessons ? "today" : c.kind === "teach" ? "teach" : c.kind === "plan" ? "map" : "chat"} size={13} /></span>;
}
