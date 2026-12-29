import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { App, Choice } from "../app.ts";
import { ROOT } from "../config.ts";
import { now, type Row } from "../db.ts";
import { prefsOf } from "../prefs.ts";
import type { AgentProcess, TurnResult } from "../providers/index.ts";
import { AUTO, type Picked } from "../roster.ts";
import { LARGE_PLAN, leaning, plannerNeed, type Demand, type Phase } from "../../shared/pick.ts";
import { hoursInAll, hoursOf, overAgreed, questionsFor, skillsIn, tooCoarse, tooLarge, UNIT_HOURS, unitsFor } from "../../shared/plan.ts";
import { LEVELS } from "../../shared/rules.ts";
import { ok, Refused, type Tool, type ToolResult } from "../tools.ts";
import { inert } from "./brief.ts";
import { chaptersOf, missingChapters, titleOf, type Covers } from "../../shared/book.ts";
import { contentsOf, outlineOf } from "../sources/library.ts";
import { askingOf, concrete, factsOf, planText, roundsLeft, saveOutline, saveUnit, setFacts, sizeOf, unitBefore, unitHours, unitNow, unitText, type Covered, type NewStage, type NewUnit, type PlanFacts, type PlanQuestion } from "./plan.ts";
import { booksText } from "../sources/books.ts";
import { learnerLines } from "../about.ts";
import { drafted, type Op } from "./review.ts";
import { openSession, skillsOf, stagesOf, unitsOf } from "./state.ts";
import { LOOK_AT_PLAN, TUTOR_TOOLS, WRITE_UNIT, type Turn } from "./tools.ts";
import type { Tutor } from "./tutor.ts";

const TOOLS: Tool[] = [
  {
    name: "ask_learner",
    description: "Ask the learner before you plan. The app tells you how many rounds you have and how many questions fit into one. It ends your turn; the answers come with the next one.",
    input: z.object({
      questions: z.array(z.object({
        question: z.string().min(8).max(400),
        why: z.string().max(200).default("").describe("To the learner, in a few words: what in the plan depends on it. Only where it isn't obvious"),
        kind: z.enum(["one", "many", "text", "scale"]).default("one").describe("one: pick one option. many: pick several. text: they write, also for a small task that shows where they stand. scale: 1 to 5"),
        options: z.array(z.string().max(120)).max(8).default([]).describe("For one and many: likely answers. They can always write their own."),
        low: z.string().max(60).optional().describe("For scale: what 1 means"), high: z.string().max(60).optional().describe("For scale: what 5 means"),
      })).min(1).max(8),
    }),
  },
  {
    name: "set_outline",
    description: "Set all stages and units, from the learner's starting point to the end of the goal, without skills. Send the whole outline every time, and keep the ids of what stays.",
    input: z.object({
      language: z.string().min(2).max(40).describe("The language in which the learner wrote the title and the goal. Everything in the plan is written in it, whatever language your sources are in"),
      summary: z.string().min(20).max(900).describe("To the learner, in two to four sentences: the way from here to the goal, and why in this order"),
      hours: z.number().min(0.5).max(20000).describe("Your honest estimate of the hours the whole goal takes this learner, reading and practice included"),
      basis: z.string().min(10).max(500).describe("What the estimate rests on: which courses, books or norms you compared"),
      stages: z.array(z.object({
        id: z.number().int().optional(),
        title: z.string().min(2).max(120),
        outcome: z.string().min(15).max(500).describe("What the learner can make, solve, read or do at the end of it, concretely"),
        units: z.array(z.object({ id: z.number().int().optional(), title: z.string().min(2).max(140), aim: z.string().min(10).max(400).describe("What it is for and how far it goes"),
          covers: z.array(z.object({ source: z.number().int(), sections: z.array(z.string()).min(1).max(60).describe("Section ids from the outline of the source") })).max(4).optional().describe("Only when the plan follows a book: the chapters or sections of it that this unit teaches. A unit that stays keeps what it had if you leave this out") })).min(1),
      })).min(1),
      books: z.array(z.number().int()).max(4).optional().describe("Only when the goal is to learn one particular book or text of the library as a whole, or several: their ids. Every chapter then needs a unit, or a place in left_out"),
      left_out: z.array(z.object({ source: z.number().int(), sections: z.array(z.string()).min(1).max(60), why: z.string().min(8).max(240).describe("To the learner: why their goal doesn't need it") })).max(20).optional().describe("Chapters of these books that no unit teaches"),
    }),
  },
  {
    name: "name_chapters",
    description: "Say where the chapters of a PDF begin when it has no contents that the app can read. Take them from its printed table of contents, then check with read_source on which page of the file each one really starts: printed page numbers are usually off by some.",
    input: z.object({ source: z.number().int(), chapters: z.array(z.object({ section: z.string().regex(/^p\d+$/).describe("The page of the file where it begins, like p23"), title: z.string().min(2).max(100).describe("With its number, as in the book") })).min(2).max(120) }),
  },
  WRITE_UNIT,
  LOOK_AT_PLAN,
  ...TUTOR_TOOLS.filter((t) => ["search_library", "read_source", "add_source", "request_book"].includes(t.name)),
];

