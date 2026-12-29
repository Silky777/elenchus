import "./helpers.ts";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Stage, type Script } from "./stage.ts";
import { choose, current, effortFor, familyOf, leaning, plannerNeed, powerOf, strainOf, tutorNeed, versionOf, type Candidate, type Moment, type Need } from "../shared/pick.ts";

const { Db } = await import("../server/db.ts");
const { Tutor } = await import("../server/tutor/tutor.ts");
const { automatic } = await import("../server/roster.ts");
const { setPrefs } = await import("../server/prefs.ts");
const { saveMap } = await import("../server/tutor/plan.ts");

const model = (id: string, more = {}) => ({ id, name: id, efforts: ["low", "medium", "high"], ...more });
const candidate = (accountId: string, model: string, power: number, more: Partial<Candidate> = {}): Candidate => ({ accountId, provider: accountId, model, name: model, efforts: ["low", "medium", "high"], power: power as 1, strain: 0, trouble: 0, seconds: null, ...more });
const moment = (more: Partial<Moment> = {}): Moment => ({ mode: "learn", act: "answer", demand: 2, mapped: true, misses: 0, length: 200, images: 0, ...more });

test("models are told apart by family, version and what their makers say", () => {
  assert.deepEqual(["claude-opus-5-6", "claude-haiku-5-5", "gpt-6.3-astra", "gpt-6-luna", "gemini-4-carbon", "anthropic/claude-sonnet-5-5", "openai/gpt-6.2-sol"].map((id) => powerOf(model(id))), [3, 1, 4, 1, 4, 2, 3]);
  assert.equal(powerOf(model("gemini-orchestrator-4")), 0, "one that hands the work on isn't chosen");
  assert.equal(powerOf(model("quasar-2", { about: "Our most capable model for the hardest problems" })), 4);
  assert.equal(powerOf(model("quasar-2")), 0, "nobody knows what it is for");
  assert.equal(familyOf("claude-opus-5-5"), familyOf("claude-opus-6"));
  assert.ok(versionOf("claude-opus-5-6") > versionOf("claude-opus-5-5") && versionOf("gpt-6.3-astra") > versionOf("gpt-6-astra"));
  assert.deepEqual(current([model("claude-opus-5-5"), model("claude-opus-5-6"), model("claude-haiku-5-5")]).map((m) => m.id), ["claude-opus-5-6", "claude-haiku-5-5"]);
});

test("half a plan is plenty an hour before it starts again and tight on the first day", () => {
  const now = new Date("2026-12-28T10:00:00Z"), week = (used: number, hours: number) => [{ label: "Week", usedPercent: used, resetsAt: new Date(now.getTime() + hours * 3600_000).toISOString() }];
  assert.equal(strainOf(week(50, 1), "x", now), 0);
  assert.ok(strainOf(week(50, 160), "x", now) > 0.4);
  assert.equal(strainOf(week(98, 1), "x", now), 1, "used up is used up");
  assert.equal(strainOf(week(98, -1), "x", now), 0, "it has started again since");
  assert.equal(strainOf([{ ...week(99, 40)[0], part: "opus" }], "claude-sonnet-5-5", now), 0, "a limit for other models doesn't count");
});

test("a turn needs more when the grade matters or the learner is stuck", () => {
  assert.equal(tutorNeed(moment({ demand: 1 })).power, 2);
  assert.equal(tutorNeed(moment()).power, 3);
  assert.equal(tutorNeed(moment({ misses: 2 })).power, 4);
  assert.equal(tutorNeed(moment({ act: "contest" })).power, 4);
  assert.equal(tutorNeed(moment({ mode: "assessment", demand: 3 })).power, 4);
  assert.equal(tutorNeed(moment({ demand: 1, images: 1 })).power, 3);
  assert.ok(plannerNeed("outline", { units: 0, demand: 2 }).power > plannerNeed("write", { units: 20, demand: 1 }).power);
  const test = tutorNeed(moment({ mode: "assessment" }));
  assert.equal(leaning(test, "save").power, 3, "saving stops where a judgement lasts");
  assert.equal(leaning(tutorNeed(moment()), "save").power, 2);
  assert.equal(leaning(tutorNeed(moment()), "best").power, 4);
});

