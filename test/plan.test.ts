import "./helpers.ts";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Stage, type Script } from "./stage.ts";
import { questionsFor, questionsLeft, sample, tooCoarse, tooLarge, unitsFor, vague, weeksLeft } from "../shared/plan.ts";
import { LADDER, missing, supported, type Check, type Kind } from "../shared/rules.ts";

const { Db } = await import("../server/db.ts");
const { Tutor } = await import("../server/tutor/tutor.ts");
const { Planner } = await import("../server/tutor/planner.ts");
const { topicView } = await import("../server/view.ts");
const { concrete, factsOf, saveOutline, saveUnit } = await import("../server/tutor/plan.ts");
const { brief } = await import("../server/tutor/brief.ts");

let app: Stage, tutor: InstanceType<typeof Tutor>, planner: InstanceType<typeof Planner>, id: number;
const topic = () => app.db.get("SELECT * FROM topics WHERE id=?", id)!;
const view = () => topicView(app, tutor, planner, id)!;
const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await new Promise((r) => setTimeout(r, 2)); await new Promise((r) => setTimeout(r, 5)); };
const settled = async () => { await until(() => !planner.busy(id) && !tutor.live(id).busy); if (app.broken) throw app.broken; };
const act = async (a: Parameters<typeof tutor.act>[1], ...scripts: Script[]) => { app.scripts.push(...scripts); tutor.act(id, a); await settled(); assert.equal(app.scripts.length, 0, "every script has run"); };

beforeEach(() => {
  app = new Stage(new Db(":memory:"));
  tutor = new Tutor(app);
  planner = new Planner(app, tutor);
  id = tutor.create({ title: "Counterpoint", goal: "write a fugue", plan: true, hoursWeek: 5, target: 4 });
});

const outline = (stages: number, units: number, hours = 4 * stages * units) => ({
  language: "English", summary: "First single lines, then two voices, then the fugue.", hours, basis: "Fux, and two conservatory syllabi",
  stages: Array.from({ length: stages }, (_, s) => ({ title: `Stage ${s + 1}`, outcome: `Writes piece ${s + 1} without help`, units: Array.from({ length: units }, (_, u) => ({ title: `Unit ${s + 1}.${u + 1}`, aim: "What it is for, in a few words" })) })),
});
const skills = (unit: string, n = 2, steps = 2) => Array.from({ length: n }, (_, i) => ({ title: `Write line ${i + 1} of ${unit}`, description: "Writes it without an instrument and names every mistake.", steps: Array.from({ length: steps }, (_, k) => `Find out what step ${k + 1} does to ${unit}, ${i + 1}`) }));
/** Writes whatever units it is asked for. */
const writes: Script = async ({ text, use }) => {
  const asked = [...text.matchAll(/^- unit (\d+) "([^"]+)"/gm)];
  assert.ok(asked.length > 0 && asked.length <= 3, "asked for one to three units");
  for (const [, unit, title] of asked) assert.match(await use("write_unit", { unit: Number(unit), skills: skills(title) }), /^Saved unit/);
};
const outlines = (o: object): Script => async ({ use }) => { assert.match(await use("set_outline", o), /^Saved/); };
const holds: Script = async ({ text }) => { assert.match(text, /The plan as it stands:[\s\S]*Its numbers:/); };
/** A finished plan the learner has agreed to and been placed in. */
async function planned(stages: number, units: number) {
  app.scripts.push(outlines(outline(stages, units)), ...Array.from({ length: stages * Math.ceil(units / 3) }, () => writes), holds);
  planner.start(id);
  await settled();
  assert.equal(topic().plan_state, "ready");
}
async function learning(stages: number, units: number) {
  await planned(stages, units);
  app.db.update("topics", id, { plan_ok: 1 });
  app.db.insert("sessions", { topic_id: id, mode: "learn", state: "open", started_at: new Date().toISOString() });
}

// ── Rules ─────────────────────────────────────────────────────────────────

test("a skill stays below level 4 until all of its steps were shown", () => {
  const right = (answerId: number, kind: Kind): Check => ({ answerId, verdict: "correct", kind, aided: false, openBook: false });
  const good = [right(1, "apply"), right(2, "why"), right(3, "predict"), right(4, "recall")];
  assert.equal(supported(good), 4);
  assert.equal(supported(good, 1), 3);
  assert.ok(missing(3, good, 2).includes("2 steps not shown yet"), missing(3, good, 2).join());
  assert.ok(!missing(3, good, 0).some((m) => /step/.test(m)));
});

