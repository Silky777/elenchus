import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { App, Choice } from "../app.ts";
import { dataPath, ROOT } from "../config.ts";
import { now, type Row } from "../db.ts";
import { PROVIDER_NAME, type AgentProcess, type TurnResult } from "../providers/index.ts";
import { Refused } from "../tools.ts";
import { syncCards } from "../cards.ts";
import { additionBy } from "../additions/additions.ts";
import { brief, turnText } from "./brief.ts";
import { saveMap, saveUnit, scopeFor, setFacts, type NewSkill, type NewUnit } from "./plan.ts";
import { openQuestion, openSession, planOpen, readiness, skillsOf, stageReadiness, stagesOf, unitsOf } from "./state.ts";
import { namedSkills, TUTOR_TOOLS, TutorTools, type Turn } from "./tools.ts";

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

export type Act =
  | { type: "answer"; text: string; images?: string[]; confidence?: string }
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
  #live = new Map<number, Live>();
  constructor(app: App) { this.app = app; this.tools = new TutorTools(app); }

  live(topicId: number) {
    const l = this.#live.get(topicId);
    return l?.busy ? { busy: true, text: l.text, status: l.status, steps: l.steps } : { busy: false, text: "", status: "", steps: [] as Step[] };
  }
  busyCount() { return [...this.#live.values()].filter((l) => l.busy).length; }

  choice(topic: Row): Choice {
    return topic.account_id ? { accountId: topic.account_id, model: topic.model ?? "", effort: topic.effort ?? "" } : this.app.choice("tutor");
  }

  create(o: { title: string; goal?: string; background?: string; target?: number; plan?: boolean; hoursWeek?: number | null }): number {
    const { db } = this.app;
    const id = db.insert("topics", { title: o.title.trim(), goal: o.goal?.trim() ?? "", background: o.background?.trim() ?? "", target: o.target === 5 ? 5 : 4, plan_state: o.plan ? "drafting" : "none", hours_week: o.hoursWeek || null, created_at: now(), touched_at: now() });
    db.insert("sessions", { topic_id: id, mode: "diagnostic", started_at: now() });
    return id;
  }

  /** The learner did something. Checks it, writes it down and lets the tutor answer. */
  act(topicId: number, a: Act) {
    const { db } = this.app;
    const topic = db.get("SELECT * FROM topics WHERE id=?", topicId);
    if (!topic) throw new Refused("This topic doesn't exist.");
    if (this.#live.get(topicId)?.busy) throw new Refused("The tutor is still answering.");

    if (planOpen(topic)) throw new Refused("The learning plan comes first. Look it over, and start when it fits.");

    const session = this.#session(topic, a);
    if (a.type === "finish" && !db.get("SELECT 1 FROM messages WHERE session_id=? AND kind='answer'", session.id)) {
      // Nothing happened, so there is nothing to hand over.
      this.#leave(topicId, session);
      this.app.topicChanged(topicId);
      return;
    }
    const open = openQuestion(db, topicId);
    const q = open?.state === "open" ? open : undefined;
    const testing = session.mode === "assessment";
    const pending: Row = { type: a.type };
    const say = (kind: string, text: string, data: Row = {}) =>
      db.insert("messages", { topic_id: topicId, session_id: session.id, role: "learner", kind, text, data: JSON.stringify(data), created_at: now() });

    db.tx(() => {
      switch (a.type) {
        case "answer": {
          const text = a.text.trim(), images = a.images ?? [];
          if (!text && !images.length) throw new Refused("Write something first.");
          pending.messageId = say("answer", text, { images, confidence: a.confidence, questionId: q?.id });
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
          db.update("topics", topicId, { focus_skill: first.id });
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
      db.update("topics", topicId, { touched_at: now(), draft: "" });
    });
    void this.#run(topicId, session.id, pending);
  }

  /** The session an act belongs to. Starts one when there is none, or when the last one was long ago. */
  #session(topic: Row, a: Act): Row {
    const { db } = this.app;
    const session = openSession(db, topic.id);
    if (a.type === "start") {
      if (session?.mode === "diagnostic" || session?.mode === "assessment") throw new Refused(`Finish the ${session.mode} first.`);
      if (a.mode === "assessment") {
        const stage = a.stage ? stagesOf(db, topic.id).find((s) => s.id === a.stage) : undefined;
        if (a.stage && !stage) throw new Refused("This stage doesn't exist.");
        const r = stage ? stageReadiness(db, topic, stage.id) : readiness(db, topic);
        if (!r.ready) throw new Refused(`The ${stage ? "checkpoint" : "assessment"} isn't open yet: ${r.left.join(", ")}.`);
      }
      if (session) this.#leave(topic.id, session);
      const begun = this.#begin(topic.id, a.mode, a.minutes);
      if (begun.mode === "assessment") db.update("sessions", begun.id, { stage_id: a.stage ?? null, scope: JSON.stringify(scopeFor(db, topic.id, a.stage ?? null)) });
      return db.get("SELECT * FROM sessions WHERE id=?", begun.id)!;
    }
    if (!session) return this.#begin(topic.id, "learn");
    const last = db.get("SELECT max(created_at) at FROM messages WHERE topic_id=?", topic.id)?.at;
    const back = a.type === "go" && !session.pending && session.mode !== "diagnostic" && session.mode !== "assessment" && last && Date.now() - Date.parse(last) > BREAK;
    if (!back) return session;
    this.#leave(topic.id, session);
    return this.#begin(topic.id, "learn");
  }
  #begin(topicId: number, mode: string, minutes?: number): Row {
    const { db } = this.app;
    // A diagnostic that was closed before it placed anything comes first again.
    if (!db.get("SELECT 1 FROM sessions WHERE topic_id=? AND mode<>'diagnostic'", topicId)) mode = "diagnostic";
    db.run("UPDATE questions SET state='dropped' WHERE topic_id=? AND state='open'", topicId);
    db.event("session", topicId, mode);
    return db.get("SELECT * FROM sessions WHERE id=?", db.insert("sessions", { topic_id: topicId, mode, started_at: now(), minutes: Number(minutes) > 0 ? Math.min(600, Math.round(Number(minutes))) : null }))!;
  }
  #leave(topicId: number, session: Row) {
    const last = this.app.db.get("SELECT max(created_at) at FROM messages WHERE session_id=?", session.id)?.at;
    this.app.db.update("sessions", session.id, { state: "closed", ended_at: last ?? now(), pending: null });
    this.drop(topicId);
  }

  stop(topicId: number) { this.#live.get(topicId)?.agent?.interrupt(); }
  /** The learner sent it too early. Works until the tutor has graded it. */
  takeBack(topicId: number) {
    const live = this.#live.get(topicId);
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
    const q = openQuestion(db, topicId), skills = skillsOf(db, topicId), live = this.#live.get(topicId);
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
  /** Ends the conversation with the command line tool. The topic itself loses nothing. */
  drop(topicId: number) {
    const l = this.#live.get(topicId);
    if (!l || l.busy) return;
    if (l.idle) clearTimeout(l.idle);
    l.agent?.close();
    this.#live.delete(topicId);
  }

  async #run(topicId: number, sessionId: number, act: Row) {
    const { db } = this.app;
    let live = this.#live.get(topicId)!;
    if (!live) this.#live.set(topicId, (live = { agent: null, key: "", sessionId, turns: 0, model: "", seen: new Set(), busy: false, text: "", status: "", steps: [], turn: null, finish: () => {}, unsay: () => {}, takeBack: () => { throw new Refused("Wait a moment."); }, settled: Promise.resolve(), idle: null }));
    if (live.idle) clearTimeout(live.idle);
    Object.assign(live, { busy: true, text: "", status: "Starting", steps: [] });
    this.app.topicChanged(topicId);
    this.app.emit({ type: "topics" });

    const topic = db.get("SELECT * FROM topics WHERE id=?", topicId)!;
    const choice = this.choice(topic), account = this.app.account(choice.accountId);
    let model = choice.model, released = false;
    const turn: Turn = { topicId, sessionId, questionId: null, done: false, cards: [], seen: live.seen };
    const session = () => db.get("SELECT * FROM sessions WHERE id=?", sessionId)!;
    const send = (e: Row) => this.app.emit({ type: "live", topicId, ...e });
    const over = () => {
      released = true;
      live.busy = false;
      this.app.topicChanged(topicId);
      this.app.emit({ type: "topics" });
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
          data: JSON.stringify({ questionId: turn.questionId, cards: turn.cards, steps: live.steps, provider: account.provider, account: account.name, model }),
        });
      db.update("sessions", sessionId, { pending: null });
      over();
    };

    const say = async (text: string, images: string[] = []): Promise<TurnResult> => {
      const key = JSON.stringify([account.id, choice.model, choice.effort]);
      let opening = "";
      if (!live.agent?.alive || live.key !== key || live.sessionId !== sessionId || live.turns >= FRESH_AFTER) {
        live.agent?.close();
        opening = brief(db, topic, session()) + "\n\n";
        live.seen.clear();
        live.agent = await this.app.agent({
          choice, access: "tutor", system: readFileSync(join(ROOT, "prompts", "tutor.md"), "utf8"),
          grant: {
            tools: TUTOR_TOOLS,
            call: async (tool, args) => {
              const t = live.turn;
              if (!t) throw new Refused("No turn is running.");
              const r = await this.tools.call(t, tool, args).catch((e) => {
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
        db.update("topics", topicId, { draft: m.text });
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
    try {
      await live.settled;
      if (released) return;
      live.turn = turn;
      live.finish = release;
      live.unsay = () => { if (!released && live.text) { live.text = ""; send({ text: "" }); } };
      const images = act.messageId ? (JSON.parse(db.get("SELECT data FROM messages WHERE id=?", act.messageId)?.data ?? "{}").images ?? []) : [];
      const work = say(turnText(db, topic, session(), act), images);
      live.settled = work.catch(() => {});
      r = await work;
      if (r.ok && !turn.done && !released && act.type !== "finish") {
        // A turn without a question leaves the learner with nothing to do.
        const again = say("<app>\nYour turn ended without a question. Call ask_question now with exactly one question. Write no other text.\n</app>");
        live.settled = again.catch(() => {});
        r = await again;
      }
    } catch (e) { r = { ok: false, kind: "error", message: e instanceof Error ? e.message : String(e), text: "" }; }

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
    if (session().state !== "open") this.drop(topicId);
    else live.idle = setTimeout(() => this.drop(topicId), IDLE).unref();
  }
}