test("the choice weighs what a model can do, what is left of its plan and how it has done", () => {
  const need: Need = { power: 3, care: 1, why: "" }, opus = candidate("claude", "claude-opus-5-6", 3), haiku = candidate("claude", "claude-haiku-5-5", 1), astra = candidate("codex", "gpt-6.3-astra", 4), sol = candidate("codex", "gpt-6.2-sol", 3);
  assert.equal(choose([haiku, astra, opus, sol], need)!.model, "claude-opus-5-6");
  assert.equal(choose([haiku, { ...opus, strain: 1 }, sol], need)!.model, "gpt-6.2-sol", "a used-up plan is left alone");
  assert.equal(choose([{ ...opus, strain: 1 }, haiku], need)!.model, "claude-haiku-5-5", "better a small model than none");
  assert.equal(choose([{ ...opus, trouble: 0.5 }, sol], need)!.model, "gpt-6.2-sol");
  assert.equal(choose([opus, sol], need, { last: { accountId: "codex", provider: "codex", model: "gpt-6.2-sol" } })!.model, "gpt-6.2-sol", "a topic keeps its voice");
  assert.equal(choose([opus, sol], need, { not: { accountId: "claude", provider: "claude", model: "claude-opus-5-6" } })!.model, "gpt-6.2-sol", "a second opinion comes from someone else");
  assert.equal(choose([], need), null);
  assert.equal(effortFor(opus, need), "low");
  assert.equal(effortFor(haiku, need), "medium", "a model below the job thinks longer");
  assert.equal(effortFor({ efforts: ["ultra", "persistent"], power: 3 }, need), "", "only efforts that are known are set");
});

// ── In a topic ────────────────────────────────────────────────────────────