test("the size of a plan follows from its skills and steps", () => {
  assert.ok(questionsFor(6, 4) > questionsFor(3, 4) && questionsFor(3, 5) > questionsFor(3, 4));
  assert.equal(questionsLeft({ steps: 4, stepsLeft: 0, level: 4, held: true }, 4), 0);
  assert.ok(questionsLeft({ steps: 4, stepsLeft: 1, level: 3, held: false }, 4) < questionsFor(4, 4));
  assert.ok(tooCoarse(100, 500), "a hundred questions don't make five hundred hours");
  assert.ok(!tooCoarse(3000, 500) && !tooLarge(3000, 500));
  assert.ok(tooLarge(3000, 20));
  assert.deepEqual([unitsFor(1), unitsFor(12), unitsFor(1900)], [{ least: 1, most: 1 }, { least: 1, most: 4 }, { least: 48, most: 633 }]);
  assert.equal(weeksLeft({ questions: 100, hours: 20, answers28: 0, days: 0, hoursWeek: null }), null);
  assert.deepEqual(weeksLeft({ questions: 100, hours: 20, answers28: 100, days: 60, hoursWeek: 1 }), { weeks: 4, by: "pace" });
  assert.equal(weeksLeft({ questions: 100, hours: 20, answers28: 3, days: 2, hoursWeek: 2 })!.weeks, 10);
});

test("a checkpoint of a large stage takes something from every unit", () => {
  const all = Array.from({ length: 40 }, (_, i) => ({ id: i, unitId: i % 8, lastShown: null }));
  const some = sample(all, 16);
  assert.equal(some.length, 16);
  assert.equal(new Set(some.map((s) => s.unitId)).size, 8);
  assert.equal(sample(all.slice(0, 5), 16).length, 5);
});

