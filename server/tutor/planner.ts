import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { App, Choice } from "../app.ts";
import { ROOT } from "../config.ts";
import type { Row } from "../db.ts";
import type { AgentProcess } from "../providers/index.ts";
import { hoursInAll, questionsFor, tooCoarse, tooLarge, UNIT_HOURS, unitsFor } from "../../shared/plan.ts";
import { LEVELS } from "../../shared/rules.ts";
import { ok, Refused, type Tool, type ToolResult } from "../tools.ts";
import { inert } from "./brief.ts";
import { concrete, factsOf, planText, saveOutline, saveUnit, setFacts, sizeOf, unitNow, unitText, type NewStage, type NewUnit } from "./plan.ts";
import { skillsOf, stagesOf, unitsOf } from "./state.ts";
import { LOOK_AT_PLAN, TUTOR_TOOLS, WRITE_UNIT, type Turn } from "./tools.ts";
import type { Tutor } from "./tutor.ts";

const TOOLS: Tool[] = [
  {
    name: "ask_learner",
    description: "Ask the learner before you plan. Only once, only at the start, only what changes the plan. It ends your turn.",
    input: z.object({
      questions: z.array(z.object({
        question: z.string().min(8).max(300),
        options: z.array(z.string().max(80)).max(5).default([]).describe("Likely answers to pick from. They can always write their own."),
      })).min(1).max(4),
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
        units: z.array(z.object({ id: z.number().int().optional(), title: z.string().min(2).max(140), aim: z.string().min(10).max(400).describe("What it is for and how far it goes") })).min(1),
      })).min(1),
    }),
  },
  WRITE_UNIT,
  LOOK_AT_PLAN,
  ...TUTOR_TOOLS.filter((t) => ["search_library", "read_source"].includes(t.name)),
];

/** So many units are written out at first. The others follow when the learner gets closer to them. */
const WRITE_AT_FIRST = 60;
/** The planner writes more when fewer units than this are ready ahead of the learner. */
const AHEAD = 4;
const WRITE_LATER = 12;
const AT_ONCE = 3;
/** Up to so many hours a plan is one stage. */
const ONE_STAGE = 15;