let app: Stage, tutor: InstanceType<typeof Tutor>, id: number;
const settle = async () => { for (let i = 0; i < 300 && tutor.live(id).busy; i++) await new Promise((r) => setTimeout(r, 2)); await new Promise((r) => setTimeout(r, 5)); if (app.broken) throw app.broken; };
const skill = () => app.db.get("SELECT id FROM skills ORDER BY id")!.id as number;
const ask: Script = async ({ use }) => { assert.match(await use("ask_question", { skills: [skill()], kind: "apply", question: "What happens next?" }), /on the learner's screen/); };
const grade = (verdict: string): Script => async (o) => { assert.doesNotMatch(await o.use("grade_answer", { grades: [{ skill: skill(), verdict, quote: "because" }] }), /^REFUSED/); await ask(o); };
const act = async (a: Parameters<typeof tutor.act>[1], ...s: Script[]) => { app.scripts.push(...s); tutor.act(id, a); await settle(); assert.equal(app.scripts.length, 0); };
const last = () => JSON.parse(app.db.get("SELECT data FROM messages WHERE role='tutor' ORDER BY id DESC")!.data);
beforeEach(() => {
  app = new Stage(new Db(":memory:"));
  tutor = new Tutor(app);
  app.sign("claude", [{ id: "claude-opus-5-6" }, { id: "claude-sonnet-5-5" }, { id: "claude-fable-5-2" }]);
  app.sign("codex", [{ id: "gpt-6.2-sol" }, { id: "gpt-6.3-astra" }]);
  id = tutor.create({ title: "Probability", goal: "bet well" });
  saveMap(app.db, id, [{ title: "Basics", later: false, skills: [{ title: "Count outcomes", description: "" }] }] as Parameters<typeof saveMap>[2]);
  app.db.run("UPDATE sessions SET mode='learn', state='closed'");
});

test("the tutor is chosen for the turn, stays while it does, and steps up when the learner is stuck", async () => {
  assert.deepEqual(tutor.choice(app.db.get("SELECT * FROM topics")!), automatic);
  await act({ type: "start", mode: "learn" }, ask);
  assert.equal(app.chosen.at(-1)!.model, "claude-opus-5-6");
  assert.equal(last().auto, true);
  assert.ok(last().why, "it says why");
  await act({ type: "answer", text: "because it does" }, grade("incorrect"));
  await act({ type: "answer", text: "because of that" }, grade("incorrect"));
  assert.equal(app.chosen.length, 1, "the same conversation goes on");
  await act({ type: "answer", text: "because, hm" }, grade("incorrect"));
  assert.equal(app.chosen.length, 2);
  assert.equal(app.chosen.at(-1)!.model, "claude-fable-5-2", "two misses in a row bring a stronger model, from the same account");
  assert.match(app.heard.at(-1)!, /The conversation so far/, "and it starts from the brief");
});

test("when an account gives out in the middle, the next one takes over and nothing is lost", async () => {
  await act({ type: "start", mode: "learn" }, ask);
  app.fail = { kind: "limit", message: "You've hit your limit" };
  await act({ type: "answer", text: "because it does" }, grade("correct"));
  assert.equal(app.chosen.at(-1)!.accountId, "codex");
  assert.equal(app.db.get("SELECT count(*) n FROM messages WHERE role='app'")!.n, 0, "the learner isn't bothered with it");
  assert.equal(app.db.get("SELECT count(*) n FROM checks")!.n, 1);
  assert.deepEqual(app.db.all("SELECT ok, reason FROM runs ORDER BY id DESC LIMIT 2").map((r) => [r.ok, r.reason]), [[1, ""], [0, "limit"]]);
  assert.ok(app.roster.candidates().every((c) => c.accountId === "codex"), "the empty account rests");
});

test("a model that has to be paid for on top is left out, and the rest of its account goes on", async () => {
  await act({ type: "start", mode: "learn" }, ask);
  app.fail = { kind: "limit", message: "You're out of usage credits. Switch to another model, or manage usage credits." };
  const was = app.chosen.at(-1)!.model;
  await act({ type: "answer", text: "because it does" }, grade("correct"));
  const left = app.roster.candidates().filter((c) => c.accountId === "claude").map((c) => c.model);
  assert.ok(left.length && !left.includes(was));
});

test("what the learner chose by hand isn't replaced, not even when it fails", async () => {
  app.db.update("topics", id, { account_id: "claude", model: "claude-sonnet-5-5", effort: "low" });
  app.fail = { kind: "limit", message: "You've hit your limit" };
  await act({ type: "start", mode: "learn" });
  assert.deepEqual(app.chosen, [{ accountId: "claude", model: "claude-sonnet-5-5", effort: "low" }]);
  assert.equal(app.db.get("SELECT count(*) n FROM messages WHERE role='app' AND kind='problem'")!.n, 1);
});

test("a contested grade goes to another maker, and a grade that falls counts against the model that gave it", async () => {
  await act({ type: "start", mode: "learn" }, ask);
  await act({ type: "answer", text: "because it does" }, grade("incorrect"));
  const q = app.db.get("SELECT id FROM questions WHERE state='graded'")!.id as number;
  await act({ type: "contest", questionId: q, text: "It does say so." }, async (o) => { assert.match(await o.use("regrade", { grades: [{ skill: skill(), verdict: "correct", quote: "because it does", note: "It was said plainly." }] }), /became correct/); await ask(o); });
  assert.equal(app.chosen.at(-1)!.model, "gpt-6.3-astra");
  assert.equal(app.db.get("SELECT overturned FROM runs WHERE question_id=?", q)!.overturned, 1);
  assert.ok(app.roster.candidates().find((c) => c.model === "claude-opus-5-6")!.trouble > 0);
});

test("the learner's settings bind the automatic choice", () => {
  const need: Need = { power: 3, care: 2, why: "" };
  setPrefs(app.db, { notAuto: ["claude"] });
  assert.equal(app.roster.pick(automatic, need).choice.accountId, "codex");
  setPrefs(app.db, { notAuto: [], powers: { "claude:claude opus": 0, "claude:claude sonnet": 3 } });
  assert.equal(app.roster.pick(automatic, need).choice.model, "claude-sonnet-5-5", "what a family is for can be changed");
  setPrefs(app.db, { powers: { nonsense: 9 }, lean: "whatever" });
  assert.equal(app.roster.pick(automatic, need).choice.model, "claude-opus-5-6");
});

test("the builder is Opus 5.6 with high effort until another one is chosen, and never one that can't change files", () => {
  assert.deepEqual(app.choice("builder"), { accountId: "claude", model: "claude-opus-5-6", effort: "high" });
  app.roster.facts("claude").signedIn = false;
  assert.deepEqual(app.choice("builder"), automatic);
  app.sign("omp", [{ id: "anthropic/claude-opus-5-6" }]);
  app.roster.facts("codex").signedIn = false;
  assert.equal(app.roster.candidates({ files: true }).length, 0);
  assert.equal(app.roster.candidates().length, 1);
});