test("skills that nobody could see or that hide too much are sent back", () => {
  assert.ok(vague("Understand the circle of fifths") && vague("Basics of harmony") && !vague("Explain why fifths may not move in parallel"));
  const [s] = skills("x");
  assert.throws(() => concrete([{ ...s, title: "Know the modes" }]), /can't be seen/);
  assert.throws(() => concrete([{ ...s, description: "Modes" }]), /description/);
  assert.throws(() => concrete([{ ...s, steps: ["One"] }]), /one step/);
  assert.throws(() => concrete([{ ...s, steps: skills("x", 1, 10)[0].steps }]), /split it/);
  assert.throws(() => concrete(skills("x", 13)), /too many/);
  concrete(skills("x", 12, 9));
});

// ── Making it ─────────────────────────────────────────────────────────────

test("whoever wants to be asked thoroughly is asked in rounds, until they say it is enough", async () => {
  const asks = (n: number, more: object = {}): Script => async ({ use }) => { await use("ask_learner", { questions: Array.from({ length: n }, (_, i) => ({ question: `What about part ${i + 1}?`, kind: "text", ...more })) }); };
  app.scripts.push(async ({ use, text }) => {
    assert.match(text, /asked thoroughly[\s\S]*up to 8 questions at once, and you have 5 rounds left/);
    assert.match(await use("ask_learner", { questions: [{ question: "Which of these?", kind: "many", options: ["One"] }] }), /REFUSED.*nothing to pick from/);
    await asks(8)({ use, text, say: () => {} });
  });
  planner.start(id, { asking: "thorough" });
  await settled();
  assert.deepEqual([view().planner.questions.length, view().planner.questions[0].kind, view().planner.round], [8, "text", 1]);
  app.scripts.push(async (o) => { assert.match(o.text, /4 rounds left/); assert.match(o.text, /What about part 1\?\n  Bach/); await asks(2)(o); });
  planner.answer(id, ["Bach"]);
  await settled();
  app.scripts.push(async ({ text, use }) => {
    assert.match(text, /said that this is enough/);
    assert.match(await use("ask_learner", { questions: [{ question: "Just one more?", kind: "text" }] }), /REFUSED.*asked enough/);
    await use("set_outline", outline(1, 1));
  }, writes, holds);
  planner.answer(id, [], "enough");
  await settled();
  assert.equal(topic().plan_state, "ready");
});

test("whoever wants more questions than were foreseen gets another round", async () => {
  app.scripts.push(async ({ use, text }) => { assert.match(text, /up to 4 questions at once, and you have 1 round left/); await use("ask_learner", { questions: [{ question: "Do you read music?", options: ["Yes", "No"] }] }); });
  planner.start(id, { asking: "little" });
  await settled();
  app.scripts.push(async ({ use, text }) => { assert.match(text, /want you to ask more[\s\S]*1 round left/); await use("ask_learner", { questions: [{ question: "Where do you compose?", kind: "text" }] }); });
  planner.answer(id, ["Yes"], "more");
  await settled();
  assert.equal(view().plan.state, "asking");
  assert.equal(view().planner.round, 2);
});

test("a planner whose account gives out is followed by another one, and what is written stays", async () => {
  app.sign("claude", [{ id: "claude-opus-5-6" }]);
  app.sign("codex", [{ id: "gpt-6.2-sol" }]);
  app.scripts.push(outlines(outline(1, 6)), async (o) => { const [u] = [...o.text.matchAll(/^- unit (\d+) "([^"]+)"/gm)]; await o.use("write_unit", { unit: Number(u[1]), skills: skills(u[2]) }); app.fail = { kind: "limit", message: "You've hit your limit" }; }, async (o) => {
    assert.match(o.text, /# What the learner wants to learn: Counterpoint/, "the next one starts from the brief");
    await writes(o);
  }, writes, holds);
  planner.start(id);
  await settled();
  assert.equal(view().planner.problem, "");
  assert.equal(topic().plan_state, "ready");
  assert.equal(new Set(app.chosen.map((c) => c.accountId)).size, 2);
  assert.equal(app.db.get("SELECT count(*) n FROM units WHERE state='later'")!.n, 0);
});

test("the planner asks, outlines, writes every unit and checks; then the learner agrees", async () => {
  app.scripts.push(async ({ use, text }) => {
    assert.match(text, /Counterpoint[\s\S]*write a fugue[\s\S]*5 hours a week/);
    await use("ask_learner", { questions: [{ question: "Do you read music?", options: ["Yes", "No"] }] });
    assert.match(await use("set_outline", outline(1, 1)), /REFUSED.*wait for the answers/);
  });
  planner.start(id);
  await settled();
  assert.equal(view().plan.state, "asking");
  assert.equal(view().planner.questions[0].question, "Do you read music?");
  assert.throws(() => tutor.act(id, { type: "go" }), /plan/i);

  app.scripts.push(
    async ({ use, text }) => {
      assert.match(text, /Do you read music\?[\s\S]*A little/, "the answers are in the brief");
      assert.match(await use("ask_learner", { questions: [{ question: "And something else?" }] }), /REFUSED/);
      await outlines(outline(2, 4))({ use, text, say: () => {} });
    },
    writes, writes, writes, writes, holds);
  planner.answer(id, ["A little"]);
  await settled();
  const v = view();
  assert.deepEqual([v.plan.state, v.plan.ok, v.stages.length, v.units.length, v.skillList.length], ["ready", false, 2, 8, 16]);
  assert.equal(v.skillList[0].steps.length, 2);
  assert.ok(app.heard.some((t) => /Write in this language: English/.test(t)));

  app.scripts.push(async ({ text, use }) => {
    assert.match(text, /agreed to the learning plan/);
    assert.match(await use("set_skill_map", { units: [{ title: "Other", skills: [{ title: "Something" }] }] }), /REFUSED/);
    await use("ask_question", { skills: [v.skillList[4].id], kind: "apply", question: "Which note comes next?" });
  });
  tutor.agree(id);
  await settled();
  assert.equal(view().session?.mode, "diagnostic");
});

test("work that was cut off goes on with the next unwritten unit", async () => {
  app.scripts.push(outlines(outline(1, 5)), async (o) => { await writes(o); app.fail = { kind: "limit", message: "The plan limit is reached." }; });
  planner.start(id);
  await settled();
  assert.equal(view().plan.state, "drafting");
  assert.deepEqual([view().planner.busy, view().planner.reason], [false, "limit"]);
  assert.equal(view().skillList.length, 6, "what was written stays");
  app.scripts.push(async (o) => {
    assert.match(o.text, /The plan so far[\s\S]*Unit 1\.1/, "a new conversation starts from the database");
    assert.doesNotMatch(o.text, /^- unit \d+ "Unit 1\.1"/m);
    await writes(o);
  }, holds);
  planner.start(id);
  await settled();
  assert.equal(view().plan.state, "ready");
  assert.equal(view().skillList.length, 10);
});

test("a plan far too coarse for its own estimate has to be deepened", async () => {
  app.scripts.push(async (o) => {
    assert.match(await o.use("set_outline", outline(1, 2, 400)), /REFUSED.*at least 10 units/);
    assert.match(await o.use("set_outline", outline(1, 9, 5)), /REFUSED.*room for one/);
    assert.match(await o.use("set_outline", outline(3, 1, 12)), /REFUSED.*one stage is enough/);
    await outlines(outline(1, 3, 100))(o);
  }, writes,
    async ({ text, use }) => {
      assert.match(text, /far too coarse/);
      const more = outline(1, 5, 60);
      assert.match(await use("set_outline", more), /^Saved/);
    }, writes,
    async ({ text }) => { assert.match(text, /5 units/); });
  planner.start(id);
  await settled();
  assert.equal(view().plan.state, "ready");
  assert.equal(view().units.length, 5);
});

test("of a very long plan the far end is written when the learner gets closer", async () => {
  app.scripts.push(outlines(outline(1, 75, 300)), ...Array.from({ length: 20 }, () => writes), holds);
  planner.start(id);
  await settled();
  const later = () => view().units.filter((u) => u.later).length;
  assert.equal(later(), 15);
  assert.equal(view().size!.hours, 300);
  assert.equal(view().size!.questions, Math.round((view().skillList.length * questionsFor(2, 4) * 75) / 60), "unwritten units count too");
  app.db.update("topics", id, { plan_ok: 1 });
  planner.keepAhead(id);
  assert.equal(planner.busy(id), false, "still far away");
  app.db.update("topics", id, { focus_skill: view().skillList.at(-3)!.id });
  app.scripts.push(...Array.from({ length: 4 }, () => writes));
  planner.keepAhead(id);
  await settled();
  assert.equal(later(), 3);
});

test("a revision keeps what the learner has worked on", async () => {
  await learning(1, 3);
  const [first] = view().skillList, [a, b, c] = view().units;
  await act({ type: "go" }, async ({ use }) => { await use("ask_question", { skills: [first.id], kind: "apply", question: "What comes next?" }); });
  await act({ type: "answer", text: "a third" }, async ({ use }) => { await use("grade_answer", { grades: [{ skill: first.id, verdict: "correct", quote: "a third" }] }); });
  app.scripts.push(async ({ text, use }) => {
    assert.match(text, /to be revised[\s\S]*more Bach/);
    const without = { ...outline(1, 1, 12), stages: [{ title: "Stage 1", outcome: "Writes piece 1 without help", units: [{ id: b.id, title: b.title, aim: b.aim + "x" }] }] };
    assert.match(await use("set_outline", without), /REFUSED.*already worked on unit/);
    assert.match(await use("write_unit", { unit: a.id, skills: skills("other things") }), /REFUSED.*Keep it/);
    without.stages[0].units.unshift({ id: a.id, title: "Unit one", aim: a.aim + "x" });
    assert.match(await use("set_outline", without), /^Saved/);
  }, holds);
  planner.start(id, { wish: "more Bach" });
  await settled();
  const v = view();
  assert.deepEqual(v.units.map((u) => u.title), ["Unit one", b.title]);
  assert.ok(!v.units.some((u) => u.id === c.id));
  assert.equal(v.skillList[0].level, first.level + 1);
  assert.equal(factsOf(topic()).wish, undefined);
});

test("a skill that is moved or renamed by hand keeps its history, and so do its steps", () => {
  saveOutline(app.db, id, outline(1, 1).stages, "learner");
  const unit = view().units[0].id;
  saveUnit(app.db, id, unit, { skills: skills("it") }, "learner");
  const s = view().skillList[0];
  app.db.run("UPDATE steps SET shown_at='2026-01-01' WHERE id=?", s.steps[0].id);
  saveUnit(app.db, id, unit, { skills: [{ id: s.id, title: "Another name", description: s.description, steps: ["New first step", s.steps[0].title] }] }, "learner");
  const after = view().skillList;
  assert.equal(after.length, 1);
  assert.deepEqual([after[0].id, after[0].title, after[0].steps.map((x) => x.shown)], [s.id, "Another name", [false, true]]);
});

// ── Learning with it ──────────────────────────────────────────────────────

test("one answer can show several steps, but only of the skill it was about", async () => {
  await learning(1, 2);
  const [one, two] = view().skillList;
  await act({ type: "go" }, async ({ use }) => {
    assert.match(await use("ask_question", { skills: [one.id], step: two.steps[0].id, kind: "apply", question: "What comes next?" }), /REFUSED.*isn't part of skill/);
    await use("ask_question", { skills: [one.id], step: one.steps[0].id, kind: "apply", question: "What comes next?" });
  });
  assert.deepEqual(view().question?.step, { title: one.steps[0].title, n: 1, of: 2 });
  await act({ type: "answer", text: "a third, since fifths would be parallel" }, async ({ use }) => {
    const r = await use("grade_answer", { grades: [{ skill: one.id, verdict: "correct", quote: "a third", steps: [one.steps[1].id] }] });
    assert.doesNotMatch(r, /^REFUSED/);
  });
  assert.deepEqual(view().skillList[0].steps.map((s) => s.shown), [true, true]);
  assert.deepEqual(view().skillList[1].steps.map((s) => s.shown), [false, false]);
});

test("a skill the tutor was never shown can't be guessed by its number", async () => {
  await learning(3, 3);
  const far = view().skillList.at(-1)!;
  await act({ type: "go" }, async ({ text, use }) => {
    assert.ok(!text.includes(far.title));
    assert.match(await use("ask_question", { skills: [far.id], kind: "apply", question: "What comes next?" }), new RegExp(`REFUSED You haven't looked at skill ${far.id} "${far.title}"`));
    assert.match(await use("ask_question", { skills: [far.id], kind: "apply", question: "What comes next?" }), /on the learner's screen/, "asked again, it is meant");
  });
});

test("the learner can jump to a unit and be tested on it", async () => {
  await learning(2, 2);
  const u = view().units[2];
  await act({ type: "unit", unitId: u.id, test: true }, async ({ text, use }) => {
    assert.match(text, /already know this unit[\s\S]*Unit 2\.1/);
    await use("ask_question", { skills: view().skillList.filter((s) => s.unitId === u.id).map((s) => s.id), kind: "apply", question: "Write both lines." });
  });
  assert.equal(view().unitNow, u.id);
});

test("a stage is passed through its checkpoint, and the final assessment waits for every stage", async () => {
  await learning(2, 2);
  const stage = view().stages[0], mine = view().skillList.slice(0, 4);
  assert.throws(() => tutor.act(id, { type: "start", mode: "assessment", stage: stage.id }), /./, "not before the skills are there");
  for (const s of mine) app.db.update("skills", s.id, { level: 4, held: 1, step: 2, due_at: new Date(Date.now() + 9 * 86400_000).toISOString() });
  for (const s of mine) app.db.run("UPDATE steps SET shown_at='2026-01-01' WHERE skill_id=?", s.id);
  assert.ok(view().stages[0].checkpoint.ready);
  assert.ok(!view().readiness.ready);
  await act({ type: "start", mode: "assessment", stage: stage.id }, async ({ text, use }) => {
    assert.match(text, /checkpoint of stage "Stage 1"[\s\S]*Writes piece 1/);
    assert.match(await use("ask_question", { skills: [view().skillList[5].id], kind: "apply", question: "Something from later?" }), /REFUSED/);
    await use("ask_question", { skills: mine.map((s) => s.id), kind: "apply", question: "Write the whole piece." });
  });
  await act({ type: "answer", text: "here is the piece" }, async ({ use }) => {
    await use("grade_answer", { grades: mine.map((s) => ({ skill: s.id, verdict: "correct", quote: "here is the piece" })) });
    assert.match(await use("finish_assessment", { summary: "The piece holds together and the lines are independent." }), /^Passed/);
  });
  const v = view();
  assert.ok(v.stages[0].passed && !v.stages[1].passed);
  assert.equal(v.unitNow, v.units[2].id, "on to the next stage");
  assert.notEqual(v.state, "mastered");
  assert.deepEqual(v.readiness.left, ["1 stage to pass first"]);
});

test("the brief of a plan with hundreds of skills stays short and has the current unit in full", async () => {
  saveOutline(app.db, id, outline(8, 8).stages, "learner");
  for (const u of view().units) saveUnit(app.db, id, u.id, { skills: skills(u.title, 5, 5) }, "learner");
  app.db.update("topics", id, { plan_ok: 1, plan_state: "ready" });
  const all = view().skillList, here = all[200];
  app.db.update("topics", id, { focus_skill: here.id });
  for (const s of all.slice(0, 120)) app.db.update("skills", s.id, { level: 4, held: 1, step: LADDER.length - 1, due_at: "2026-01-01T00:00:00.000Z" });
  app.db.insert("sessions", { topic_id: id, mode: "learn", state: "open", started_at: new Date().toISOString() });
  const of = (mode: string) => brief(app.db, topic(), { ...app.db.get("SELECT * FROM sessions WHERE topic_id=? AND mode='learn'", id)!, mode }), text = of("learn");
  assert.equal(all.length, 320);
  assert.ok(text.length < 16_000, `${text.length} characters`);
  for (const s of here.steps) assert.ok(text.includes(s.title));
  assert.match(text, /\[here\]/);
  assert.ok(!text.includes(all.at(-1)!.title) && of("diagnostic").includes(`skill ${all.at(-1)!.id} "${all.at(-1)!.title}"`), "the diagnostic can ask about anything");
  assert.match(text, /Passed over and not shown yet/);
});