/** So many units are written out at first. The others follow when the learner gets closer to them. */
const WRITE_AT_FIRST = 60;
/** The planner writes more when fewer units than this are ready ahead of the learner. */
const AHEAD = 4;
const WRITE_LATER = 12;
const AT_ONCE = 3;
const count = (skills: number) => (skills === 1 ? "one skill" : `${skills} skills`);
/** Up to so many hours a plan is one stage. */
const ONE_STAGE = 15;

interface Job { busy: boolean; status: string; problem: string; reason: string; agent?: AgentProcess; stopped: boolean; picked?: Picked; phase?: Phase; /** Books whose chapters the planner was asked to find. */ unread: Set<number>; /** After a change that was agreed on: the one unit that may be written, and whether it has been. */ only?: number; written?: boolean }

/**
 * Makes and revises learning plans. The code leads through the work and the database holds what is done,
 * so a plan of hundreds of skills can be interrupted anywhere and taken up again by any account.
 */
export class Planner {
  app: App;
  tutor: Tutor;
  #jobs = new Map<number, Job>();
  constructor(app: App, tutor: Tutor) { this.app = app; this.tutor = tutor; }

  busy(topicId: number) { return !!this.#jobs.get(topicId)?.busy; }
  busyCount() { return [...this.#jobs.values()].filter((j) => j.busy).length; }
  view(topicId: number) {
    const { busy = false, status = "", problem = "", reason = "", picked } = this.#jobs.get(topicId) ?? {};
    return { busy, status, problem, reason, by: picked ? { provider: picked.account.provider, account: picked.account.name, model: picked.choice.model, effort: picked.choice.effort, why: picked.why, auto: picked.auto } : null };
  }
  stop(topicId: number) {
    const job = this.#jobs.get(topicId);
    if (!job?.busy) return;
    job.stopped = true;
    job.status = "Stopping";
    this.app.emit({ type: "plan", topicId, plan: this.view(topicId) });
    job.agent?.close();
  }

  choice(topic: Row): Choice {
    return factsOf(topic).choice ?? (this.app.db.setting("choice.planner") ? this.app.choice("planner") : this.tutor.choice(topic));
  }

  /** `then`: the learner wants to be asked more, or has said enough. */
  answer(topicId: number, answers: string[], then?: "more" | "enough") {
    const { db } = this.app, topic = this.#topic(topicId), facts = factsOf(topic), asked = facts.questions ?? [];
    if (topic.plan_state !== "asking") throw new Refused("The planner isn't waiting for answers.");
    const more = then === "more", { left } = roundsLeft(facts);
    setFacts(db, topicId, {
      answers: [...(facts.answers ?? []), ...asked.map((q, i) => ({ question: q.question, answer: String(answers[i] ?? "").trim().slice(0, 6000) || "(no answer)" }))],
      questions: [], more, enough: then === "enough" || undefined, ...(more && !left ? { extra: (facts.extra ?? 0) + 1 } : {}),
    });
    this.start(topicId);
  }

  /** Begins, goes on where it stopped, or changes a plan when there is a wish. */
  start(topicId: number, o: { wish?: string; choice?: Choice | null; asking?: unknown } = {}) {
    const { db } = this.app, topic = this.#topic(topicId);
    if (this.busy(topicId)) throw new Refused("The planner is already at work.");
    if (o.choice !== undefined) setFacts(db, topicId, { choice: o.choice });
    if (o.asking) setFacts(db, topicId, { asking: askingOf(o.asking) });
    if (o.wish !== undefined) setFacts(db, topicId, { wish: o.wish.trim() || "Look the plan over.", checked: false, coarse: 0 });
    // A topic that was learned without a plan goes on while the plan is made.
    const running = topic.plan_state === "none" && !!db.get("SELECT 1 FROM checks WHERE topic_id=?", topicId);
    db.update("topics", topicId, { plan_state: "drafting", ...(running ? { plan_ok: 1 } : {}) });
    void this.#work(topicId, Math.max(0, this.#at(topicId)) + WRITE_AT_FIRST);
  }
  /** The learner wants to learn these books or texts: as the topic itself while there is no plan, or as a part of it. */
  follow(topicId: number, books: number[], o: { choice?: Choice | null; asking?: unknown } = {}) {
    const { db } = this.app, topic = this.#topic(topicId);
    if (this.busy(topicId)) throw new Refused("The planner is already at work.");
    const titles = books.map((id) => this.tutor.tools.source(topic, id).title as string);
    setFacts(db, topicId, { books: [...new Set([...(factsOf(topic).books ?? []), ...books])] });
    if (topic.plan_state === "asking") return;
    this.start(topicId, stagesOf(db, topicId).length ? { ...o, wish: `Work ${titles.map((t) => `“${t}”`).join(" and ")} into the plan. Every chapter gets a place in it or a reason why it is left out, and what stands already isn't planned twice.` } : o);
  }
  /**
   * The learner has decided about a proposal from the talk about the plan. The code makes exactly what it lists.
   * The planner is only needed for the units that have to be written for it, and can't touch any other.
   */
  decide(topicId: number, changeId: number, yes: boolean) {
    const { db } = this.app, topic = this.#topic(topicId), c = db.get("SELECT * FROM plan_changes WHERE id=? AND topic_id=?", changeId, topicId), job = this.#jobs.get(topicId);
    if (!c) throw new Refused("This proposal doesn't exist any more.");
    if (c.state !== "open") throw new Refused(c.state === "made" ? "This change is made already." : "You have declined this one. Ask for it again if you want it after all.");
    const done = (state: "made" | "declined") => db.update("plan_changes", c.id, { state, decided_at: now() });
    if (!yes) { done("declined"); this.app.topicChanged(topicId); return; }
    if (openSession(db, topicId)?.mode === "assessment") throw new Refused("The plan can't change during an assessment.");
    // While it writes for an earlier change, others can be made as well. During anything larger the plan is its own.
    if (job?.busy && (!job.only || job.stopped)) throw new Refused("The planner is at work on the plan. Make this change when it is done.");
    if (!job?.busy && topic.plan_state !== "ready") throw new Refused("The plan isn't finished. Let the planner go on first.");
    const before = new Set(unitsOf(db, topicId).map((u) => u.id as number)), takes = new Map([...before].map((u) => [u, unitHours(db, topic, u)]));
    let d: ReturnType<typeof drafted>;
    try { d = drafted(db, topic, JSON.parse(c.ops) as Op[], c.why); } catch (e) { throw e instanceof Refused ? new Refused("The plan has changed since this was proposed, and it doesn't fit any more. Ask for it again.") : e; }
    this.tutor.changed(topicId, () => db.tx(() => {
      saveOutline(db, topicId, d.stages, "agent");
      const units = unitsOf(db, topicId), facts = factsOf(this.#topic(topicId)), write = new Set<number>(), out = (u?: Row) => !!u && (u.state !== "later" || write.has(u.id));
      // A new unit is written out where its neighbours are. Far ahead it waits like the others until the learner gets closer.
      units.forEach((u, i) => { if (!before.has(u.id) && (!i || out(units[i - 1]) || units.slice(i + 1).some(out))) write.add(u.id); });
      // What was agreed on is the whole change. New units share it, together with the time of those that go for them.
      const fresh = units.filter((u) => !before.has(u.id)).length, gone = [...before].filter((u) => !units.some((x) => x.id === u)).reduce((n, u) => n + takes.get(u)!, 0);
      const each = Math.max(UNIT_HOURS.least, (c.hours + gone) / (fresh || 1)), more = fresh ? 0 : c.hours / (d.rework.length || 1);
      const only = [...[...write].map((unit) => ({ unit, how: "", hours: each })), ...d.rework.map((r) => ({ ...r, hours: Math.max(takes.get(r.unit)! + more, UNIT_HOURS.least) }))];
      setFacts(db, topicId, { leftOut: d.leftOut, ...(facts.hours ? { hours: Math.max(0.5, facts.hours + c.hours) } : {}), only: [...(facts.only ?? []), ...only] });
      done("made");
    }));
    db.event("plan", topicId, c.title);
    if (this.busy(topicId) || !factsOf(this.#topic(topicId)).only?.length) return;
    db.update("topics", topicId, { plan_state: "drafting" });
    void this.#work(topicId, 0);
  }
  /** The place of the learner's unit in the plan. */
  #at(topicId: number) { const here = unitNow(this.app.db, this.#topic(topicId)); return unitsOf(this.app.db, topicId).findIndex((u) => u.id === here?.id); }

  /** Writes out more of a long plan before the learner gets there, and finishes what was cut off. */
  keepAhead(topicId: number) {
    const { db } = this.app, topic = db.get("SELECT * FROM topics WHERE id=?", topicId);
    if (!topic || !["ready", "drafting"].includes(topic.plan_state) || !topic.plan_ok || topic.state === "archived" || this.busy(topicId)) return;
    const at = this.#at(topicId), next = unitsOf(db, topicId).findIndex((u, i) => i > at && u.state === "later");
    if (topic.plan_state === "ready" && (next < 0 || next > at + AHEAD)) return;
    db.update("topics", topicId, { plan_state: "drafting" });
    void this.#work(topicId, Math.max(next, at) + WRITE_LATER);
  }

  #topic(id: number): Row {
    const t = this.app.db.get("SELECT * FROM topics WHERE id=?", id);
    if (!t) throw new Refused("This topic doesn't exist.");
    return t;
  }

  /** `end`: how many units of the plan are to be written out, counted from its beginning. */
  async #work(topicId: number, end: number) {
    const { db } = this.app, job: Job = { busy: true, status: "Starting", problem: "", reason: "", stopped: false, unread: new Set() };
    this.#jobs.set(topicId, job);
    const topic = () => this.#topic(topicId), changed = () => { this.app.topicChanged(topicId); this.app.emit({ type: "topics" }); };
    const show = (status: string) => { if (!job.stopped && job.status !== status) { job.status = status; this.app.emit({ type: "plan", topicId, plan: this.view(topicId) }); } };
    db.event("plan", topicId, factsOf(topic()).wish ?? "");
    changed();

    const unwritten = () => unitsOf(db, topicId).slice(0, end).filter((u) => u.state === "later");
    let stage = "Thinking about the goal";
    const { roster } = this.app, close = () => { job.agent?.close(); job.agent = undefined; };
    /** One turn. `done`: what the turn is for is there already, so it needn't be repeated when an account gives out on the way. */
    const say = async (text: string, phase: Phase, done: () => boolean = () => false, demand: Demand = 2) => {
      const wanted = this.choice(topic()), auto = wanted.accountId === AUTO, units = unitsOf(db, topicId).length, need = plannerNeed(phase, { units, demand }), failed: string[] = [];
      // On a long plan each part goes to the model it takes. On a short one it isn't worth beginning anew.
      if (auto && job.picked && job.phase !== phase && units > LARGE_PLAN && leaning(need, prefsOf(db).lean).power !== job.picked.power) close();
      job.phase = phase;
      for (;;) {
        if (job.stopped) throw new Halt("stopped", "");
        let opening = "", run = 0, r: TurnResult;
        const from = Date.now();
        try {
          if (!job.agent?.alive) {
            opening = `${this.brief(topic())}\n\n`;
            job.picked = roster.pick(wanted, need, { failed });
            show(stage);
            job.agent = await this.app.agent({
              choice: job.picked.choice, access: "research", system: readFileSync(join(ROOT, "prompts", "planner.md"), "utf8"),
              grant: { tools: TOOLS, call: async (tool, a) => { const r = await this.#call(topic(), tool, a); changed(); return r; } },
            });
          }
          run = roster.begin("planner", topicId, job.picked!);
          show(stage);
          r = await job.agent.turn({ text: opening + text }, (e) => {
            if (e.type === "tool" && e.state === "running" && /search|fetch|read_page/i.test(e.name) && !/library/i.test(e.name) && e.detail) show(`${/fetch|read/i.test(e.name) ? "Reading" : "Searching"}: ${e.detail}`);
            else if (e.type === "tool" && e.state !== "running") show(stage);
          });
        } catch (e) { r = { ok: false, kind: "error", message: e instanceof Error ? e.message : String(e), text: "" }; }
        if (run) roster.end(run, { ok: r.ok, reason: r.ok ? "" : r.kind, seconds: (Date.now() - from) / 1000 });
        if (job.stopped) throw new Halt("stopped", "");
        if (r.ok) return;
        const p = job.picked!;
        roster.failed(p, r.kind, r.message);
        failed.push(`${p.choice.accountId} ${p.choice.model}`);
        close();
        if (!p.auto || failed.length > 2 || !roster.spare({ failed })) throw new Halt(r.kind, r.message);
        db.event("failure", topicId, `planner: ${p.account.provider} ${r.kind}: ${r.message}`);
        if (done()) return;
      }
    };

    try {
      const facts = factsOf(topic());
      if (facts.only?.length) {
        await this.#agreed(topic, job, (s, text, demand) => { stage = s; return say(text, "write", () => !!job.written, demand); });
        // The rest was in order before and hasn't been touched, so it isn't checked anew.
        if (!facts.wish) { db.update("topics", topicId, { plan_state: "ready" }); return; }
      }
      if (facts.wish) {
        stage = "Changing the plan";
        await say(`<app>\nThe plan is to be revised. The reason: ${inert(facts.wish)}\n${facts.notes?.length ? `The tutor noted:\n${facts.notes.map((n) => `- ${inert(n)}`).join("\n")}\n` : ""}Read the units that matter with look_at_plan. Change the outline with set_outline if stages or units change, and the skills with write_unit. New units get their skills in the next turn.\n</app>`, "revise");
        setFacts(db, topicId, { wish: undefined, notes: [] });
      } else if (!stagesOf(db, topicId).length) {
        const done = () => topic().plan_state === "asking" || stagesOf(db, topicId).length > 0;
        await say(`<app>\n${this.#scope(facts)}\n</app>`, "outline", done);
        if (!done()) await say("<app>\nThere is no outline yet. Call set_outline now.\n</app>", "outline", done);
        if (!done()) throw new Halt("error", "The planner ended without an outline.");
        if (topic().plan_state === "asking") return;
      }

      const write = async () => {
        for (let idle = 0, open = unwritten(); open.length; open = unwritten()) {
          const batch = open.filter((u) => u.stage_id === open[0].stage_id).slice(0, AT_ONCE), all = unitsOf(db, topicId);
          stage = `Writing unit ${all.findIndex((u) => u.id === open[0].id) + 1} of ${all.length}: ${open[0].title}`;
          await say(`<app>\nWrite these units now, with one write_unit call each:\n${batch.map((u) => `- unit ${u.id} "${u.title}": ${u.aim}${this.#teaches(u)}`).join("\n")}\n${batch.some((u) => coversOf(u).length) ? "Read these parts of the book with read_source first, as far as you need them to name its real steps, definitions and exercises.\n" : ""}Take as many skills and steps as each really needs.${factsOf(topic()).language ? ` Write in this language: ${inert(factsOf(topic()).language!)}.` : ""}\n</app>`, "write", () => !batch.some((b) => unwritten().some((u) => u.id === b.id)), Math.max(...batch.map((b) => b.demand)) as Demand);
          const left = batch.filter((b) => unwritten().some((u) => u.id === b.id)).length;
          if (left < batch.length) idle = 0;
          else if (++idle > 1) throw new Halt("error", "The planner stopped writing before the plan was complete.");
        }
      };
      await write();

      for (let round = 0; !factsOf(topic()).checked; round++) {
        stage = "Checking the whole plan";
        const size = this.#size(topic());
        await say(`<app>\nThe plan as it stands:\n${this.#titles(topic())}\n\n${size.text}\n\nNow check it as a strict colleague would, against the goal and against the courses and books you compared. Look for gaps, missing foundations, skills that are really several, repetitions and a wrong order, and repair them with set_outline and write_unit.${topic().plan_ok ? " The learner has already begun: leave the unit they are in as it is." : ""} If it holds, change nothing.\n</app>`, "check");
        await write();
        setFacts(db, topicId, { checked: round >= 1 || !this.#size(topic()).off });
      }
      setFacts(db, topicId, { choice: undefined });
      db.update("topics", topicId, { plan_state: "ready" });
    } catch (e) {
      job.reason = e instanceof Halt ? e.kind : "error";
      job.problem = job.reason === "stopped" ? "You stopped it. What is written so far is kept." : e instanceof Error ? e.message.slice(0, 800) : String(e);
      if (job.reason !== "stopped") db.event("failure", topicId, `planner: ${job.problem}`);
    } finally {
      close();
      Object.assign(job, { busy: false, status: "", agent: undefined });
      if (db.get("SELECT 1 FROM topics WHERE id=?", topicId)) changed();
    }
  }

  /** Writes the units that a change takes, one after the other. More can come in meanwhile. */
  async #agreed(topic: () => Row, job: Job, say: (stage: string, text: string, demand: Demand) => Promise<void>) {
    const { db } = this.app, rest = () => factsOf(topic()).only ?? [];
    for (let idle = 0, next = rest()[0]; next; next = rest()[0]) {
      const u = unitsOf(db, topic().id).find((x) => x.id === next.unit), { language } = factsOf(topic());
      if (!u) { setFacts(db, topic().id, { only: rest().slice(1) }); continue; }
      job.only = u.id;
      job.written = false;
      await say(`${next.how ? "Working over" : "Writing"} “${u.title}”`, `<app>\nThe learner went over the plan and agreed to a change. ${next.how
        ? `Work over unit ${u.id} "${inert(u.title)}", and nothing else. What is to be different: ${inert(next.how)}\nRead it with look_at_plan first. Skills and steps that this doesn't concern keep their ids and their wording, because what was shown for them hangs on it.`
        : `Unit ${u.id} "${inert(u.title)}" is new: ${inert(u.aim)}${this.#teaches(u)}\nRead its neighbours with look_at_plan, so that it joins them and repeats nothing. Write this unit, and nothing else.`} Then call write_unit once, with all of its skills.${next.hours ? ` The learner was told what it costs: the whole unit is to take about ${Math.round(next.hours)} hours with reading and practice. That is about ${count(skillsIn(next.hours, topic().target))} of five steps. Choose what carries the aim.` : ""}${language ? ` Write in this language: ${inert(language)}.` : ""}\n</app>`, u.demand);
      if (job.written) idle = 0;
      else if (++idle > 1) throw new Halt("error", "The planner stopped before the unit was written.");
    }
    job.only = undefined;
  }

  /** What the planner is told about the questions it can still ask. */
  #scope(f: PlanFacts): string {
    const { left, most } = roundsLeft(f), had = f.answers?.length ? "The learner has answered your questions; the answers are above. " : "";
    if (f.enough) return `${had}They have said that this is enough. Ask nothing more, research and set the outline, all the way to the goal.`;
    if (!left) return `${had}Research and set the outline now, all the way to the goal.`;
    const room = `ask_learner takes up to ${most} questions at once, and you have ${left} round${left > 1 ? "s" : ""} left.`;
    if (f.more) return `${had}They want you to ask more before you plan. ${room} Go deeper where their answers leave something open that would change the plan.`;
    if (f.asking === "thorough") return `${had}They want to be asked thoroughly. ${room} ${had ? "Build on what they said: ask what follows from it, and set small tasks that show where they really stand. As soon as another answer wouldn't change the plan, set the outline." : "Begin with what it is for, where they stand and what they have."}`;
    return `${had}${had ? "Ask another round only if something is still open that would change the plan a lot; otherwise research" : "Begin with the scope: ask the learner first if you have to. Otherwise research"} and set the outline, all the way to the goal. ${room}`;
  }

  #call(topic: Row, tool: Tool, a: any): ToolResult | Promise<ToolResult> {
    const { db } = this.app, job = this.#jobs.get(topic.id);
    if (job?.only && (["ask_learner", "set_outline", "name_chapters"].includes(tool.name) || (tool.name === "write_unit" && a.unit !== job.only))) throw new Refused(`Only unit ${job.only} is to be written now. The learner agreed to nothing else, so the rest of the plan stays as it is.`);
    switch (tool.name) {
      case "ask_learner": {
        const facts = factsOf(topic), { left, most } = roundsLeft(facts);
        if (topic.plan_state === "asking") throw new Refused("They have your questions already. End your turn now.");
        if (!left || stagesOf(db, topic.id).length) throw new Refused("You have asked enough, or the outline stands. Decide for yourself now.");
        if (a.questions.length > most) throw new Refused(`That is ${a.questions.length} questions. Take the ${most} that change the plan most.`);
        const bare = (a.questions as PlanQuestion[]).find((q) => ["one", "many"].includes(q.kind!) && q.options.length < 2);
        if (bare) throw new Refused(`"${bare.question}" has nothing to pick from. Give it options, or make its kind text.`);
        setFacts(db, topic.id, { questions: a.questions, rounds: (facts.rounds ?? 0) + 1, more: false });
        db.update("topics", topic.id, { plan_state: "asking" });
        return ok("The learner sees your questions. End your turn now without another word; you get the answers when you go on.");
      }
      case "set_outline": {
        if (topic.plan_state === "asking") throw new Refused("You have asked the learner. End your turn and wait for the answers.");
        const n = (a.stages as NewStage[]).flatMap((s) => s.units).length, fit = unitsFor(a.hours);
        if (n > fit.most) throw new Refused(`${n} units for ${a.hours} hours: that is too much for this goal. A unit is at least ${UNIT_HOURS.least} hours of work, so there is room for ${fit.most === 1 ? "one" : `at most ${fit.most}`}. Keep the estimate. Stay with what the goal asks for, leave out neighbouring topics, and join units.`);
        if (n < fit.least) throw new Refused(`${n} units for ${a.hours} hours: each would take ${Math.round(a.hours / n)} hours and hide whole chapters. It takes at least ${fit.least} units, better more. Split them until each is one coherent piece of a few days to a few weeks. Lower the estimate only if it was wrong.`);
        if (a.stages.length > 1 && a.hours <= ONE_STAGE) throw new Refused(`For ${a.hours} hours one stage is enough: every stage ends with a checkpoint. Put the units into one.`);
        const books = this.#follow(topic, a);
        this.tutor.changed(topic.id, () => saveOutline(db, topic.id, books.stages, "agent"));
        setFacts(db, topic.id, { books: books.ids, leftOut: books.leftOut, language: a.language, summary: a.summary, hours: a.hours, basis: a.basis });
        return ok(`Saved.\n${planText(db, this.#topic(topic.id))}\nEnd your turn. The app tells you which units to write.`);
      }
      case "name_chapters": {
        const s = this.tutor.tools.source(topic, a.source), outline = outlineOf(s), pages = new Map((a.chapters as { section: string; title: string }[]).map((c) => [c.section, c.title.trim()]));
        if (s.kind !== "pdf") throw new Refused("The app knows the sections of this source already.");
        const none = [...pages.keys()].find((p) => !outline.some((o) => o.anchor === p));
        if (none) throw new Refused(`The file has no page ${none}. It ends with ${outline.at(-1)?.anchor}.`);
        db.update("sources", s.id, { outline: JSON.stringify(outline.map((o) => { const page = `Page ${o.anchor.slice(1)}`, title = pages.get(o.anchor); return { anchor: o.anchor, depth: o.depth, heading: title ? `${page}: ${title}` : page, ...(title ? { rank: 1 } : {}) }; })) });
        const seen = chaptersOf(outlineOf(this.tutor.tools.source(topic, s.id)));
        return ok(`Kept. The learner has them as the contents of the PDF, too. As chapters count: ${seen.map((c) => `${c.anchor} "${c.title}"`).join(", ")}.`);
      }
      case "write_unit": {
        concrete(a.skills);
        this.tutor.tools.readable(topic, a.reading);
        const covers = coversOf(unitsOf(db, topic.id).find((u) => u.id === a.unit)), silent = [...new Set(covers.map((c) => c.source))].find((id) => !(a.reading ?? []).some((r: any) => r.source === id));
        if (silent) throw new Refused(`This unit teaches from source ${silent}: ${covers.filter((c) => c.source === silent).map((c) => `${c.section} "${c.title}"`).join(", ")}. Give its reading: which sections, and whether they come before or after the learner has tried by themselves.`);
        const agreed = job?.only ? factsOf(topic).only?.find((x) => x.unit === a.unit)?.hours : undefined, takes = hoursOf(a.skills.map((s: any) => s.steps.length), topic.target);
        if (agreed && overAgreed(takes, agreed)) throw new Refused(`This would take about ${Math.round(takes)} hours, and the learner agreed to about ${Math.round(agreed)}. Keep what carries the aim of the unit, in about ${count(skillsIn(agreed, topic.target))} of five steps, and leave out the rest.`);
        // After a change that was agreed on, title and aim are what the learner has seen.
        this.tutor.changed(topic.id, () => saveUnit(db, topic.id, a.unit, { ...a, ...(job?.only ? { title: undefined, aim: undefined } : {}) } as NewUnit & { skills: [] }, "agent"));
        if (job?.only) { const only = factsOf(this.#topic(topic.id)).only ?? [], at = only.findIndex((x) => x.unit === a.unit); setFacts(db, topic.id, { only: only.filter((_, i) => i !== at) }); job.written = true; }
        return ok(`Saved unit ${a.unit}: ${a.skills.length} skills, ${a.skills.reduce((n: number, s: any) => n + s.steps.length, 0)} steps.`);
      }
      case "look_at_plan": {
        const u = a.unit ? unitsOf(db, topic.id).find((x) => x.id === a.unit) : undefined;
        if (a.unit && !u) throw new Refused(`There is no unit ${a.unit}.`);
        return ok(u ? unitText(db, topic, u) : planText(db, topic));
      }
      default: return (this.tutor.tools as any)[tool.name]({ cards: [] } as Partial<Turn> as Turn, a, topic);
    }
  }

  /** A plan that follows a book has a place for every chapter of it, or a reason why not. */
  #follow(topic: Row, a: any): { ids: number[]; stages: NewStage[]; leftOut: (Covered & { why: string })[] } {
    const { db } = this.app, facts = factsOf(topic), ids: number[] = [...new Set([...(facts.books ?? []), ...(a.books ?? [])] as number[])].filter((id) => db.get("SELECT 1 FROM sources WHERE id=? AND topic_id=? AND state='ready'", id, topic.id));
    const outlines = new Map(ids.map((id) => [id, outlineOf(this.tutor.tools.source(topic, id))]));
    const flat = (list: Covers[]): Covered[] => list.flatMap((c) => {
      const outline = outlines.get(c.source) ?? outlineOf(this.tutor.tools.source(topic, c.source));
      return c.sections.map((x) => {
        const o = outline.find((s) => s.anchor === x);
        if (!o) throw new Refused(`Source ${c.source} has no section ${x}. read_source shows its sections.`);
        return { source: c.source, section: x, title: titleOf(o) || o.heading };
      });
    });
    const units = unitsOf(db, topic.id), stages = (a.stages as any[]).map((s) => ({ ...s, units: s.units.map((u: any) => ({ ...u, covers: u.covers ? flat(u.covers) : undefined })) })) as NewStage[];
    const leftOut = a.left_out ? (a.left_out as (Covers & { why: string })[]).flatMap((x) => flat([x]).map((c) => ({ ...c, why: x.why.trim() }))) : (facts.leftOut ?? []);
    const placed = [...stages.flatMap((s) => s.units).flatMap((u) => u.covers ?? coversOf(unitBefore(units, u))), ...leftOut];
    for (const id of ids) {
      const outline = outlines.get(id)!, chapters = chaptersOf(outline), s = this.tutor.tools.source(topic, id), unread = this.#jobs.get(topic.id)?.unread;
      if (!chapters.length && s.kind === "pdf" && s.words > UNSEEN && unread && !unread.has(id)) {
        unread.add(id);
        throw new Refused(`The app can't see the chapters of source ${id}, because this PDF has no contents of its own. Read its printed table of contents with read_source, say with name_chapters where each chapter begins, and send the outline again with covers.`);
      }
      const missing = missingChapters(outline, chapters, placed.filter((c) => c.source === id).map((c) => c.section));
      if (missing.length) throw new Refused(`${missing.length} of the ${chapters.length} chapters of source ${id} have no place in the plan: ${missing.slice(0, 40).map((c) => `${c.anchor} "${c.title}"`).join(", ")}${missing.length > 40 ? " and more" : ""}. Name each in the covers of the unit that teaches it, or in left_out with the reason.`);
    }
    return { ids, stages, leftOut: leftOut.filter((c) => ids.includes(c.source)) };
  }
  #teaches(u: Row): string {
    const covers = coversOf(u);
    if (!covers.length) return "";
    const long = new Map([...new Set(covers.map((c) => c.source))].flatMap((id) => { const s = this.app.db.get("SELECT * FROM sources WHERE id=?", id); return s ? contentsOf(this.app.db, s).map((c) => [`${id} ${c.anchor}`, c.words] as const) : []; }));
    return `\n  It teaches: ${covers.map((c) => `source ${c.source} ${c.section} "${inert(c.title)}"${long.get(`${c.source} ${c.section}`) ? ` (${about(long.get(`${c.source} ${c.section}`)!)} words)` : ""}`).join(", ")}`;
  }
  /** The contents of a book that the plan follows, as deep as there is room for. */
  #book(s: Row): string {
    const outline = outlineOf(s), chapters = contentsOf(this.app.db, s), head = `source ${s.id} [${s.kind}] "${s.title}"${s.byline ? ` by ${s.byline}` : ""}, ${s.words.toLocaleString("en")} words: ${Math.max(1, Math.round(s.words / 200 / 60))} hours of plain reading, before anything is worked out.`;
    if (!chapters.length) return `${head}\n${!s.words ? "It is a scan without text, so you can't read it. Ask the learner for its table of contents if you don't know the book." : s.kind === "pdf" && s.words > UNSEEN ? "The app can't see its chapters, because the PDF has no contents of its own. Read the printed table of contents with read_source, then call name_chapters." : "It has no chapters."}`;
    const level = (i: number) => outline[i].rank ?? outline[i].depth, named = chapters.map((c) => `${c.anchor} ${c.title} (${about(c.words)} words)`);
    const inside = chapters.map((c) => outline.slice(c.from + 1, c.to + 1).filter((o, k) => titleOf(o) && !/^Page \d+$/.test(o.heading) && level(c.from + 1 + k) === level(c.from) + 1).map((o) => `${o.anchor} ${titleOf(o)}`).join("; "));
    let room = 14_000 - named.join("\n").length;
    return `${head} Its ${chapters.length} chapters:\n${named.map((n, i) => { const more = inside[i] && inside[i].length + 6 < room ? `: ${inside[i]}` : ""; room -= more.length; return `- ${n}${more}`; }).join("\n")}`;
  }

  /** All titles, so that the planner can judge the whole without reading it again. */
  #titles(topic: Row): string {
    const { db } = this.app, skills = skillsOf(db, topic.id), units = unitsOf(db, topic.id);
    const steps = new Map(db.all("SELECT skill_id, count(*) n FROM steps WHERE topic_id=? GROUP BY skill_id", topic.id).map((r) => [r.skill_id, r.n]));
    return stagesOf(db, topic.id).map((s, i) => `Stage ${i + 1} (id ${s.id}) "${s.title}": ${s.outcome}\n${units.filter((u) => u.stage_id === s.id).map((u) =>
      `  unit ${u.id} "${u.title}": ${skills.filter((x) => x.unit_id === u.id).map((x) => `${x.title} (${steps.get(x.id) ?? 0})`).join("; ") || "not written yet"}`).join("\n")}`).join("\n");
  }
  #size(topic: Row): { text: string; off: boolean } {
    const { db } = this.app, s = sizeOf(db, topic), units = unitsOf(db, topic.id), written = units.filter((u) => u.state !== "later").length, hours = factsOf(topic).hours ?? 0;
    const whole = s.questions, coarse = !!hours && tooCoarse(whole, hours), large = !!hours && tooLarge(whole, hours);
    return {
      off: coarse || large,
      text: `Its numbers: ${stagesOf(db, topic.id).length} stages, ${units.length} units${written < units.length ? ` (${written} written)` : ""}, ${s.skills} skills, ${s.steps} steps. That makes about ${Math.round(whole)} questions and ${Math.round(hoursInAll(whole))} hours with reading and practice. You judged that the goal takes ${hours} hours.${coarse
        ? ` The plan is far too coarse for that: a skill with five steps stands for about ${hoursInAll(questionsFor(5, topic.target)).toFixed(1)} hours. Find the units that hide whole chapters and split them into several units, until the plan is as deep as the goal. If your estimate was wrong, correct it.` : large
        ? " The plan is much larger than that. Keep the estimate, join skills that belong together, and cut what the goal doesn't ask for." : ""}`,
    };
  }

  brief(topic: Row): string {
    const { db } = this.app, facts = factsOf(topic), skills = skillsOf(db, topic.id);
    const list = (rows: string[]) => rows.map((x) => `- ${x}`).join("\n"), part = (title: string, body: string) => (body ? `\n## ${title}\n${body}\n` : "");
    const books = (facts.books ?? []).map((id) => db.get("SELECT * FROM sources WHERE id=? AND topic_id=? AND state='ready'", id, topic.id)).filter((s) => !!s);
    const sources = db.all("SELECT id, kind, title, words, outline FROM sources WHERE topic_id=? AND state='ready' ORDER BY id LIMIT 20", topic.id).filter((s) => !books.some((b) => b.id === s.id)).map((s) => {
      const heads = (JSON.parse(s.outline) as { anchor: string; heading: string; depth: number }[]).filter((o) => o.depth <= 2);
      return `source ${s.id} [${s.kind}] "${s.title}", ${s.words} words${heads.length > 1 ? `. Sections: ${heads.slice(0, 80).map((h) => `${h.anchor} ${h.heading}`).join("; ").slice(0, 3000)}` : ""}`;
    });
    const wrong = db.all("SELECT belief FROM misconceptions WHERE topic_id=? AND state='open' ORDER BY id DESC LIMIT 10", topic.id).map((m) => m.belief as string);
    const past = db.all("SELECT handoff, started_at FROM sessions WHERE topic_id=? AND state='closed' AND handoff<>'' ORDER BY id DESC LIMIT 6", topic.id).reverse().map((s) => `${s.started_at.slice(0, 10)}: ${s.handoff.slice(0, 700)}`);
    const journals = unitsOf(db, topic.id).filter((u) => u.journal).map((u) => `unit ${u.id}: ${u.journal}`);
    const shown = skills.filter((s) => s.level > 0).map((s) => `skill ${s.id} "${s.title}" (unit ${s.unit_id}): level ${s.level}`);
    return `<app>
# What the learner wants to learn: ${inert(topic.title)}
${topic.goal ? `What they want to be able to do with it: ${inert(topic.goal)}\n` : ""}${topic.background ? `What they bring: ${inert(topic.background)}\n` : ""}${facts.language ? `Language of the plan: ${inert(facts.language)}\n` : ""}Depth: every skill to level ${topic.target} (${LEVELS[topic.target]}).
${topic.hours_week ? `Time: about ${topic.hours_week} hours a week.\n` : ""}${topic.until ? `They want to be there by ${topic.until}. Plan what the goal needs, and say in the summary if the time is too short for it.\n` : ""}Today: ${new Date().toISOString().slice(0, 10)}.
${part("Your questions and their answers", list((facts.answers ?? []).map((x) => `${inert(x.question)}\n  ${inert(x.answer)}`)))}${
      part("About this learner", list(learnerLines(db).map(inert)))}${
      part(books.length > 1 ? "The books they want to learn as a whole. The plan follows them (see “Learning a book”)" : "The book they want to learn as a whole. The plan follows it (see “Learning a book”)", books.map((s) => inert(this.#book(s))).join("\n\n"))}${
      part(books.length ? "The rest of their library" : "Their library", list(sources.map(inert)))}${part("Books you or the tutor asked for", booksText(db, topic.id))}${
      part("The plan so far", unitsOf(db, topic.id).length ? `${facts.hours ? `Your estimate was ${facts.hours} hours, based on: ${facts.basis}\n` : ""}${planText(db, topic)}` : "")}${
      part("What they have shown", list(shown.slice(0, 250)))}${part("Open misconceptions", list(wrong))}${part("Journals of units", list(journals))}${part("Handoffs of the last sessions", list(past))}
</app>`;
  }
}

/** A PDF with more words than this has chapters, even when the app can't see them. */
const UNSEEN = 15_000;
const coversOf = (u?: Row) => JSON.parse(u?.covers ?? "[]") as Covered[];
const about = (words: number) => (words < 1000 ? Math.max(100, Math.round(words / 100) * 100) : Math.round(words / 1000) * 1000).toLocaleString("en");

class Halt extends Error {
  kind: string;
  constructor(kind: string, message: string) { super(message); this.kind = kind; }
}
export type PlanJob = ReturnType<Planner["view"]>;
