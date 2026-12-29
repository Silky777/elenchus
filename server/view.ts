import { createHash } from "node:crypto";
import type { App } from "./app.ts";
import type { Db, Row } from "./db.ts";
import { cardCounts } from "./cards.ts";
import { notesOf } from "./notes.ts";
import { factsOf, sizeOf, unitNow, type Covered, type PlannedReading } from "./tutor/plan.ts";
import type { Planner } from "./tutor/planner.ts";
import type { Tutor } from "./tutor/tutor.ts";
import { noteTitle } from "../shared/markup.ts";
import { isDue, LEVELS } from "../shared/rules.ts";
import { covered } from "./params.ts";
import { changesOf } from "./tutor/review.ts";
import { chatsOf, LESSONS, openQuestion, openSession, readiness, skillsOf, skillView, skillViews, stageReadiness, stagesOf, stepsOf, topicIn, unitsOf } from "./tutor/state.ts";
import { paceOf } from "../shared/plan.ts";
import { wantsOf } from "./sources/books.ts";

const inChat = "session_id IN (SELECT id FROM sessions WHERE topic_id=? AND chat_id IS ?)";
/** What goes on in one chat, for the list at the side. */
function chatRow(db: Db, tutor: Tutor, topicId: number, c: { id: number; title: string; kind: string; state: string; touchedAt: string }) {
  const { busy } = tutor.live(topicId, c.id), last = busy ? undefined : db.get(`SELECT kind, data FROM messages WHERE topic_id=? AND ${inChat} ORDER BY id DESC LIMIT 1`, topicId, topicId, c.id || null);
  return { ...c, busy, waiting: !busy && openQuestion(db, topicId, c.id)?.state === "open", problem: last?.kind === "problem" && JSON.parse(last.data).reason !== "stopped" };
}
export type ChatRow = ReturnType<typeof chatRow>;

/** What the screens show. Reads only; everything that changes goes through the tutor or the library. */

const PAGE = 60;

export function messageView(db: Db, m: Row) {
  const data = JSON.parse(m.data);
  const q = data.questionId ? db.get("SELECT * FROM questions WHERE id=?", data.questionId) : undefined;
  const base = { id: m.id as number, sessionId: m.session_id as number, role: m.role as "learner" | "tutor" | "app", kind: m.kind as string, text: m.text as string, at: m.created_at as string, data };
  if (!q) return { ...base, question: null, grades: [] };
  const secret = q.purpose === "diagnostic" || (q.purpose === "assessment" && db.get("SELECT state FROM sessions WHERE id=?", q.session_id)?.state === "open");
  const grades = secret ? [] : db.all("SELECT c.verdict, c.level_before, c.level_after, c.note, s.title FROM checks c JOIN skills s ON s.id=c.skill_id WHERE c.question_id=? ORDER BY c.id", q.id)
    .map((c) => ({ verdict: c.verdict as string, before: c.level_before as number, after: c.level_after as number, note: c.note as string, skill: c.title as string }));
  return { ...base, question: questionView(db, q), grades };
}
function questionView(db: Db, q: Row) {
  return {
    id: q.id as number, prompt: q.prompt as string, kind: q.kind as string, purpose: q.purpose as string, format: q.format as string, state: q.state as string,
    aided: !!q.aided, openedBook: !!q.opened_book, step: q.step_id ? stepView(db, q.step_id) : null, skills: (JSON.parse(q.skills) as number[]).map((id) => db.get("SELECT title FROM skills WHERE id=?", id)?.title as string).filter(Boolean),
  };
}

/** "Step 2 of 5" for the question it belongs to. */
function stepView(db: Db, id: number) {
  const s = db.get("SELECT * FROM steps WHERE id=?", id);
  if (!s) return null;
  const all = stepsOf(db, s.skill_id);
  return { title: s.title as string, n: all.findIndex((x) => x.id === id) + 1, of: all.length };
}

export function topicRow(app: App, tutor: Tutor, planner: Planner, t: Row, at = new Date()) {
  const { db } = app;
  const skills = skillsOf(db, t.id), session = openSession(db, t.id);
  const chats = [chatRow(db, tutor, t.id, { id: LESSONS, title: "Lessons", kind: "lessons", state: "open", touchedAt: t.touched_at }), ...chatsOf(db, t.id).map((c) => chatRow(db, tutor, t.id, { id: c.id, title: c.title, kind: c.kind, state: c.state, touchedAt: c.touched_at }))];
  const stages = stagesOf(db, t.id), unit = skills.length > 0 && t.plan_state !== "none" ? unitNow(db, t) : undefined, stage = stages.findIndex((s) => s.id === unit?.stage_id);
  return {
    plan: { state: t.plan_state as string, ok: !!t.plan_ok, busy: planner.busy(t.id) },
    place: unit ? [stages.length > 1 && stage >= 0 ? `Stage ${stage + 1} of ${stages.length}` : "", unit.title as string].filter(Boolean).join(" · ") : "",
    id: t.id as number, title: t.title as string, state: t.state as string, touchedAt: t.touched_at as string, mode: (session?.mode ?? null) as string | null, checkpoint: !!session?.stage_id,
    chats, busy: chats.some((c) => c.busy), problem: chats.some((c) => c.problem && c.state === "open"), waiting: chats.some((c) => c.waiting && c.state === "open"),
    due: skills.filter((s) => isDue({ dueAt: s.due_at }, at)).length,
    nextDue: skills.map((s) => s.due_at as string | null).filter((d): d is string => !!d && new Date(d) > at).sort()[0] ?? null,
    skills: skills.length, atTarget: skills.filter((s) => s.level >= t.target).length,
    progress: skills.length ? skills.reduce((n, s) => n + Math.min(s.level, t.target), 0) / (skills.length * t.target) : 0,
  };
}

