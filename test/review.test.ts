import "./helpers.ts";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Stage, type Script } from "./stage.ts";

const { Db } = await import("../server/db.ts");
const { Tutor } = await import("../server/tutor/tutor.ts");
const { Planner } = await import("../server/tutor/planner.ts");
const { topicView } = await import("../server/view.ts");
const { factsOf, saveOutline, saveUnit, setFacts } = await import("../server/tutor/plan.ts");
const { pasted, store } = await import("../server/sources/library.ts");

let app: Stage, tutor: InstanceType<typeof Tutor>, planner: InstanceType<typeof Planner>, id: number, chat: number, units: number[], stages: number[];
const view = (c = 0) => topicView(app, tutor, planner, id, c)!;
const facts = () => factsOf(app.db.get("SELECT * FROM topics WHERE id=?", id)!);
const settled = async () => { for (let i = 0; i < 400 && (planner.busy(id) || tutor.busyIn(id)); i++) await new Promise((r) => setTimeout(r, 2)); await new Promise((r) => setTimeout(r, 5)); if (app.broken) throw app.broken; };
const says = async (text: string, script: Script) => { app.scripts.push(script); tutor.act(id, { type: "answer", text }, chat); await settled(); assert.equal(app.scripts.length, 0); };
const decide = async (change: number, yes: boolean, ...scripts: Script[]) => { app.scripts.push(...scripts); planner.decide(id, change, yes); await settled(); assert.equal(app.scripts.length, 0); };
/** Everything the plan holds, except for these units. */
const plan = (...but: number[]) => JSON.stringify([app.db.all("SELECT id, title, aim, state, reading FROM units WHERE topic_id=? ORDER BY id", id), app.db.all("SELECT * FROM skills WHERE topic_id=? ORDER BY id", id).map((s) => ({ ...s, id: undefined, s: s.id })), app.db.all("SELECT x.*, s.unit_id FROM steps x JOIN skills s ON s.id=x.skill_id WHERE x.topic_id=? ORDER BY x.id", id)].map((rows) => rows.filter((r) => !but.includes(r.unit_id ?? r.id))));
const skills = (of: string) => [1, 2].map((n) => ({ title: `Write line ${n} of ${of}`, description: "Writes it without an instrument and names every mistake.", steps: [`Find out what comes first in ${of}, ${n}`, `Find out what follows in ${of}, ${n}`] }));
const change = (changes: object[], more: object = {}) => ({ title: "One change of the plan", why: "It closes a gap that your goal would run into.", hours: 5, changes, ...more });
const proposes = (...args: Parameters<typeof change>): Script => async ({ use, say }) => { assert.match(await use("propose_change", change(...args)), /Nothing has changed yet/); say("That would close it."); };
const latest = () => view(chat).changes[0];

beforeEach(() => {
  app = new Stage(new Db(":memory:"));
  tutor = new Tutor(app);
  planner = new Planner(app, tutor);
  id = tutor.create({ title: "Counterpoint", goal: "write a fugue", plan: true, hoursWeek: 5, target: 4 });
  saveOutline(app.db, id, ["Lines", "Voices"].map((s) => ({ title: s, outcome: `Writes ${s} without help`, units: [1, 2, 3].map((n) => ({ title: `${s} ${n}`, aim: "What it is for, in a few words" })) })), "agent");
  units = view().units.map((u) => u.id);
  stages = view().stages.map((s) => s.id);
  units.forEach((u, i) => saveUnit(app.db, id, u, { skills: skills(view().units[i].title).map((s) => ({ ...s, needs: i ? [`Write line 1 of ${view().units[i - 1].title}`] : [] })) }, "agent"));
  setFacts(app.db, id, { hours: 40, checked: true });
  app.db.update("topics", id, { plan_state: "ready" });
  chat = tutor.open(id, { kind: "plan" });
});

