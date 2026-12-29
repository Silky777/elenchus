import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { get, patch, post } from "./api.ts";
import { CardDialog } from "./cards.tsx";
import { Editor } from "./editor/editor.tsx";
import { Icon, Logo } from "./icons.tsx";
import { Markdown, Place } from "./markdown.tsx";
import { BookCard, FollowCard } from "./books.tsx";
import { ChangeCard } from "./plan.tsx";
import { SpeakButton } from "./speech.tsx";
import { AUTO } from "../../shared/pick.ts";
import { addOlder, attempt, go, keyOf, toast, useLive, useStore } from "./store.ts";
import type { MessageView, TopicView } from "./types.ts";
import { accountLine, act, Dialog, KIND_WORDS, modeName, openSource, PickedBar, plural, showIn, useChoiceNames, usePicked, VERDICTS } from "./ui.tsx";

/** The conversation of a topic, and what can happen next in it. */
export function Conversation({ t, onQuote }: { t: TopicView; onQuote: (text: string) => void }) {
  const box = useRef<HTMLDivElement>(null), stick = useRef(true), top = useRef(0), height = useRef(0), live = useLive(t.id, t.chat), side = t.chat > 0, who = t.chatKind === "plan" ? "Planner" : "Tutor";
  const last = t.messages[t.messages.length - 1], place = useMemo(() => ({ topicId: t.id, depth: 0 }), [t.id]);
  const { picked, look, clear } = usePicked(box), [card, setCard] = useState<string | null>(null), [away, setAway] = useState(false);
  // New text keeps the end in view, unless the learner has scrolled up to read.
  useLayoutEffect(() => { const b = box.current; if (b && stick.current) b.scrollTop = b.scrollHeight; }, [last?.id, live.text, live.busy, live.steps.length, t.question?.id]);
  // So does a change of the size, for example when a source opens beside it or a diagram is drawn.
  useEffect(() => { const b = box.current!, watch = new ResizeObserver(() => { if (stick.current) b.scrollTop = b.scrollHeight; }); watch.observe(b); watch.observe(b.firstElementChild!); return () => watch.disconnect(); }, []);
  // Earlier messages come in above without moving what is on the screen.
  useLayoutEffect(() => { const b = box.current; if (b && height.current) { b.scrollTop += b.scrollHeight - height.current; height.current = 0; } }, [t.messages[0]?.id]);
  const older = () => attempt(async () => {
    const r = await get(`/api/topics/${t.id}/older?chat=${t.chat}&before=${t.messages[0].id}`);
    height.current = box.current?.scrollHeight ?? 0;
    addOlder(t.id, t.chat, r.messages, r.more);
  });
  const down = () => { stick.current = true; box.current!.scrollTo({ top: box.current!.scrollHeight, behavior: "smooth" }); };

  // A search leads to one message. It may lie years back.
  const route = useStore((s) => s.route), wanted = Number(/[?&]m=(\d+)/.exec(route)?.[1]) || 0;
  // In a review, scrolling up to the last answer would be reading it up. It is possible, and counts as that.
  const testing = t.session?.mode === "review" || t.session?.mode === "assessment", [shown, setShown] = useState(0);
  const covered = testing && shown !== t.session!.id && t.messages.some((m) => m.sessionId !== t.session!.id);
  useEffect(() => {
    if (!wanted || covered) return;
    const found = box.current?.querySelector(`[data-m="${wanted}"]`);
    if (found) { stick.current = false; found.scrollIntoView({ block: "center" }); found.classList.remove("flash"); requestAnimationFrame(() => found.classList.add("flash")); }
    else if (t.more && t.messages.length && t.messages[0].id > wanted) void older();
  }, [wanted, t.messages[0]?.id, covered]);
  const show = () => attempt(async () => { await post(`/api/topics/${t.id}/opened`); setShown(t.session!.id); });

  const waiting = t.readings.map((r) => r.id).join(","), free = !t.live.busy && t.session?.mode !== "assessment" && t.session?.mode !== "diagnostic";
  let session = 0;
  const keep = () => { const text = picked!.text; clear(); void attempt(async () => { const n = await post(`/api/topics/${t.id}/notes`, { text }); toast("Kept in the notebook.", false, { name: "Open", run: () => go(`/notebook/${n.id}`) }); }); };
  return (
    <Place.Provider value={place}>
      <div className="scroll" ref={box} onMouseUp={look} onKeyUp={(e) => { if (e.shiftKey) look(); }} onScroll={(e) => {
        // Only a move upwards leaves the end. Text that grows below, like a diagram that is drawn late, doesn't.
        const b = e.currentTarget, left = b.scrollHeight - b.scrollTop - b.clientHeight, up = b.scrollTop < top.current - 1;
        top.current = b.scrollTop;
        if (left < 90) stick.current = true; else if (up) stick.current = false;
        if (away !== left > 600) setAway(left > 600);
      }}>
        <div className="column">
          {covered && <div className="divider">{t.session!.mode === "assessment" ? `Earlier sessions are covered during the ${modeName(t.session!.mode, !!t.session!.stageId).toLowerCase()}` : <button className="btn sm plain" title="Answers from then on count as looked up" onClick={() => void show()}>Show earlier sessions</button>}</div>}
          {t.more && !covered && <button className="btn sm plain" style={{ justifySelf: "center" }} onClick={() => void older()}>Show earlier messages</button>}
          {t.messages.filter((m) => !covered || m.sessionId === t.session!.id).map((m) => {
            const first = m.sessionId !== session;
            session = m.sessionId;
            const past = side ? undefined : t.sessions.find((s) => s.id === m.sessionId), name = side ? "" : t.session?.id === m.sessionId ? modeName(t.session.mode, !!t.session.stageId) : past ? modeName(past.mode as string, !!past.stage_id) : "";
            const open = !!m.question && m.question.id === t.question?.id && m.question.state === "open";
            return [first && <div className="divider" key={`d${m.sessionId}`}>{name ? `${name}, ` : ""}{new Date(m.at).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</div>,
              <Message key={m.id} m={m} topicId={t.id} chat={t.chat} who={who} last={m === last && !t.live.busy} open={open} mode={open ? t.session?.mode : undefined} waiting={m.data.cards?.length ? waiting : ""} free={free} />];
          })}
          {live.busy && <Working t={t} />}
          {!live.busy && !t.held && (side ? <Beside t={t} /> : <Next t={t} />)}
        </div>
      </div>
      {away && <button className="toend" title="Go to the end" aria-label="Go to the end" onClick={down}><Icon name="down" /></button>}
      {picked && <PickedBar at={picked}>
        <button className="btn sm plain" onClick={() => { onQuote(picked.text); clear(); }}><Icon name="quote" size={13} />Quote</button>
        <button className="btn sm plain" onClick={keep}><Icon name="notebook" size={13} />Keep</button>
        <button className="btn sm plain" onClick={() => { setCard(picked.text); clear(); }}><Icon name="cards" size={13} />Card</button>
      </PickedBar>}
      {card !== null && <CardDialog topicId={t.id} back={card} onClose={() => setCard(null)} />}
    </Place.Provider>
  );
}

interface MessageProps { m: MessageView; topicId: number; chat: number; who: string; last: boolean; open: boolean; mode?: string; waiting: string; free: boolean }
const Message = memo(function Message({ m, topicId, chat, who, last, open, mode, waiting, free }: MessageProps) {
  if (m.role === "app") return last ? null : <div className="divider">Interrupted: {REASONS[m.data.reason] ?? "a problem"}</div>;
  if (m.role === "learner") return <Mine m={m} topicId={topicId} chat={chat} free={free} />;
  return (
    <div className="said" data-m={m.id}>
      <TutorName who={who} provider={m.data.provider} account={m.data.account} model={m.data.model} why={m.data.auto ? m.data.why : ""}><SpeakButton text={[m.text, m.question?.prompt].filter(Boolean).join("\n\n")} /></TutorName>
      <Steps steps={(m.data.steps ?? []).map((s: any) => ({ ...s, state: s.state === "failed" ? "failed" : "done" }))} />
      {m.text && <Markdown text={m.text} />}
      {(m.data.cards ?? []).map((c: any, i: number) => <Card key={i} c={c} topicId={topicId} chat={chat} waiting={waiting.split(",").map(Number)} free={free} />)}
      {m.question && <QuestionCard q={m.question} open={open} mode={mode} />}
    </div>
  );
});

const ACTS: Record<string, string> = { stuck: "I'm stuck", harder: "Harder, please", easier: "Easier, please", tell: "Just tell me" };
function Mine({ m, topicId, chat, free }: { m: MessageView; topicId: number; chat: number; free: boolean }) {
  const [contest, setContest] = useState(false);
  const acted = !["answer", "ask", "recall", "discuss", "contest"].includes(m.kind) && !(m.kind === "command" && m.text), code = m.question?.format === "code" && m.kind === "answer" && !m.text.includes("```");
  const graded = m.kind === "answer" && m.grades?.some((g) => g.verdict !== "stuck");
  const foot = <>
    {m.grades?.map((g, i) => { const [word, tone] = VERDICTS[g.verdict] ?? [g.verdict, ""]; return <span key={i} className={`chip ${tone}`} title={g.note || undefined}><b className={tone}>{word}</b><span>{g.skill}</span>{g.after !== g.before && <span className={g.after > g.before ? "mint" : "amber"}>level {g.before} → {g.after}</span>}</span>; })}
    {m.data.confidence && <span className="chip"><span>You were {m.data.confidence === "a guess" ? "guessing" : m.data.confidence}</span></span>}
    {m.data.contested ? <span className="chip"><span>Contested</span></span> : graded && free && <button className="link small faint" onClick={() => setContest(true)}>Contest</button>}
  </>;
  if (acted) return <div data-m={m.id} style={{ display: "grid", justifyItems: "end" }}><div className="mine act" title={m.data.command}>{m.kind === "command" ? m.data.name : m.text || ACTS[m.kind]}</div>{!!m.grades?.length && <div className="mine-foot">{foot}</div>}</div>;
  const label = { recall: "What I now know", contest: "Why the grade is wrong", command: m.data.name }[m.kind];
  return (
    <div data-m={m.id}>
      <div className="mine">
        {label && <div className="faint small" style={{ marginBottom: 4 }}>{label}</div>}
        {m.data.quote && <blockquote>{m.data.quote}<div className="faint">{m.data.source}</div></blockquote>}
        {code ? <div className="md"><pre><code>{m.text}</code></pre></div> : <Markdown text={m.text} />}
        {!!m.data.images?.length && <div className="shots">{m.data.images.map((f: string) => <a key={f} href={`/api/images/${f}`} target="_blank" rel="noreferrer"><img src={`/api/images/${f}`} alt="Picture from your answer" /></a>)}</div>}
        {!!m.data.files?.length && <div className="chips" style={{ marginTop: 8 }}>{m.data.files.map((x: { id: number; title: string }) => <button key={x.id} className="chip" title="Open it in the reader" onClick={() => openSource(topicId, x.id)}><Icon name="clip" size={12} /><span>{x.title}</span></button>)}</div>}
      </div>
      {(!!m.grades?.length || m.data.confidence) && <div className="mine-foot">{foot}</div>}
      {contest && <Contest m={m} topicId={topicId} chat={chat} onClose={() => setContest(false)} />}
    </div>
  );
}

function Contest({ m, topicId, chat, onClose }: { m: MessageView; topicId: number; chat: number; onClose: () => void }) {
  const [text, setText] = useState(""), waits = useStore((s) => s.topics[keyOf(topicId, chat)]?.question?.state === "open");
  const send = async () => { if (text.trim() && await act(topicId, { type: "contest", questionId: m.question!.id, text })) onClose(); };
  return (
    <Dialog title="Contest the grade" onClose={onClose}>
      <p className="dim">{m.grades.map((g) => `${VERDICTS[g.verdict]?.[0]}: ${g.note || g.skill}`).join(" ")}</p>
      <p className="dim small">The tutor looks at your answer again, by what it said then. If the grade was wrong, your level is worked out anew from that answer on.</p>
      <Editor field autoFocus rows={3} topicId={topicId} value={text} onChange={setText} onSend={() => void send()} label="Why the grade is wrong" placeholder="What did the grade miss?" />
      {waits && <p className="small faint">The question that is open now comes back afterwards.</p>}
      <div className="ends"><button className="btn plain" onClick={onClose}>Cancel</button><button className="btn go" disabled={!text.trim()} onClick={() => void send()}>Contest</button></div>
    </Dialog>
  );
}

type Provider = Parameters<typeof Logo>[0]["provider"];
/** `why`: what decided when the app chose the model itself. */
function TutorName({ who, provider, account, model, why, children }: { who: string; provider: Provider; account: string; model: string; why?: string; children?: ReactNode }) {
  const [told, tell] = useState(false), known = useStore((s) => s.app?.accounts)?.flatMap((a) => a.models)
    // Tools report the exact version or effort behind the name that was chosen.
    .filter((m) => model === m.id || model?.startsWith(`${m.id}-`)).sort((a, b) => b.id.length - a.id.length)[0]?.name;
  return (
    <div className="said-head"><Logo provider={provider} size={15} /><b>{who}</b><span className="cut">{account}{model ? ` · ${known ?? model}` : ""}</span>
      {why && <button className="whyb" title={`Chosen for you. ${why}`} aria-label="Why this model" aria-expanded={told} onClick={() => tell(!told)}><Icon name="spark" size={12} /></button>}{why && told && <span className="cut">{why}</span>}{children}</div>
  );
}

const STEP_WORDS: Record<string, string> = {
  grade_answer: "Graded your answer", regrade: "Corrected a grade", record_telling: "Explains", misconception: "Noted a misconception", set_skill_map: "Worked on the map", finish_diagnostic: "Placed your skills", set_focus: "Changed the focus",
  search_library: "Searched your library", read_source: "Read a source", find_sources: "Looked for sources", add_source: "Added a source", remember_about_learner: "Remembered something about you", suggest_feature: "Suggested a change to the app", read_notes: "Read your notes",
  write_unit: "Changed the unit", unit_note: "Wrote down how this unit went", note_for_planner: "Left a note for the planner", skill_history: "Looked at earlier answers", search_conversations: "Looked back at earlier sessions", look_at_plan: "Looked at the plan", annotate: "Wrote in the margin", propose_change: "Proposed a change",
};
function Steps({ steps }: { steps: { id: string; name: string; detail: string; state: string }[] }) {
  const all = steps.filter((s) => STEP_WORDS[s.name] && !(s.state === "failed")), said = (s: (typeof steps)[number]) => STEP_WORDS[s.name] + (["search_library", "find_sources"].includes(s.name) ? s.detail : "");
  // The same thing several times in a row stands there once.
  const shown = all.filter((s, i) => !all[i + 1] || said(all[i + 1]) !== said(s));
  if (!shown.length) return null;
  return <div className="steps">{shown.map((s) => <span key={s.id} className={`chip ${s.state}`}><i /><span>{STEP_WORDS[s.name]}</span>{["search_library", "find_sources"].includes(s.name) && s.detail && <span className="mono">{s.detail}</span>}</span>)}</div>;
}

function Working({ t }: { t: TopicView }) {
  // What the automatic choice took is known once the answer is there.
  const { account, model } = useChoiceNames(t.choice), live = useLive(t.id, t.chat);
  return (
    <div className="said" aria-live="polite">
      {account && <div className="said-head"><Logo provider={account.provider} size={15} /><b>{t.chatKind === "plan" ? "Planner" : "Tutor"}</b><span>{account.name} · {model}</span></div>}
      <Steps steps={live.steps} />
      {live.text && <Markdown text={live.text} />}
      <div className="thinking"><span className="dot work" />{live.status || "Working"}</div>
    </div>
  );
}

function QuestionCard({ q, open, mode }: { q: NonNullable<TopicView["question"]>; open: boolean; mode?: string }) {
  return (
    <div className={`question ${open ? "" : "past"}`}>
      <div className="meta">
        <span className="kind">{KIND_WORDS[q.kind] ?? "Question"}</span><span>{q.skills.join(", ")}</span>{q.step && <span title={q.step.title}>Step {q.step.n} of {q.step.of}</span>}
        {open && mode !== "diagnostic" && (q.openedBook ? <span className="amber" title="This answer counts, but it doesn't show that you know it from memory.">Sources opened</span> : q.aided ? <span className="amber" title="A hint, a miss, an explanation or a source came shortly before. This answer counts as helped.">After help</span> : null)}
      </div>
      <Markdown text={q.prompt} />
    </div>
  );
}

function Card({ c, topicId, chat, waiting, free }: { c: any; topicId: number; chat: number; waiting: number[]; free: boolean }) {
  const box = (icon: Parameters<typeof Icon>[0]["name"], title: ReactNode, body?: ReactNode, button?: ReactNode, tone = "") => (
    <div className="card"><span className={tone} style={{ marginTop: 2 }}><Icon name={icon} /></span><div className="body2"><div>{title}</div>{body && <div className="small dim">{body}</div>}</div>{button}</div>
  );
  const look = <button className="btn sm" onClick={() => showIn(topicId, "map")}>Look at the map</button>;
  const whole = <button className="btn sm" onClick={() => go(`/topic/${topicId}/plan`)}>Look at the plan</button>;
  switch (c.type) {
    case "map": return box("map", c.first ? "Your map is drawn" : "The map has changed", `${plural(c.units, "unit")}, ${plural(c.skills, "skill")}. Change it if it doesn't fit what you want.`, look);
    case "unit": return box("map", <>The unit “{c.title}” has changed</>, `It has ${plural(c.skills, "skill")} now.`, whole);
    case "change": return <ChangeCard topicId={topicId} chat={chat} c={c} />;
    case "plannote": return box("flag", "Noted for the planner", c.text, whole);
    case "placed": return box("flag", "Your skills are placed", "From here on, levels move only with what you show.", look);
    case "told": return box("bulb", <>Explained: {c.what}</>, "The next answers on this count as helped. It comes back later without help.", undefined, "amber");
    case "resolved": return box("check", <>Corrected: {c.belief}</>, c.how, undefined, "mint");
    case "regraded": return box("undo", <>Grade corrected: {c.skill}</>, `${VERDICTS[c.before]?.[0]} became ${VERDICTS[c.after]?.[0].toLowerCase()}. ${c.note}`, undefined, "mint");
    case "cards": return <Offered cards={c.cards} topicId={topicId} />;
    case "source": return box("reader", c.title, c.why, <button className="btn sm" onClick={() => openSource(topicId, c.id)}>Open</button>);
    case "margin": return box("mark", <>A note in the margin of “{c.title}”</>, <Markdown text={c.note} />, <button className="btn sm" onClick={() => openSource(topicId, c.sourceId, c.anchor)}>Open</button>);
    case "follow": return <FollowCard topicId={topicId} chat={chat} id={c.id} title={c.title} />;
    case "book": return <BookCard topicId={topicId} chat={chat} id={c.id} asked={c} />;
    case "reading": {
      const open = waiting.includes(c.id);
      return box("reader", <>Read {c.heading ? <>“{c.heading}” in </> : ""}{c.title}</>, <>Read it for this: {c.purpose}</>, <span className="row">
        <button className={`btn sm ${open ? "go" : ""}`} onClick={() => openSource(topicId, c.sourceId, c.anchor)}>Open</button>
        {open && free && <button className="btn sm" onClick={() => void act(topicId, { type: "read", readingId: c.id })}>I've read it</button>}
      </span>);
    }
    case "assessment": return box(c.passed ? "check" : "flag", c.stage ? (c.passed ? `Stage passed: ${c.stage}` : `Checkpoint not passed yet: ${c.stage}`) : c.passed ? "Assessment passed" : "Not passed yet", <>
      <div className="chips" style={{ margin: "6px 0" }}>{c.results.map((r: any, i: number) => <span key={i} className={`chip ${VERDICTS[r.verdict]?.[1] ?? ""}`}><span>{r.title}</span></span>)}</div><Markdown text={c.summary} /></>, c.stage ? whole : undefined, c.passed ? "mint" : "amber");
  }
  return null;
}

/** Cards the tutor offers. Nothing is kept until the learner says so. */
function Offered({ cards, topicId }: { cards: { front: string; back: string }[]; topicId: number }) {
  const [kept, setKept] = useState<number[]>([]), [edit, setEdit] = useState<number | null>(null);
  const keep = (i: number) => attempt(async () => { await post(`/api/topics/${topicId}/cards`, cards[i]); setKept((k) => [...k, i]); });
  return (
    <div className="card" style={{ display: "grid" }}>
      <div className="row"><span className="dim"><Icon name="cards" /></span><span>Worth knowing by heart</span><span className="gap" />{kept.length < cards.length && cards.length > 1 && <button className="btn sm" onClick={() => cards.forEach((_, i) => { if (!kept.includes(i)) void keep(i); })}>Keep all</button>}</div>
      <div className="offers">{cards.map((c, i) => <div key={i}><Markdown text={c.front} /><Markdown text={c.back} />{kept.includes(i) ? <span className="small mint">Kept</span> : <span className="row"><button className="btn sm plain" onClick={() => setEdit(i)}>Edit</button><button className="btn sm" onClick={() => void keep(i)}>Keep</button></span>}</div>)}</div>
      {edit !== null && <CardDialog topicId={topicId} front={cards[edit].front} back={cards[edit].back} onClose={(done) => { if (done) setKept((k) => [...k, edit]); setEdit(null); }} />}
    </div>
  );
}

// ── What can happen next ──────────────────────────────────────────────────

const REASONS: Record<string, string> = { limit: "the plan's limit was reached", signin: "the account isn't signed in", stopped: "you stopped it", missing: "the tool isn't installed" };

function Next({ t }: { t: TopicView }) {
  const last = t.messages[t.messages.length - 1], [time, setTime] = useState(0);
  if (last?.kind === "problem" || t.session?.pending) return <Trouble t={t} m={last?.kind === "problem" ? last : undefined} />;
  if (t.question?.state === "open") return null;
  if (t.session && t.readings.length && last?.data.cards?.some((c: any) => c.type === "reading")) return null;
  if (t.session && !t.messages.some((m) => m.sessionId === t.session!.id))
    return <Start title={t.session.mode === "diagnostic" ? "First, find out where you stand" : `Start the ${modeName(t.session.mode, !!t.session.stageId).toLowerCase()}`} text={t.session.mode === "diagnostic" ? t.plan.ok ? "A few questions find the place in your plan where you should begin." : "The tutor asks a few questions of rising difficulty and then draws a map of what there is to learn." : ""}><button className="btn go" onClick={() => void act(t.id, { type: "go" })}>Start</button></Start>;
  if (t.session) return <button className="btn" style={{ justifySelf: "center" }} onClick={() => void act(t.id, { type: "go" })}>Go on</button>;
  const passed = t.state === "mastered", stage = t.stages.length > 1 ? t.stages.find((s) => !s.passed && s.checkpoint.ready) : undefined, minutes = time || undefined;
  return (
    <Start title={t.due ? `${plural(t.due, "review")} due` : passed ? "You passed the final assessment" : "Ready when you are"}
      text={t.due ? "Reviews come first. They take a few minutes and keep what you have learned." : t.nextDue ? "Nothing to review right now. Go on where you left off, or come back when the next review is due." : "The tutor knows where you left off."}
      below={<div className="row small dim" style={{ justifyContent: "center" }}><span>Time today</span><div className="sure" role="radiogroup" aria-label="Time for this session">{[[0, "Open"], [15, "15 min"], [30, "30 min"], [60, "1 h"]].map(([n, name]) => <button key={n} role="radio" aria-checked={time === n} className={time === n ? "on" : ""} onClick={() => setTime(n as number)}>{name}</button>)}</div></div>}>
      {t.due > 0 && <button className="btn go" onClick={() => void act(t.id, { type: "start", mode: "review", minutes })}>Review</button>}
      <button className={`btn ${t.due ? "" : "go"}`} onClick={() => void act(t.id, { type: "start", mode: "learn", minutes })}>Continue learning</button>
      {t.cards.due > 0 && <button className="btn" onClick={() => go(`/cards?topic=${t.id}`)}>{plural(t.cards.due, "card")} due</button>}
      {stage && <button className="btn" onClick={() => void act(t.id, { type: "start", mode: "assessment", stage: stage.id })}>Take the checkpoint of “{stage.title}”</button>}
      {t.readiness.ready && !passed && <button className="btn" onClick={() => void act(t.id, { type: "start", mode: "assessment" })}>Take the final assessment</button>}
    </Start>
  );
}
const ABOUT_THE_PLAN = ["Why this order?", "What is missing for my goal?", "Where does it stay on the surface?", "What could I leave out?", "How does it compare with a good course?", "Are the hours honest?"];
/** Below a chat beside the lessons. There the learner leads, so little has to be offered. */
function Beside({ t }: { t: TopicView }) {
  const last = t.messages[t.messages.length - 1], teach = t.chatKind === "teach", focus = t.skillList.find((s) => s.id === t.focus);
  if (last?.kind === "problem" || t.session?.pending) return <Trouble t={t} m={last?.kind === "problem" ? last : undefined} />;
  if (last) return null;
  if (t.chatKind === "plan") return (
    <Start title="Question the plan" text="Ask about it as a whole. Nothing changes by talking. If something should be different, you get it as a proposal, and only what you agree to is changed."
      below={<div className="chips" style={{ justifyContent: "center" }}>{ABOUT_THE_PLAN.map((q) => <button key={q} className="chip big" onClick={() => void act(t.id, { type: "answer", text: q })}>{q}</button>)}</div>}>
      <button className="btn go" onClick={() => void act(t.id, { type: "go" })}>Show me the plan from above</button>
    </Start>
  );
  return teach ? <Start title={focus ? `Teach “${focus.title}”` : "You teach"} text="The tutor plays someone who doesn't know it yet, and asks back."><button className="btn go" onClick={() => void act(t.id, { type: "go" })}>Start</button></Start>
    : <Start title="A chat beside the lessons" text="Ask what you like, try an idea out or follow a side road. The tutor knows your plan, your notes and your library, and what you show here counts as well."><button className="btn" onClick={() => void act(t.id, { type: "go" })}>Let the tutor begin</button></Start>;
}
const Start = ({ title, text, children, below }: { title: string; text: string; children: ReactNode; below?: ReactNode }) => (
  <div className="empty" style={{ padding: "18px 0" }}><h2>{title}</h2>{text && <p>{text}</p>}<div className="row wrap" style={{ justifyContent: "center" }}>{children}</div>{below}</div>
);

function Trouble({ t, m }: { t: TopicView; m?: MessageView }) {
  const accounts = useStore((s) => s.app?.accounts) ?? [];
  // The automatic choice goes on with someone else by itself.
  const auto = t.choice.accountId === AUTO, others = auto ? [] : accounts.filter((a) => a.id !== t.choice.accountId && a.signedIn && accountLine(a).tone !== "red");
  const retry = (accountId?: string) => attempt(async () => {
    if (accountId) await patch(`/api/topics/${t.id}`, { choice: { accountId, model: "", effort: "" } });
    await post(`/api/topics/${t.id}/act`, { type: "go", chat: t.chat });
  });
  const reason = m?.data.reason as string | undefined;
  const title = !m ? "The last turn was interrupted" : reason === "stopped" ? "Stopped" : reason === "limit" ? `${m.data.account} has reached its plan's limit` : reason === "signin" ? `${m.data.account} isn't signed in` : reason === "missing" ? `${m.data.name} isn't installed` : "The tutor couldn't answer";
  return (
    <div className={`problem ${reason === "limit" || reason === "stopped" || !m ? "limit" : ""}`}>
      <div><b>{title}</b>{m && reason !== "stopped" && <div className="dim small" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{m.text}</div>}<div className="dim small">What you wrote is saved. {auto ? "The next try goes to whichever account can take it." : "Another account can take over at the same point."}</div></div>
      <div className="row wrap">
        {reason === "signin" && <button className="btn sm go" onClick={() => void attempt(async () => { await post(`/api/accounts/${m!.data.accountId}/signin`); toast("Sign in in the browser window that opens."); })}>Sign in</button>}
        <button className={`btn sm ${reason === "limit" || reason === "signin" ? "" : "go"}`} onClick={() => void retry()}>{m && reason !== "stopped" ? "Try again" : "Continue"}</button>
        {others.map((a) => <button key={a.id} className="btn sm" onClick={() => void retry(a.id)}><Logo provider={a.provider} size={13} />Continue with {a.name}</button>)}
      </div>
    </div>
  );
}