export function topicView(app: App, tutor: Tutor, planner: Planner, id: number, chat = LESSONS) {
  const { db } = app;
  const t = topicIn(db, id, chat);
  if (!t) return null;
  const room = chat ? chatsOf(db, id).find((c) => c.id === chat) : undefined, live = tutor.live(id, chat), row = topicRow(app, tutor, planner, t);
  const cards = cardCounts(db).byTopic[id] ?? { due: 0, fresh: 0 };
  const at = new Date(), session = openSession(db, id, chat), choice = tutor.choice(t), whole = { units: unitsOf(db, id), skills: skillsOf(db, id) };
  const messages = db.all(`SELECT * FROM messages WHERE topic_id=? AND ${inChat} ORDER BY id DESC LIMIT ?`, id, id, chat || null, PAGE).reverse();
  const open = openQuestion(db, id, chat), facts = factsOf(t), planned = t.plan_state !== "none";
  return {
    ...row, chat, chatKind: (room?.kind ?? "lessons") as "lessons" | "talk" | "teach" | "plan", chatTitle: (room?.title ?? "") as string,
    // While the lessons are in an assessment, nothing else is open.
    held: !!chat && row.mode === "assessment",
    // Material stays covered while any chat of the topic waits for an answer from memory.
    covered: covered(db, id) === "question",
    stages: stagesOf(db, id).map((s) => ({ id: s.id as number, title: s.title as string, outcome: s.outcome as string, passedAt: s.passed_at as string | null, passed: s.state === "passed", checkpoint: stageReadiness(db, t, s.id, whole) })),
    planner: { ...planner.view(id), choice: planner.choice(t), summary: facts.summary ?? "", hours: facts.hours ?? 0, basis: facts.basis ?? "", questions: t.plan_state === "asking" ? facts.questions ?? [] : [], asking: facts.asking ?? "needed", round: facts.rounds ?? 0, notes: facts.notes ?? [], wish: facts.wish ?? "", books: facts.books ?? [], leftOut: facts.leftOut ?? [] },
    size: planned ? sizeOf(db, t, at) : null, until: t.until as string | null, pace: planned && t.until ? paceOf(sizeOf(db, t, at).hoursLeft, t.until, at) : null, unitNow: planned ? ((unitNow(db, t)?.id ?? null) as number | null) : null, hoursWeek: t.hours_week as number | null,
    goal: t.goal as string, background: t.background as string, target: t.target as number, focus: t.focus_skill as number | null, draft: (room ? room.draft : t.draft) as string, choice, ownChoice: !!t.account_id,
    units: whole.units.map((u) => ({ id: u.id as number, title: u.title as string, later: u.state === "later", stageId: u.stage_id as number | null, aim: u.aim as string, journal: u.journal as string, reading: JSON.parse(u.reading) as PlannedReading[], covers: JSON.parse(u.covers) as Covered[] })),
    skillList: skillViews(db, id, t.target, at),
    readiness: readiness(db, t),
    session: session ? { id: session.id as number, mode: session.mode as string, stageId: session.stage_id as number | null, startedAt: session.started_at as string, pending: !!session.pending, minutes: session.minutes as number | null, answers: db.get("SELECT count(*) n FROM messages WHERE session_id=? AND kind='answer'", session.id)!.n as number } : null,
    messages: messages.map((m) => messageView(db, m)), more: messages.length === PAGE,
    question: open ? questionView(db, open) : null,
    live, wants: wantsOf(db, id), changes: changesOf(db, id),
    misconceptions: db.all("SELECT m.id, m.belief, m.state, m.resolution, s.title skill FROM misconceptions m LEFT JOIN skills s ON s.id=m.skill_id WHERE m.topic_id=? ORDER BY m.state, m.id DESC", id),
    sources: sourcesOf(db, id), readings: db.all("SELECT * FROM readings WHERE topic_id=? AND state='assigned' ORDER BY id DESC", id),
    notes: notesOf(db, id), cards, manner: t.manner as string,
    // The learner can take an answer back until it is graded.
    canTakeBack: live.busy && open?.state === "answered",
    sessions: db.all("SELECT id, mode, stage_id, started_at, ended_at, handoff, result, (SELECT count(*) FROM messages m WHERE m.session_id=sessions.id AND m.kind='answer') answers FROM sessions WHERE topic_id=? AND state='closed' AND chat_id IS NULL ORDER BY id DESC LIMIT 30", id).filter((s) => s.answers),
  };
}
export type TopicView = NonNullable<ReturnType<typeof topicView>>;