test("a plan can be questioned before it is agreed to, and that changes nothing", async () => {
  const was = plan();
  assert.throws(() => tutor.open(id, { kind: "talk" }), /Begin with the lessons/);
  assert.equal(tutor.open(id, { kind: "plan" }), chat, "there is one talk about the plan");
  await says("Why do the lines come first?", async ({ text, use, say }) => {
    for (const u of view().units) assert.ok(text.includes(`unit ${u.id} "${u.title}"`));
    assert.match(text, /Write line 2 of Voices 3 \(2\)/, "all of the plan is in view");
    assert.match(text, /hasn't agreed to the plan yet/);
    for (const tool of ["set_outline", "write_unit", "ask_question", "grade_answer"]) assert.match(await use(tool, {}), /There is no tool/);
    assert.match(await use("look_at_plan", { unit: units[0] }), /Find out what follows in Lines 1, 2/);
    say("Because two voices are two lines.");
  });
  assert.equal(plan(), was);
  assert.equal(app.db.get("SELECT plan_state FROM topics WHERE id=?", id)!.plan_state, "ready");
  assert.equal(view(chat).messages.length, 2);
  assert.equal(view(chat).session!.answers, 0, "it isn't an answer that counts");
  assert.throws(() => tutor.act(id, { type: "unit", unitId: units[0] }, chat), /only about the plan/);
  assert.throws(() => tutor.act(id, { type: "go" }), /The learning plan comes first/);
});

test("a proposal waits, and once it is agreed to exactly that is made", async () => {
  const was = plan();
  await says("Isn't rhythm missing?", proposes([{ do: "add_unit", after: units[1], title: "Rhythm", aim: "Lets two lines move against each other in time" }]));
  assert.equal(plan(), was);
  assert.deepEqual(view(chat).messages.at(-1)!.data.cards[0].lines, [{ what: "New unit “Rhythm”, after “Lines 2”", more: "Lets two lines move against each other in time" }]);
  await decide(latest().id, true, async ({ text, use }) => {
    const rhythm = view().units[2].id;
    assert.match(text, new RegExp(`Unit ${rhythm} "Rhythm" is new`));
    assert.match(await use("set_outline", { language: "English", summary: "Something else altogether now.", hours: 40, basis: "my own opinion", stages: [{ title: "New", outcome: "Everything is different", units: [{ title: "New", aim: "Everything is different" }] }] }), /REFUSED Only unit/);
    assert.match(await use("write_unit", { unit: units[0], skills: skills("something else") }), /REFUSED Only unit/);
    assert.match(await use("write_unit", { unit: rhythm, title: "Another name", skills: skills("rhythm") }), /^Saved/);
  });
  const now = view();
  assert.equal(plan(now.units[2].id), was, "everything else is as it was");
  assert.deepEqual(now.units.map((u) => u.title), ["Lines 1", "Lines 2", "Rhythm", "Lines 3", "Voices 1", "Voices 2", "Voices 3"]);
  assert.equal(now.units[2].later, false);
  assert.equal(now.plan.state, "ready");
  assert.equal(facts().hours, 45);
  assert.equal(latest().state, "made");
  assert.throws(() => planner.decide(id, latest().id, true), /made already/);
  assert.equal(app.heard.length, 2, "nobody checked the whole plan again");
});

test("one unit is worked over by itself, also after it was interrupted", async () => {
  await says("The first unit stays on the surface.", proposes([{ do: "rework_unit", unit: units[0], how: "Add the exceptions that Fux allows" }]));
  const was = plan(units[0]), kept = view().skillList[0];
  planner.decide(id, latest().id, true);
  planner.stop(id);
  await settled();
  assert.equal(view().plan.state, "drafting");
  assert.deepEqual(facts().only, [{ unit: units[0], how: "Add the exceptions that Fux allows", hours: 7 }]);
  app.scripts.length = 0;
  app.scripts.push(async ({ text, use }) => {
    assert.match(text, /Add the exceptions that Fux allows/);
    assert.match(await use("write_unit", { unit: units[0], skills: [{ id: kept.id, ...skills("Lines 1")[0] }, ...skills("the exceptions")] }), /^Saved/);
  });
  planner.start(id);
  await settled();
  assert.equal(plan(units[0]), was);
  assert.equal(view().skillList.filter((s) => s.unitId === units[0]).length, 3);
  assert.equal(view().skillList[0].id, kept.id);
  assert.deepEqual([view().plan.state, facts().only], ["ready", []]);
});

test("small changes are made by the code alone", async () => {
  await says("Give the second stage a better end.", proposes([{ do: "change_stage", stage: stages[1], outcome: "Writes a short fugue and defends it" }, { do: "change_unit", unit: units[5], title: "A fugue of one's own" }, { do: "remove_unit", unit: units[4] }], { hours: -6 }));
  assert.deepEqual(view(chat).messages.at(-1)!.data.cards[0].notes, ["“Voices 3” builds on “Voices 2”, which would then be missing."]);
  await decide(latest().id, true);
  assert.deepEqual(view().units.map((u) => u.title), ["Lines 1", "Lines 2", "Lines 3", "Voices 1", "A fugue of one's own"]);
  assert.equal(view().stages[1].outcome, "Writes a short fugue and defends it");
  assert.equal(facts().hours, 34);
  assert.equal(app.heard.length, 1, "no agent was needed");
});

test("what was declined or no longer fits stays out, and the next answer knows of it", async () => {
  const move = [{ do: "move_unit", unit: units[0], after: units[2] }];
  await says("Could I begin with the second unit?", proposes(move));
  const was = plan();
  await decide(latest().id, false);
  assert.equal(plan(), was);
  assert.throws(() => planner.decide(id, latest().id, true), /declined/);
  await says("And now?", async (o) => { assert.match(o.text, /Decided since your last reply: "One change of the plan": the learner declined it/); await proposes(move)(o); });
  saveOutline(app.db, id, view().stages.map((s) => ({ ...s, units: view().units.filter((u) => u.stageId === s.id && u.id !== units[0]) })), "learner");
  assert.throws(() => planner.decide(id, latest().id, true), /The plan has changed since/);
  assert.equal(latest().state, "open");
});

test("a proposal can't take away what was worked on, empty a stage or name what isn't there", async () => {
  const session = app.db.get("SELECT id FROM sessions WHERE chat_id IS NULL")!.id, skill = view().skillList[0].id;
  app.db.insert("questions", { topic_id: id, session_id: session, skills: `[${skill}]`, purpose: "learn", kind: "apply", prompt: "?", format: "text", state: "graded", created_at: "2026-01-01" });
  app.db.insert("checks", { topic_id: id, skill_id: skill, session_id: session, question_id: 1, answer_id: 1, verdict: "correct", kind: "apply", purpose: "learn", aided: 0, open_book: 0, level_before: 0, level_after: 1, created_at: "2026-01-01" });
  await says("Throw things out.", async ({ use, say }) => {
    const tries = async (...c: object[]) => use("propose_change", change(c));
    assert.match(await tries({ do: "remove_unit", unit: units[0] }), /REFUSED The learner has already worked on “Lines 1”/);
    assert.match(await tries(...units.slice(3).map((unit) => ({ do: "remove_unit", unit }))), /REFUSED That would leave stage “Voices” without a unit/);
    assert.match(await tries({ do: "move_unit", unit: 999, after: units[0] }), /REFUSED There is no unit 999/);
    assert.match(await tries({ do: "add_unit", after: units[0], title: "lines 2", aim: "The same again, by mistake" }), /REFUSED Two units would be called/);
    say("Nothing of that can go.");
  });
  assert.deepEqual(view(chat).changes, []);
});

test("a chapter whose unit goes is left out with the reason the learner agreed to", async () => {
  const book = store(app.db, id, await pasted("Gradus", "# 1 First species\n\nNote against note.\n\n# 2 Second species\n\nTwo against one.\n\n# 3 Third species\n\nFour against one."), { addedBy: "learner" });
  const at = JSON.parse(app.db.get("SELECT outline FROM sources WHERE id=?", book)!.outline) as { anchor: string; heading: string }[], covers = [1, 2, 3].map((n) => { const o = at.find((x) => x.heading.startsWith(`${n} `))!; return { source: book, section: o.anchor, title: o.heading }; });
  setFacts(app.db, id, { books: [book] });
  covers.forEach((c, i) => app.db.update("units", units[i], { covers: JSON.stringify([c]) }));
  await says("I don't need the third one.", proposes([{ do: "remove_unit", unit: units[2] }], { why: "You only want to write in two species." }));
  assert.ok(view(chat).messages.at(-1)!.data.cards[0].notes.some((n: string) => /leaves out “3 Third species” of “Gradus”/.test(n)));
  await decide(latest().id, true);
  assert.deepEqual(facts().leftOut, [{ ...covers[2], why: "You only want to write in two species." }]);
});

test("a second change can be agreed to while the first is being written, and the talk goes on from the new plan", async () => {
  const add = (title: string, after: number) => change([{ do: "add_unit", after, title, aim: `What ${title} adds to the rest of it` }], { title: `Add ${title}` });
  await says("Rhythm and text are missing.", async ({ use, say }) => { await use("propose_change", add("Rhythm", units[1])); await use("propose_change", add("Text", units[3])); say("Two separate matters."); });
  const [text, rhythm] = view(chat).changes, by = (title: string) => view().units.find((u) => u.title === title)!.id;
  await decide(rhythm.id, true, async ({ use }) => {
    planner.decide(id, text.id, true);
    assert.match(await use("write_unit", { unit: by("Text"), skills: skills("text") }), /REFUSED Only unit/, "one after the other");
    assert.match(await use("write_unit", { unit: by("Rhythm"), skills: skills("rhythm") }), /^Saved/);
  }, async ({ use }) => { assert.match(await use("write_unit", { unit: by("Text"), skills: skills("text") }), /^Saved/); });
  assert.deepEqual(view().units.map((u) => u.title), ["Lines 1", "Lines 2", "Rhythm", "Lines 3", "Voices 1", "Text", "Voices 2", "Voices 3"]);
  assert.deepEqual([view().plan.state, facts().only, facts().hours], ["ready", [], 50]);
  await says("Does it hold together now?", async ({ text, say }) => { assert.match(text, /Write line 1 of rhythm \(2\)/); assert.match(text, /"Add Text": the learner agreed and it was made/); say("Yes."); });
});

test("a new unit is held to the hours the learner agreed to", async () => {
  const many = (n: number, of: string) => Array.from({ length: n }, (_, i) => ({ title: `Write phrase ${i + 1} of ${of}`, description: "Writes it without an instrument and names every mistake.", steps: [1, 2, 3, 4, 5].map((x) => `Find out what stands at place ${x} of ${of}, ${i + 1}`) }));
  await says("Rhythm?", async ({ text, use, say }) => {
    assert.match(text, /one skill of five steps takes about 1\.\d hours/);
    assert.match(await use("propose_change", change([{ do: "add_unit", after: units[1], title: "Rhythm", aim: "Lets two lines move against each other" }], { hours: 1 })), /REFUSED A new unit takes at least 3 hours/);
    await proposes([{ do: "add_unit", after: units[1], title: "Rhythm", aim: "Lets two lines move against each other" }])({ text, use, say } as Parameters<Script>[0]);
  });
  await decide(latest().id, true, async ({ text, use }) => {
    const unit = view().units[2].id;
    assert.match(text, /about 5 hours with reading and practice\. That is about 4 skills of five steps/);
    assert.match(await use("write_unit", { unit, skills: many(11, "rhythm") }), /REFUSED This would take about \d+ hours, and the learner agreed to about 5/);
    assert.match(await use("write_unit", { unit, skills: many(4, "rhythm") }), /^Saved/);
  });
  assert.equal(view().skillList.filter((s) => s.unitId === view().units[2].id).length, 4);
});

test("a unit that takes the place of others may take their time as well", async () => {
  await says("Make one unit of the two.", proposes([{ do: "add_unit", after: units[3], title: "Two voices in one", aim: "Both voices from the first bar on" }, { do: "remove_unit", unit: units[4] }, { do: "remove_unit", unit: units[5] }], { hours: 0 }));
  await decide(latest().id, true, async ({ text, use }) => {
    const u = view().units.at(-1)!;
    assert.match(text, /the whole unit is to take about 4 hours/);
    assert.match(await use("write_unit", { unit: u.id, skills: skills("both") }), /^Saved/);
  });
  assert.deepEqual([view().units.length, facts().hours, view().plan.state], [5, 40, "ready"]);
});
