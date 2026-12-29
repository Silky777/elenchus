import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { App, Choice } from "../app.ts";
import { dataPath, ROOT } from "../config.ts";
import { now, type Row } from "../db.ts";
import { PROVIDER_NAME, type AgentProcess, type TurnResult } from "../providers/index.ts";
import { AUTO, type Picked } from "../roster.ts";
import { prefsOf } from "../prefs.ts";
import { Refused } from "../tools.ts";
import { CALM, leaning, plannerNeed, tutorNeed, type Demand, type Moment, type Need } from "../../shared/pick.ts";
import { syncCards } from "../cards.ts";
import { additionBy } from "../additions/additions.ts";
import { brief, turnText } from "./brief.ts";
import { askingOf, saveMap, saveUnit, scopeFor, setFacts, type NewSkill, type NewUnit } from "./plan.ts";
import { chatsOf, dropOpen, LESSONS, missesOf, openQuestion, openSession, planOpen, readiness, setFocus, skillsOf, stageReadiness, stagesOf, topicIn, unitsOf } from "./state.ts";
import { reviewBrief, reviewTurn } from "./review.ts";
import { namedSkills, REVIEW_TOOLS, TUTOR_TOOLS, TutorTools, type Turn } from "./tools.ts";

export interface Step { id: string; name: string; detail: string; state: "running" | "done" | "failed" }
interface Live {
  agent: AgentProcess | null;
  /** Account, model and effort the running conversation was started with. */
  key: string;
  sessionId: number;
  /** Turns in this conversation with the command line tool. */
  turns: number;
  /** What the command line tool said it runs, when the account's default was chosen. It says so only at the start. */
  model: string;
  /** Who teaches in this conversation, and for how many turns in a row less would have done. */
  picked: Picked | null;
  calm: number;
  /** Turns in a row that asked for more care than this conversation takes. */
  closer: number;
  /** Skills it has been given the numbers of. */
  seen: Set<number>;
  busy: boolean;
  text: string;
  status: string;
  steps: Step[];
  turn: Turn | null;
  /** Shows the reply of the current turn. */
  finish: () => void;
  /** Takes back what the current turn has written. */
  unsay: () => void;
  /** Gives the learner their answer back, as long as it isn't graded. */
  takeBack: () => { text: string; images: string[]; confidence: string };
  /** The command line tool may still be winding down after the question is out. */
  settled: Promise<unknown>;
  idle: NodeJS.Timeout | null;
}

const IDLE = 15 * 60_000;
/** A conversation that has grown this long starts again from a new brief. That keeps answers quick and the tutor attentive. */
const FRESH_AFTER = 40;
/** After a break this long, coming back starts a new session. */
const BREAK = 6 * 3600_000;

/** Lessons are the first chat of a topic. A talk goes where the learner wants. When they teach, the tutor plays someone who doesn't know it yet. In the one about the plan they question it as a whole. */
export const CHAT_KINDS = ["talk", "teach", "plan"] as const;
export type ChatKind = (typeof CHAT_KINDS)[number];
/** So many chats of a topic can be open at once. */
const MOST_CHATS = 24;

export type Act =
  | { type: "answer"; text: string; images?: string[]; /** Sources that came with it. */ files?: number[]; confidence?: string }
  | { type: "stuck" | "harder" | "easier" | "tell" | "go" | "skip_diagnostic" | "map" }
  | { type: "start"; mode: "learn" | "review" | "assessment"; stage?: number; minutes?: number }
  | { type: "command"; id?: number; text?: string }
  | { type: "contest"; questionId: number; text: string }
  | { type: "unit"; unitId: number; test?: boolean }
  | { type: "finish"; text?: string }
  | { type: "read"; readingId: number }
  | { type: "quiz"; sourceId: number; anchor?: string }
  | { type: "discuss"; sourceId: number; quote: string; text?: string };

export class Tutor {
  app: App;
  tools: TutorTools;
  /** One conversation for each chat of a topic. */
  #live = new Map<string, Live>();
  constructor(app: App) { this.app = app; this.tools = new TutorTools(app); }
  #at(topicId: number, chat: number) { return this.#live.get(`${topicId}/${chat}`); }