/** The plan is by far the largest part and changes the least. A page that has it already isn't sent it again. */
export function slim<T extends { stages: unknown; units: unknown; skillList: unknown }>(v: T, known: string | null) {
  const { stages, units, skillList, ...rest } = v, mark = createHash("sha1").update(JSON.stringify([stages, units, skillList])).digest("base64url").slice(0, 16);
  return mark === known ? { ...rest, mark } : { ...v, mark };
}
export type TopicRow = ReturnType<typeof topicRow>;
export type MessageView = ReturnType<typeof messageView>;

export const sourcesOf = (db: Db, topicId: number) =>
  db.all("SELECT id, topic_id, kind, title, url, byline, why, state, words, added_by, opened_at, created_at FROM sources WHERE topic_id=? ORDER BY id DESC", topicId);

export function olderMessages(db: Db, topicId: number, chat: number, before: number) {
  const rows = db.all(`SELECT * FROM messages WHERE topic_id=? AND ${inChat} AND id<? ORDER BY id DESC LIMIT ?`, topicId, topicId, chat || null, before, PAGE).reverse();
  return { messages: rows.map((m) => messageView(db, m)), more: rows.length === PAGE };
}

/** Why a skill stands where it does: every answer that was graded for it. */
export function skillEvidence(db: Db, id: number) {
  const s = db.get("SELECT s.*, t.target FROM skills s JOIN topics t ON t.id=s.topic_id WHERE s.id=?", id);
  if (!s) return null;
  return {
    ...skillView(db, s, s.target, new Date()),
    evidence: db.all("SELECT c.*, q.prompt FROM checks c JOIN questions q ON q.id=c.question_id WHERE c.skill_id=? ORDER BY c.id DESC LIMIT 60", id).map((c) => ({
      id: c.id as number, at: c.created_at as string, verdict: c.verdict as string, kind: c.kind as string, purpose: c.purpose as string, aided: !!c.aided, openBook: !!c.open_book,
      confidence: c.confidence as string | null, quote: c.quote as string, note: c.note as string, before: c.level_before as number, after: c.level_after as number, prompt: c.prompt as string,
    })),
  };
}

/** A topic as one Markdown file, for keeping or for taking elsewhere. */
export function exportTopic(db: Db, id: number): string | null {
  const t = db.get("SELECT * FROM topics WHERE id=?", id);
  if (!t) return null;
  const at = new Date(), out = [`# ${t.title}`, t.goal && `Goal: ${t.goal}`, `Exported ${at.toISOString().slice(0, 10)}`, "## Skills"];
  const stages = stagesOf(db, id), skills = skillsOf(db, id);
  let stage = 0;
  for (const u of unitsOf(db, id)) {
    if (u.stage_id && u.stage_id !== stage) { stage = u.stage_id; const at = stages.findIndex((s) => s.id === stage); if (at >= 0) out.push(`### Stage ${at + 1}: ${stages[at].title}`, stages[at].outcome); }
    out.push(`${stage ? "####" : "###"} ${u.title}`, u.aim);
    out.push(skills.filter((s) => s.unit_id === u.id).map((s) => `- **${s.title}**: level ${s.level} (${LEVELS[s.level]})${s.held ? ", held" : ""}${s.due_at ? `, next review ${s.due_at.slice(0, 10)}` : ""}${stepsOf(db, s.id).map((x) => `\n  - [${x.shown_at ? "x" : " "}] ${x.title}`).join("")}`).join("\n") || "Not started.");
  }
  const notes = db.all("SELECT n.*, s.title source FROM notes n LEFT JOIN sources s ON s.id=n.source_id WHERE n.topic_id=? ORDER BY n.id", id);
  if (notes.length) out.push("## Notebook", ...notes.map((n) => [`### ${noteTitle({ title: n.title, text: n.text, quote: n.quote })}`, n.quote && `> ${n.quote.replace(/\n/g, "\n> ")}\n>\n> ${n.source ?? ""}`, n.text].filter(Boolean).join("\n\n")));
  const sources = db.all("SELECT title, url, byline FROM sources WHERE topic_id=? AND state='ready' ORDER BY id", id);
  if (sources.length) out.push("## Library", sources.map((s) => `- ${s.url ? `[${s.title}](${s.url})` : s.title}${s.byline ? `, ${s.byline}` : ""}`).join("\n"));
  out.push("## Conversation");
  let session = 0;
  for (const m of db.all("SELECT * FROM messages WHERE topic_id=? AND role<>'app' ORDER BY id", id)) {
    if (m.session_id !== session) { session = m.session_id; out.push(`### Session of ${m.created_at.slice(0, 10)}`); }
    const v = messageView(db, m);
    out.push(`**${m.role === "tutor" ? "Tutor" : "Me"}:** ${[m.text, m.role === "tutor" && v.question?.prompt].filter(Boolean).join("\n\n")}`);
  }
  return out.filter(Boolean).join("\n\n") + "\n";
}