interface Job { busy: boolean; status: string; problem: string; reason: string; agent?: AgentProcess; stopped: boolean }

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
    const { busy = false, status = "", problem = "", reason = "" } = this.#jobs.get(topicId) ?? {};
    return { busy, status, problem, reason };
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

  answer(topicId: number, answers: string[]) {
    const { db } = this.app, topic = this.#topic(topicId), asked = factsOf(topic).questions ?? [];
    if (topic.plan_state !== "asking") throw new Refused("The planner isn't waiting for answers.");
    setFacts(db, topicId, { answers: asked.map((q, i) => ({ question: q.question, answer: String(answers[i] ?? "").trim().slice(0, 4000) || "(no answer)" })) });
    this.start(topicId);
  }

  /** Begins, goes on where it stopped, or changes a plan when there is a wish. */
  start(topicId: number, o: { wish?: string; choice?: Choice | null } = {}) {
    const { db } = this.app, topic = this.#topic(topicId);
    if (this.busy(topicId)) throw new Refused("The planner is already at work.");
    if (o.choice !== undefined) setFacts(db, topicId, { choice: o.choice });
    if (o.wish !== undefined) setFacts(db, topicId, { wish: o.wish.trim() || "Look the plan over.", checked: false, coarse: 0 });
    // A topic that was learned without a plan goes on while the plan is made.
    const running = topic.plan_state === "none" && !!db.get("SELECT 1 FROM checks WHERE topic_id=?", topicId);
    db.update("topics", topicId, { plan_state: "drafting", ...(running ? { plan_ok: 1 } : {}) });
    void this.#work(topicId, Math.max(0, this.#at(topicId)) + WRITE_AT_FIRST);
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
    const { db } = this.app, job: Job = { busy: true, status: "Starting", problem: "", reason: "", stopped: false };
    this.#jobs.set(topicId, job);
    const topic = () => this.#topic(topicId), changed = () => { this.app.topicChanged(topicId); this.app.emit({ type: "topics" }); };
    const show = (status: string) => { if (!job.stopped && job.status !== status) { job.status = status; this.app.emit({ type: "plan", topicId, plan: this.view(topicId) }); } };
    db.event("plan", topicId, factsOf(topic()).wish ?? "");
    changed();

    const unwritten = () => unitsOf(db, topicId).slice(0, end).filter((u) => u.state === "later");
    let stage = "Thinking about the goal";
    const say = async (text: string) => {
      if (job.stopped) throw new Halt("stopped", "");
      let opening = "";
      if (!job.agent?.alive) {
        opening = `${this.brief(topic())}\n\n`;
        job.agent = await this.app.agent({
          choice: this.choice(topic()), access: "research", system: readFileSync(join(ROOT, "prompts", "planner.md"), "utf8"),
          grant: { tools: TOOLS, call: (tool, a) => { const t = topic(); const r = this.#call(t, tool, a); changed(); return Promise.resolve(r); } },
        });
      }
      show(stage);
      const r = await job.agent.turn({ text: opening + text }, (e) => {
        if (e.type === "tool" && e.state === "running" && /search|fetch/i.test(e.name) && !/library/i.test(e.name) && e.detail) show(`${/fetch/i.test(e.name) ? "Reading" : "Searching"}: ${e.detail}`);
        else if (e.type === "tool" && e.state !== "running") show(stage);
      });
      if (job.stopped) throw new Halt("stopped", "");
      if (!r.ok) throw new Halt(r.kind, r.message);
    };

    try {
      const facts = factsOf(topic());
      if (facts.wish) {
        stage = "Changing the plan";
        await say(`<app>\nThe plan is to be revised. The reason: ${inert(facts.wish)}\n${facts.notes?.length ? `The tutor noted:\n${facts.notes.map((n) => `- ${inert(n)}`).join("\n")}\n` : ""}Read the units that matter with look_at_plan. Change the outline with set_outline if stages or units change, and the skills with write_unit. New units get their skills in the next turn.\n</app>`);
        setFacts(db, topicId, { wish: undefined, notes: [] });
      } else if (!stagesOf(db, topicId).length) {
        const done = () => topic().plan_state === "asking" || stagesOf(db, topicId).length > 0;
        await say(`<app>\n${facts.answers ? "The learner has answered your questions. " : "Begin with the scope: ask the learner first if you have to. "}Otherwise research and set the outline, all the way to the goal.\n</app>`);
        if (!done()) await say("<app>\nThere is no outline yet. Call set_outline now.\n</app>");
        if (!done()) throw new Halt("error", "The planner ended without an outline.");
        if (topic().plan_state === "asking") return;
      }

      const write = async () => {
        for (let idle = 0, open = unwritten(); open.length; open = unwritten()) {
          const batch = open.filter((u) => u.stage_id === open[0].stage_id).slice(0, AT_ONCE), all = unitsOf(db, topicId);
          stage = `Writing unit ${all.findIndex((u) => u.id === open[0].id) + 1} of ${all.length}: ${open[0].title}`;
          await say(`<app>\nWrite these units now, with one write_unit call each:\n${batch.map((u) => `- unit ${u.id} "${u.title}": ${u.aim}`).join("\n")}\nTake as many skills and steps as each really needs.${factsOf(topic()).language ? ` Write in this language: ${inert(factsOf(topic()).language!)}.` : ""}\n</app>`);
          const left = batch.filter((b) => unwritten().some((u) => u.id === b.id)).length;
          if (left < batch.length) idle = 0;
          else if (++idle > 1) throw new Halt("error", "The planner stopped writing before the plan was complete.");
        }
      };
      await write();

      for (let round = 0; !factsOf(topic()).checked; round++) {
        stage = "Checking the whole plan";
        const size = this.#size(topic());
        await say(`<app>\nThe plan as it stands:\n${this.#titles(topic())}\n\n${size.text}\n\nNow check it as a strict colleague would, against the goal and against the courses and books you compared. Look for gaps, missing foundations, skills that are really several, repetitions and a wrong order, and repair them with set_outline and write_unit.${topic().plan_ok ? " The learner has already begun: leave the unit they are in as it is." : ""} If it holds, change nothing.\n</app>`);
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
      job.agent?.close();
      Object.assign(job, { busy: false, status: "", agent: undefined });
      if (db.get("SELECT 1 FROM topics WHERE id=?", topicId)) changed();
    }
  }

  #call(topic: Row, tool: Tool, a: any): ToolResult | Promise<ToolResult> {
    const { db } = this.app;
    switch (tool.name) {
      case "ask_learner": {
        if (factsOf(topic).answers || stagesOf(db, topic.id).length) throw new Refused("You have asked already, or the outline stands. Decide for yourself now.");
        setFacts(db, topic.id, { questions: a.questions });
        db.update("topics", topic.id, { plan_state: "asking" });
        return ok("The learner sees your questions. End your turn now without another word; you get the answers when you go on.");
      }
      case "set_outline": {
        if (topic.plan_state === "asking") throw new Refused("You have asked the learner. End your turn and wait for the answers.");
        const n = (a.stages as NewStage[]).flatMap((s) => s.units).length, fit = unitsFor(a.hours);
        if (n > fit.most) throw new Refused(`${n} units for ${a.hours} hours: that is too much for this goal. A unit is at least ${UNIT_HOURS.least} hours of work, so there is room for ${fit.most === 1 ? "one" : `at most ${fit.most}`}. Keep the estimate. Stay with what the goal asks for, leave out neighbouring topics, and join units.`);
        if (n < fit.least) throw new Refused(`${n} units for ${a.hours} hours: each would take ${Math.round(a.hours / n)} hours and hide whole chapters. It takes at least ${fit.least} units, better more. Split them until each is one coherent piece of a few days to a few weeks. Lower the estimate only if it was wrong.`);
        if (a.stages.length > 1 && a.hours <= ONE_STAGE) throw new Refused(`For ${a.hours} hours one stage is enough: every stage ends with a checkpoint. Put the units into one.`);
        this.tutor.changed(topic.id, () => saveOutline(db, topic.id, a.stages as NewStage[], "agent"));
        setFacts(db, topic.id, { language: a.language, summary: a.summary, hours: a.hours, basis: a.basis });
        return ok(`Saved.\n${planText(db, this.#topic(topic.id))}\nEnd your turn. The app tells you which units to write.`);
      }
      case "write_unit": {
        concrete(a.skills);
        this.tutor.changed(topic.id, () => saveUnit(db, topic.id, a.unit, a as NewUnit & { skills: [] }, "agent"));
        return ok(`Saved unit ${a.unit}: ${a.skills.length} skills, ${a.skills.reduce((n: number, s: any) => n + s.steps.length, 0)} steps.`);
      }
      case "look_at_plan": {
        const u = a.unit ? unitsOf(db, topic.id).find((x) => x.id === a.unit) : undefined;
        if (a.unit && !u) throw new Refused(`There is no unit ${a.unit}.`);
        return ok(u ? unitText(db, topic, u) : planText(db, topic));
      }
      default: return (this.tutor.tools as any)[tool.name]({} as Turn, a, topic);
    }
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
    const sources = db.all("SELECT id, kind, title, words, outline FROM sources WHERE topic_id=? AND state='ready' ORDER BY id LIMIT 20", topic.id).map((s) => {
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
${topic.hours_week ? `Time: about ${topic.hours_week} hours a week.\n` : ""}Today: ${new Date().toISOString().slice(0, 10)}.
${part("Your questions and their answers", list((facts.answers ?? []).map((x) => `${inert(x.question)}\n  ${inert(x.answer)}`)))}${
      part("About this learner", list(db.all("SELECT text FROM profile ORDER BY id DESC LIMIT 25").reverse().map((p) => inert(p.text))))}${
      part("Their library", list(sources.map(inert)))}${
      part("The plan so far", unitsOf(db, topic.id).length ? `${facts.hours ? `Your estimate was ${facts.hours} hours, based on: ${facts.basis}\n` : ""}${planText(db, topic)}` : "")}${
      part("What they have shown", list(shown.slice(0, 250)))}${part("Open misconceptions", list(wrong))}${part("Journals of units", list(journals))}${part("Handoffs of the last sessions", list(past))}
</app>`;
  }
}

class Halt extends Error {
  kind: string;
  constructor(kind: string, message: string) { super(message); this.kind = kind; }
}
export type PlanJob = ReturnType<Planner["view"]>;