  live(topicId: number, chat = LESSONS) {
    const l = this.#at(topicId, chat);
    return l?.busy ? { busy: true, text: l.text, status: l.status, steps: l.steps } : { busy: false, text: "", status: "", steps: [] as Step[] };
  }
  busyCount() { return [...this.#live.values()].filter((l) => l.busy).length; }
  busyIn(topicId: number) { return [...this.#live].some(([key, l]) => l.busy && key.startsWith(`${topicId}/`)); }

  choice(topic: Row): Choice {
    return topic.account_id ? { accountId: topic.account_id, model: topic.model ?? "", effort: topic.effort ?? "" } : this.app.choice("tutor");
  }

  create(o: { title: string; goal?: string; background?: string; target?: number; plan?: boolean; hoursWeek?: number | null; until?: string | null; asking?: unknown }): number {
    const { db } = this.app;
    const id = db.insert("topics", { title: o.title.trim(), goal: o.goal?.trim() ?? "", background: o.background?.trim() ?? "", target: o.target === 4 ? 4 : 5, plan_state: o.plan ? "drafting" : "none", hours_week: o.hoursWeek || null, until: o.until ?? null, plan: JSON.stringify({ asking: askingOf(o.asking) }), created_at: now(), touched_at: now() });
    db.insert("sessions", { topic_id: id, mode: "diagnostic", started_at: now() });
    return id;
  }

  /** Another chat in the same topic. It shares the plan, the levels and the library with the lessons. */
  open(topicId: number, o: { kind?: ChatKind; title?: string; skill?: number }): number {
    const { db } = this.app, topic = db.get("SELECT * FROM topics WHERE id=?", topicId);
    if (!topic) throw new Refused("This topic doesn't exist.");
    if (o.kind === "plan") {
      if (topic.plan_state === "none" || !stagesOf(db, topicId).length) throw new Refused("There is no plan to go over yet.");
      const going = chatsOf(db, topicId).find((c) => c.kind === "plan" && c.state === "open");
      if (going) return going.id;
    } else if (planOpen(topic) || !skillsOf(db, topicId).length) throw new Refused("Begin with the lessons. Other chats open once there is something to talk about.");
    if (chatsOf(db, topicId).filter((c) => c.state === "open").length >= MOST_CHATS) throw new Refused("That is a lot of open chats. Close one first.");
    const skill = o.skill ? skillsOf(db, topicId).find((s) => s.id === o.skill) : undefined;
    if (o.skill && !skill) throw new Refused("This skill isn't in the plan any more.");
    const title = (o.title ?? "").trim() || (o.kind === "teach" && skill ? `Teaching: ${skill.title}` : o.kind === "plan" ? "Questions about the plan" : "");
    const id = db.insert("chats", { topic_id: topicId, kind: o.kind ?? "talk", title: title.slice(0, 120), focus_skill: skill?.id ?? topic.focus_skill, created_at: now(), touched_at: now() });
    this.#begin(topicId, "learn", undefined, id);
    this.app.topicChanged(topicId);
    this.app.emit({ type: "topics" });
    return id;
  }
  /** What was said stays and can be opened again. A chat in which nothing was said goes. */
  close(topicId: number, chat: number) {
    const { db } = this.app;
    if (this.#at(topicId, chat)?.busy) throw new Refused("The tutor is still answering. Stop it first.");
    this.drop(topicId, chat);
    if (db.get("SELECT 1 FROM messages m JOIN sessions s ON s.id=m.session_id WHERE s.topic_id=? AND s.chat_id=? LIMIT 1", topicId, chat)) { dropOpen(db, topicId, chat); db.update("chats", chat, { state: "closed" }); }
    else db.tx(() => { db.run("DELETE FROM sessions WHERE topic_id=? AND chat_id=?", topicId, chat); db.run("DELETE FROM chats WHERE id=?", chat); });
    this.app.topicChanged(topicId);
    this.app.emit({ type: "topics" });
  }

  /** The learner did something. Checks it, writes it down and lets the tutor answer. */
  act(topicId: number, a: Act, chat = LESSONS) {
    const { db } = this.app;
    const topic = topicIn(db, topicId, chat);
    if (!topic) throw new Refused("This topic doesn't exist.");
    if (this.#at(topicId, chat)?.busy) throw new Refused("The tutor is still answering.");

    const room = chat ? db.get("SELECT * FROM chats WHERE id=? AND topic_id=?", chat, topicId) : undefined, review = room?.kind === "plan";
    if (planOpen(topic) && !review) throw new Refused("The learning plan comes first. Look it over, and start when it fits.");
    if (chat && !room) throw new Refused("This chat doesn't exist any more.");
    if (chat && openSession(db, topicId)?.mode === "assessment") throw new Refused("Finish the assessment first. Nothing else is open until then.");
    if (chat && ["start", "skip_diagnostic", "finish"].includes(a.type)) throw new Refused("That belongs to the lessons.");
    if (review && !["answer", "go"].includes(a.type)) throw new Refused("This chat is only about the plan. Do that in the lessons or in another chat.");

    const session = this.#session(topic, a, chat);
    if (a.type === "finish" && !db.get("SELECT 1 FROM messages WHERE session_id=? AND kind='answer'", session.id)) {
      // Nothing happened, so there is nothing to hand over.
      this.#leave(topicId, session, chat);
      this.app.topicChanged(topicId);
      return;
    }
    const open = openQuestion(db, topicId, chat);
    const q = open?.state === "open" ? open : undefined;
    const testing = session.mode === "assessment";
    const pending: Row = { type: a.type };
    const say = (kind: string, text: string, data: Row = {}) =>
      db.insert("messages", { topic_id: topicId, session_id: session.id, role: "learner", kind, text, data: JSON.stringify(data), created_at: now() });

    db.tx(() => {
      switch (a.type) {
        case "answer": {
          const text = a.text.trim(), images = a.images ?? [], files = (a.files ?? []).filter((f) => db.get("SELECT 1 FROM sources WHERE id=? AND topic_id=?", f, topicId)).slice(0, 12);
          if (!text && !images.length && !files.length) throw new Refused("Write something first.");
          // What is said about the plan is no answer that counts anywhere.
          pending.messageId = say(review ? "ask" : "answer", text, { images, ...(files.length ? { files: files.map((id) => ({ id, title: db.get("SELECT title FROM sources WHERE id=?", id)!.title })) } : {}), confidence: a.confidence, questionId: q?.id });
          if (q) {
            db.update("questions", q.id, { state: "answered", answer_id: pending.messageId, confidence: a.confidence ?? null });
            pending.questionId = q.id;
          }
          break;
        }
        case "stuck": case "harder": case "easier": case "tell": {
          if (!q) throw new Refused("There is no open question.");
          if (testing && a.type !== "stuck") throw new Refused("Not during the assessment.");
          if (session.mode === "diagnostic" && a.type === "tell") throw new Refused("The diagnostic only finds out where you stand. Say that you don't know, and it goes on.");
          pending.questionId = q.id;
          const words = { stuck: testing || q.purpose === "review" ? "I don't remember." : "I'm stuck.", harder: "Harder, please.", easier: "Easier, please.", tell: "Just tell me." }[a.type];
          const messageId = say(a.type, words, { questionId: q.id });
          const missed = a.type === "stuck" || a.type === "tell";
          if (missed) for (const skill of JSON.parse(q.skills) as number[]) {
            // Not remembering at all in a review is a failed review.
            this.tools.record(topic, session, q, messageId, skill, q.purpose === "review" || testing ? "incorrect" : "stuck", "", words, new Date());
            if (a.type === "tell") this.tools.told(topicId, session.id, skill, "learner_asked", q.prompt.slice(0, 200));
          }
          db.update("questions", q.id, { state: missed ? "graded" : "dropped", answer_id: messageId });
          db.event(a.type, topicId, q.prompt);
          break;
        }
        case "skip_diagnostic":
          if (session.mode !== "diagnostic") throw new Refused("There is no diagnostic running.");
          if (q) db.update("questions", q.id, { state: "dropped" });
          db.update("sessions", session.id, { result: "skipped" });
          say("skip", "I'm new to this. Let's start at the beginning.");
          break;
        case "read": {
          const r = db.get("SELECT id FROM readings WHERE id=? AND topic_id=?", a.readingId, topicId);
          if (!r) throw new Refused("This reading doesn't exist.");
          db.update("readings", r.id, { state: "done" });
          db.update("topics", topicId, { read_at: now() });
          pending.readingId = r.id;
          say("read", "I've read it.");
          break;
        }
        case "quiz": case "discuss": {
          if (testing) throw new Refused("Not during the assessment.");
          const s = db.get("SELECT * FROM sources WHERE id=? AND topic_id=?", a.sourceId, topicId);
          if (!s) throw new Refused("This source doesn't exist.");
          if (q) { db.update("questions", q.id, { state: "dropped" }); pending.questionId = q.id; }
          pending.sourceId = s.id;
          db.update("topics", topicId, { read_at: now() });
          if (a.type === "quiz") {
            pending.anchor = a.anchor ?? "";
            const heading = a.anchor ? (JSON.parse(s.outline) as Row[]).find((o) => o.anchor === a.anchor)?.heading : "";
            say("quiz", `Question me on “${s.title}”${heading ? `, ${heading}` : ""}.`);
          } else {
            pending.quote = a.quote.slice(0, 3000);
            pending.messageId = say("discuss", a.text?.trim() ?? "", { quote: pending.quote, source: s.title });
          }
          break;
        }
        case "unit": {
          if (testing || session.mode === "diagnostic") throw new Refused(`Finish the ${session.mode} first.`);
          const u = unitsOf(db, topicId).find((x) => x.id === a.unitId), first = skillsOf(db, topicId).filter((s) => s.unit_id === a.unitId).sort((x, y) => Number(x.level >= topic.target) - Number(y.level >= topic.target))[0];
          if (!u || !first) throw new Refused("This unit has no skills yet.");
          if (q) { db.update("questions", q.id, { state: "dropped" }); pending.questionId = q.id; }
          setFocus(db, topicId, chat, first.id);
          Object.assign(pending, { unitId: u.id, test: !!a.test });
          say("unit", a.test ? `Test me on “${u.title}”. I think I know it.` : `Let's work on “${u.title}”.`);
          break;
        }
        case "command": {
          if (testing) throw new Refused("Not during the assessment.");
          const own = a.id ? additionBy(db, a.id) : undefined, more = a.text?.trim() ?? "";
          if (own && own.kind !== "command") throw new Refused("This isn't a command.");
          if (!own && !more) throw new Refused("Write something first.");
          if (q) { db.update("questions", q.id, { state: "dropped" }); pending.questionId = q.id; }
          Object.assign(pending, { name: own?.name ?? "", command: own?.body ?? "", messageId: say("command", more, { name: own?.name ?? "", command: own?.body ?? "" }) });
          break;
        }
        case "contest": {
          if (testing || session.mode === "diagnostic") throw new Refused(`Finish the ${session.mode} first.`);
          const c = db.get("SELECT * FROM questions WHERE id=? AND topic_id=?", a.questionId, topicId), answer = c && db.get("SELECT * FROM messages WHERE id=?", c.answer_id);
          if (!c || !answer || answer.kind !== "answer" || !db.get("SELECT 1 FROM checks WHERE question_id=?", c.id)) throw new Refused("This answer wasn't graded.");
          const data = JSON.parse(answer.data);
          if (data.contested) throw new Refused("You have contested this grade before. It was looked at then.");
          if (!a.text?.trim()) throw new Refused("Say what the grade gets wrong.");
          if (q) { db.update("questions", q.id, { state: "dropped" }); pending.questionId = q.id; }
          db.update("messages", answer.id, { data: JSON.stringify({ ...data, contested: true }) });
          Object.assign(pending, { contested: c.id, messageId: say("contest", a.text.trim()) });
          break;
        }
        case "finish":
          if (q) db.update("questions", q.id, { state: "dropped" });
          if (a.text?.trim()) {
            pending.messageId = say("recall", a.text.trim());
            syncCards(db, db.insert("notes", { topic_id: topicId, kind: "recall", text: a.text.trim(), created_at: now(), updated_at: now() }));
          }
          break;
        case "go":
          // After a failure this takes up what was interrupted.
          if (session.pending) Object.assign(pending, JSON.parse(session.pending));
          break;
      }
      db.update("sessions", session.id, { pending: JSON.stringify(pending) });
      db.update("topics", topicId, { touched_at: now(), ...(chat ? {} : { draft: "" }) });
      // A chat is called after what it began with, until the learner gives it a name.
      if (room) db.update("chats", chat, { state: "open", touched_at: now(), draft: "", ...(room.title ? {} : { title: nameOf(db.get("SELECT text, data FROM messages WHERE session_id=? AND role='learner' ORDER BY id LIMIT 1", session.id)) }) });
    });
    void this.#run(topicId, chat, session.id, pending);
  }

  /** The session an act belongs to. Starts one when there is none, or when the last one was long ago. */
  #session(topic: Row, a: Act, chat: number): Row {
    const { db } = this.app;
    const session = openSession(db, topic.id, chat);
    if (chat) return session ?? this.#begin(topic.id, "learn", undefined, chat);
    if (a.type === "start") {
      if (session?.mode === "diagnostic" || session?.mode === "assessment") throw new Refused(`Finish the ${session.mode} first.`);
      if (a.mode === "assessment") {
        const stage = a.stage ? stagesOf(db, topic.id).find((s) => s.id === a.stage) : undefined;
        if (a.stage && !stage) throw new Refused("This stage doesn't exist.");
        const r = stage ? stageReadiness(db, topic, stage.id) : readiness(db, topic);
        if (!r.ready) throw new Refused(`The ${stage ? "checkpoint" : "assessment"} isn't open yet: ${r.left.join(", ")}.`);
      }
      if (a.mode === "assessment" && chatsOf(db, topic.id).some((c) => this.#at(topic.id, c.id)?.busy)) throw new Refused("The tutor is still answering in another chat.");
      if (session) this.#leave(topic.id, session, chat);
      const begun = this.#begin(topic.id, a.mode, a.minutes);
      if (begun.mode === "assessment") db.update("sessions", begun.id, { stage_id: a.stage ?? null, scope: JSON.stringify(scopeFor(db, topic.id, a.stage ?? null)) });
      return db.get("SELECT * FROM sessions WHERE id=?", begun.id)!;
    }
    if (!session) return this.#begin(topic.id, "learn");
    const last = db.get("SELECT max(created_at) at FROM messages WHERE session_id=?", session.id)?.at;
    const back = a.type === "go" && !session.pending && session.mode !== "diagnostic" && session.mode !== "assessment" && last && Date.now() - Date.parse(last) > BREAK;
    if (!back) return session;
    this.#leave(topic.id, session, chat);
    return this.#begin(topic.id, "learn");
  }
  #begin(topicId: number, mode: string, minutes?: number, chat = LESSONS): Row {
    const { db } = this.app;
    // A diagnostic that was closed before it placed anything comes first again.
    if (!chat && !db.get("SELECT 1 FROM sessions WHERE topic_id=? AND mode<>'diagnostic' AND chat_id IS NULL", topicId)) mode = "diagnostic";
    dropOpen(db, topicId, chat);
    db.event("session", topicId, mode);
    return db.get("SELECT * FROM sessions WHERE id=?", db.insert("sessions", { topic_id: topicId, mode, chat_id: chat || null, started_at: now(), minutes: Number(minutes) > 0 ? Math.min(600, Math.round(Number(minutes))) : null }))!;
  }
  #leave(topicId: number, session: Row, chat: number) {
    const last = this.app.db.get("SELECT max(created_at) at FROM messages WHERE session_id=?", session.id)?.at;
    this.app.db.update("sessions", session.id, { state: "closed", ended_at: last ?? now(), pending: null });
    // A question nobody will answer any more would keep the sources covered.
    dropOpen(this.app.db, topicId, chat);
    this.drop(topicId, chat);
  }

  stop(topicId: number, chat = LESSONS) { this.#at(topicId, chat)?.agent?.interrupt(); }
  /** The learner sent it too early. Works until the tutor has graded it. */
  takeBack(topicId: number, chat = LESSONS) {
    const live = this.#at(topicId, chat);
    if (!live?.busy) throw new Refused("The tutor has answered already.");
    return live.takeBack();
  }
  /** The learner's own change to the map. A question that still fits it stays open. */
  remap(topicId: number, units: Parameters<typeof saveMap>[2]) { this.changed(topicId, () => saveMap(this.app.db, topicId, units)); }
  /** The learner's own change to one unit of the plan. */
  rewrite(topicId: number, unitId: number, u: NewUnit & { skills: NewSkill[] }) { this.changed(topicId, () => saveUnit(this.app.db, topicId, unitId, u, "learner")); }
  changed(topicId: number, change: () => void) {
    const { db } = this.app;
    change();
    this.app.topicChanged(topicId);
    this.app.emit({ type: "topics" });
    for (const c of chatsOf(db, topicId)) { const l = this.#at(topicId, c.id); if (l) l.key = ""; }
    const q = openQuestion(db, topicId), skills = skillsOf(db, topicId), live = this.#at(topicId, LESSONS);
    const fits = q?.state === "open" && (JSON.parse(q.skills) as number[]).every((id) => skills.some((s) => s.id === id));
    // Without a question to lose, the tutor hears about it with the next turn.
    if (q?.state === "open" && !fits && !live?.busy && openSession(db, topicId)) this.act(topicId, { type: "map" });
    else if (live) live.key = ""; // the next turn starts from a new brief, with the new map
  }
  /** The learner agrees to the plan, and the diagnostic begins. */
  agree(topicId: number) {
    const { db } = this.app, topic = db.get("SELECT * FROM topics WHERE id=?", topicId)!;
    if (topic.plan_ok) return;
    if (topic.plan_state === "asking") throw new Refused("The planner is waiting for your answers.");
    if (!skillsOf(db, topicId).length) throw new Refused("The first unit isn't written yet.");
    const old = !!db.get("SELECT 1 FROM checks WHERE topic_id=?", topicId);
    db.update("topics", topicId, { plan_ok: 1, focus_skill: topic.focus_skill ?? null });
    setFacts(db, topicId, { problem: undefined });
    if (old) this.app.topicChanged(topicId); // it was being learned before it had a plan
    else this.act(topicId, { type: "go" });
  }
  /** Ends the conversations with the command line tools, of one chat or of all. The topic itself loses nothing. */
  drop(topicId: number, chat?: number) {
    for (const [key, l] of [...this.#live]) {
      if (chat === undefined ? !key.startsWith(`${topicId}/`) : key !== `${topicId}/${chat}`) continue;
      if (l.busy) continue;
      if (l.idle) clearTimeout(l.idle);
      l.agent?.close();
      this.#live.delete(key);
    }
  }

  /** Is this the chat in which the plan is talked over? */
  #reviews(chat: number | null) { return !!chat && this.app.db.get("SELECT kind FROM chats WHERE id=?", chat)?.kind === "plan"; }
  /** What this turn demands of a model. */
  async #need(topic: Row, session: Row, act: Row): Promise<Need> {
    const { db } = this.app, q = act.questionId ? db.get("SELECT * FROM questions WHERE id=?", act.questionId) : undefined, skill = (q ? JSON.parse(q.skills)[0] : null) ?? topic.focus_skill;
    if (this.#reviews(session.chat_id)) return plannerNeed("review", { units: unitsOf(db, topic.id).length, demand: 2 });
    const said = act.messageId ? db.get("SELECT text, data FROM messages WHERE id=?", act.messageId) : undefined;
    const need = tutorNeed({
      mode: session.mode as Moment["mode"], act: act.type, demand: (db.get("SELECT u.demand FROM units u JOIN skills s ON s.unit_id=u.id WHERE s.id=?", skill)?.demand ?? 2) as Demand, mapped: skillsOf(db, topic.id).length > 0,
      misses: skill ? missesOf(db, skill) : 0, length: said?.text.length ?? 0, images: said ? (JSON.parse(said.data).images?.length ?? 0) : 0,
    });
    // A short look at the answer itself, where nothing else has asked for more yet.
    if (q && act.type === "answer" && need.care < 2 && said!.text.length > 160 && this.app.jev.on && (await this.app.jev.demanding(q.prompt, said!.text))) return { ...need, power: Math.max(3, need.power) as 3, care: 2, why: "This answer takes care to judge" };
    return need;
  }

  async #run(topicId: number, chat: number, sessionId: number, act: Row) {
    const { db, roster } = this.app;
    let live = this.#at(topicId, chat)!;
    if (!live) this.#live.set(`${topicId}/${chat}`, (live = { agent: null, key: "", sessionId, turns: 0, model: "", picked: null, calm: 0, closer: 0, seen: new Set(), busy: false, text: "", status: "", steps: [], turn: null, finish: () => {}, unsay: () => {}, takeBack: () => { throw new Refused("Wait a moment."); }, settled: Promise.resolve(), idle: null }));
    if (live.idle) clearTimeout(live.idle);
    Object.assign(live, { busy: true, text: "", status: "Starting", steps: [] });
    this.app.topicChanged(topicId);
    this.app.emit({ type: "topics" });

    const topic = topicIn(db, topicId, chat)!, review = this.#reviews(chat);
    const wanted = this.choice(topic), images: string[] = act.messageId ? (JSON.parse(db.get("SELECT data FROM messages WHERE id=?", act.messageId)?.data ?? "{}").images ?? []) : [];
    let picked = roster.pick(wanted, { power: 3, care: 2, why: "" }), model = "", released = false, shownAt = 0, refused = 0;
    const turn: Turn = { topicId, sessionId, chat, questionId: null, done: false, cards: [], seen: live.seen, said: () => live.text, unsay: () => live.unsay(), told: act.type === "tell", warned: false };
    const session = () => db.get("SELECT * FROM sessions WHERE id=?", sessionId)!;
    const send = (e: Row) => this.app.emit({ type: "live", topicId, chat, ...e });
    const over = () => {
      released = true;
      shownAt = Date.now();
      live.busy = false;
      this.app.topicChanged(topicId);
      this.app.emit({ type: "topics" });
    };

    /** A running conversation goes on with the same model, unless this turn needs more or the last ones all needed less. */
    const settle = (need: Need, failed: string[]): Picked => {
      const was = live.picked, n = leaning(need, prefsOf(db).lean);
      const going = wanted.accountId === AUTO && was?.auto && !failed.length && act.type !== "contest" && live.agent?.alive && live.sessionId === sessionId && live.turns < FRESH_AFTER;
      if (going) {
        live.calm = n.power < was.power ? live.calm + 1 : 0;
        live.closer = n.care > was.care ? live.closer + 1 : 0;
        const same = roster.candidates({ images: images.length > 0 }).find((c) => c.accountId === was.choice.accountId && c.model === was.choice.model);
        if (same && same.strain < 1 && n.power <= was.power && (n.care <= was.care || (!n.counts && live.closer < 2)) && live.calm < CALM) return { ...was, why: n.power === was.power ? need.why : was.why };
      }
      live.calm = live.closer = 0;
      const last = was?.auto ? { accountId: was.account.id, provider: was.account.provider, model: was.choice.model } : null;
      return roster.pick(wanted, need, { last, not: act.type === "contest" ? roster.judge(act.contested) : null, failed, images: images.length > 0 });
    };

    /** Shows the reply. The learner can go on while the command line tool finishes. */
    const release = () => {
      if (released) return;
      // Some models write the question out and then ask it as well. It is shown once, as the question.
      const asked = turn.questionId ? String(db.get("SELECT prompt FROM questions WHERE id=?", turn.questionId)!.prompt).trim() : "";
      if (asked && live.text.trim().endsWith(asked)) live.text = live.text.trim().slice(0, -asked.length);
      if (live.text.trim() || turn.questionId || turn.cards.length)
        db.insert("messages", {
          topic_id: topicId, session_id: sessionId, role: "tutor", kind: "say", text: live.text.trim(), created_at: now(),
          data: JSON.stringify({ questionId: turn.questionId, cards: turn.cards, steps: live.steps, provider: picked.account.provider, account: picked.account.name, model, effort: picked.choice.effort, auto: picked.auto, why: picked.why }),
        });
      db.update("sessions", sessionId, { pending: null });
      over();
    };

    const say = async (text: string, images: string[] = []): Promise<TurnResult> => {
      const { choice } = picked, key = JSON.stringify([choice.accountId, choice.model, choice.effort]);
      let opening = "";
      if (!live.agent?.alive || live.key !== key || live.sessionId !== sessionId || live.turns >= FRESH_AFTER) {
        live.agent?.close();
        opening = (review ? reviewBrief(db, topicIn(db, topicId, chat)!, session()) : brief(db, topic, session())) + "\n\n";
        live.seen.clear();
        live.agent = await this.app.agent({
          choice, access: review ? "research" : "tutor", system: readFileSync(join(ROOT, "prompts", review ? "review.md" : "tutor.md"), "utf8"),
          grant: {
            tools: review ? REVIEW_TOOLS : TUTOR_TOOLS,
            call: async (tool, args) => {
              const t = live.turn;
              if (!t) throw new Refused("No turn is running.");
              const r = await this.tools.call(t, tool, args).catch((e) => {
                refused++;
                if (e instanceof Refused) for (const n of namedSkills(e.message)) live.seen.add(n);
                // A grade that doesn't hold was the ground for what it has written so far.
                if (tool.name === "grade_answer" && e instanceof Refused && live.text.trim()) {
                  live.unsay();
                  throw new Refused(`${e.message} What you wrote in this turn so far was taken back and the learner doesn't see it, so write it again if it still holds.`);
                }
                throw e;
              });
              for (const n of namedSkills(r.text)) live.seen.add(n);
              if (t.done) live.finish();
              return r;
            },
          },
        });
        // Taken back while the tool was starting.
        if (released) { live.agent.close(); live.agent = null; return { ok: false, kind: "stopped", message: "", text: "" }; }
        live.key = key;
        live.sessionId = sessionId;
        live.turns = 0;
        live.model = "";
      }
      model ||= live.model;
      live.turns++;
      for (const n of namedSkills(opening + text)) live.seen.add(n);
      return live.agent.turn({ text: opening + text, images: images.map((f) => dataPath("files", f)) }, (e) => {
        if (released) return;
        if (e.type === "text") { const from = live.text.length; live.text += e.delta; live.status = "Writing"; send({ delta: e.delta, from }); }
        else if (e.type === "status") { if (live.status !== e.text) { live.status = e.text; send({ status: e.text }); } }
        else if (e.type === "model") model = live.model = e.model;
        else if (e.name) {
          const step = live.steps.find((s) => s.id === e.id);
          if (step) { step.state = e.state; if (e.detail) step.detail = e.detail; }
          else live.steps.push({ id: e.id, name: e.name, detail: e.detail, state: e.state });
          live.status = "Working";
          send({ steps: live.steps, status: live.status });
        }
      });
    };

    live.takeBack = () => {
      const m = act.type === "answer" ? db.get("SELECT * FROM messages WHERE id=?", act.messageId) : undefined, q = act.questionId ? db.get("SELECT * FROM questions WHERE id=?", act.questionId) : undefined;
      if (released || !m || !q || q.state !== "answered") throw new Refused("The tutor has judged this answer already.");
      db.tx(() => {
        db.update("questions", q.id, { state: "open", answer_id: null, confidence: null });
        db.run("DELETE FROM messages WHERE id=?", m.id);
        db.update("sessions", sessionId, { pending: null });
        if (chat) db.update("chats", chat, { draft: m.text }); else db.update("topics", topicId, { draft: m.text });
      });
      // The conversation with the tool has the answer in it, so it ends here and the next one begins from a new brief.
      live.turn = null;
      live.agent?.interrupt();
      live.agent?.close();
      live.agent = null;
      over();
      const data = JSON.parse(m.data);
      return { text: m.text as string, images: (data.images ?? []) as string[], confidence: (data.confidence ?? "") as string };
    };

    let r: TurnResult;
    const failed: string[] = [];
    for (;;) {
      let run = 0, from = Date.now();
      refused = 0;
      try {
        await live.settled;
        if (released) return;
        live.turn = turn;
        live.finish = release;
        live.unsay = () => { if (!released && live.text) { live.text = ""; send({ text: "" }); } };
        picked = settle(await this.#need(topic, session(), act), failed);
        if (released) return;
        if (picked.choice.model !== live.picked?.choice.model || !live.agent?.alive) model = picked.choice.model;
        live.picked = picked;
        run = roster.begin(review ? "planner" : "tutor", topicId, picked);
        from = Date.now();
        const work = say((review ? reviewTurn : turnText)(db, topicIn(db, topicId, chat)!, session(), act), images);
        live.settled = work.catch(() => {});
        r = await work;
        // In the lessons a turn without a question leaves the learner with nothing to do. In a chat of their own they lead.
        if (r.ok && !turn.done && !released && act.type !== "finish" && !chat) {
          const again = say("<app>\nYour turn ended without a question. Call ask_question now with exactly one question. Write no other text.\n</app>");
          live.settled = again.catch(() => {});
          r = await again;
        }
      } catch (e) { r = { ok: false, kind: "error", message: e instanceof Error ? e.message : String(e), text: "" }; }
      if (run) roster.end(run, { ok: r.ok, reason: r.ok ? "" : r.kind, seconds: ((shownAt || Date.now()) - from) / 1000, refused, questionId: act.type === "answer" ? act.questionId ?? null : null, model });
      if (r.ok || released || r.kind === "stopped") break;
      roster.failed(picked, r.kind, r.message);
      failed.push(`${picked.choice.accountId} ${picked.choice.model}`);
      if (!picked.auto || failed.length > 2 || !roster.spare({ failed, images: images.length > 0 })) break;
      // Someone else takes over. What is written down stays, what was only said is said again.
      db.event("failure", topicId, `${picked.account.provider} ${r.kind}: ${r.message}`);
      live.agent?.close();
      live.agent = null;
      live.unsay();
      Object.assign(live, { steps: [], status: "Another model takes over" });
      send({ steps: [], status: live.status });
    }
    const account = picked.account;

    if (act.type === "finish" && r.ok && session().state === "open")
      db.update("sessions", sessionId, { state: "closed", ended_at: now(), handoff: live.text.trim() });
    if (r.ok) release();
    else if (!released) {
      // What it did stays recorded. What it was asked stays pending, so "try again" can repeat it with any account.
      if (r.kind !== "stopped") db.event("failure", topicId, `${account.provider} ${r.kind}: ${r.message}`);
      db.insert("messages", {
        topic_id: topicId, session_id: sessionId, role: "app", kind: "problem", text: r.message.slice(0, 1500), created_at: now(),
        data: JSON.stringify({ reason: r.kind, account: account.name, accountId: account.id, provider: account.provider, name: PROVIDER_NAME[account.provider] }),
      });
      live.agent?.close();
      live.agent = null;
      over();
    }
    if (live.busy) return; // The learner was quicker, and the next turn already runs.
    if (live.idle) clearTimeout(live.idle);
    if (session().state !== "open") this.drop(topicId, chat);
    else live.idle = setTimeout(() => this.drop(topicId, chat), IDLE).unref();
  }
}

/** The first words that were said, as the name of a chat. */
function nameOf(m: Row | undefined): string {
  const text = String(m?.text || JSON.parse(m?.data ?? "{}").quote || "").replace(/\s+/g, " ").replace(/[#*`>$[\]]/g, "").trim();
  return text.length > 60 ? `${text.slice(0, 60).replace(/\s+\S*$/, "")}…` : text;
}
