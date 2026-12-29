import "./helpers.ts";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Stage, type Script } from "./stage.ts";

const { Db } = await import("../server/db.ts");
const { Tutor } = await import("../server/tutor/tutor.ts");
const { Planner } = await import("../server/tutor/planner.ts");
const { slim, topicView } = await import("../server/view.ts");
const { addAddition } = await import("../server/additions/additions.ts");
const { addNote } = await import("../server/notes.ts");
const { setPrefs } = await import("../server/prefs.ts");
const { saveMap } = await import("../server/tutor/plan.ts");

let app: Stage, tutor: InstanceType<typeof Tutor>, planner: InstanceType<typeof Planner>, id: number;
const settle = async () => { for (let i = 0; i < 200 && tutor.live(id).busy; i++) await new Promise((r) => setTimeout(r, 2)); await new Promise((r) => setTimeout(r, 5)); };
const act = async (a: Parameters<typeof tutor.act>[1], ...scripts: Script[]) => { app.scripts.push(...scripts); tutor.act(id, a); await settle(); if (app.broken) throw app.broken; assert.equal(app.scripts.length, 0, "every script has run"); };
const view = () => topicView(app, tutor, planner, id)!;
const skill = (n: number) => view().skillList[n];
const ask = (n: number, kind = "apply", question = "What happens next?"): Script => async ({ use }) => { assert.match(await use("ask_question", { skills: [skill(n).id], kind, question }), /on the learner's screen/); };
const grade = (n: number, verdict: string, quote = "because"): Script => async ({ use }) => { assert.doesNotMatch(await use("grade_answer", { grades: [{ skill: skill(n).id, verdict, quote }] }), /^REFUSED/); };
const both = (...s: Script[]): Script => async (o) => { for (const x of s) await x(o); };
const answer = (text = "because it does", more = {}) => ({ type: "answer" as const, text, ...more });

/** A topic in the middle of its lessons, with one skill. */
beforeEach(async () => {
  app = new Stage(new Db(":memory:"));
  tutor = new Tutor(app);
  planner = new Planner(app, tutor);
  id = tutor.create({ title: "Probability", goal: "bet well", target: 4 });
  saveMap(app.db, id, [{ title: "Basics", later: false, skills: [{ title: "Count outcomes", description: "" }, { title: "Judge independence", description: "" }] }] as Parameters<typeof saveMap>[2]);
  app.db.run("UPDATE sessions SET mode='learn', state='closed'"); // as if the diagnostic lay behind
  await act({ type: "start", mode: "learn" }, ask(0));
});

test("a grade that was wrong is corrected, and everything after it is worked out again", async () => {
  await act(answer(), both(grade(0, "correct"), ask(0, "why")));
  await act(answer("because of the order"), both(grade(0, "incorrect", "the order"), ask(0, "apply", "And with three dice?")));
  const contested = app.db.get("SELECT * FROM questions WHERE kind='why'")!;
  assert.equal(skill(0).level, 1);
  await act(answer("because six times six"), both(grade(0, "correct", "six times six"), ask(0, "predict", "And with four?")));
  const before = skill(0).level;
  await act({ type: "contest", questionId: contested.id, text: "I said the order matters, which is the point." }, async ({ use, text }) => {
    assert.match(text, /contests a grade[\s\S]*because of the order[\s\S]*the order matters/);
    assert.match(await use("regrade", { grades: [{ skill: skill(0).id, verdict: "correct", quote: "which is the point", note: "The order was the point." }] }), /REFUSED.*isn't in the contested answer/);
    assert.match(await use("regrade", { grades: [{ skill: skill(0).id, verdict: "correct", quote: "because of the order", note: "The order was the point." }] }), /incorrect became correct/);
    await ask(0, "edge_case")({ use, text, say() {} });
  });
  assert.ok(skill(0).level > before, `three right answers in a row count for more than two with a miss between them (${before} → ${skill(0).level})`);
  const m = view().messages;
  assert.equal(m.find((x) => x.text === "because of the order")!.data.contested, true);
  assert.equal(m.at(-1)!.data.cards[0].type, "regraded");
  assert.throws(() => tutor.act(id, { type: "contest", questionId: contested.id, text: "Again" }), /before/);
  // The levels in the history fit together again.
  const checks = app.db.all("SELECT level_before, level_after FROM checks WHERE skill_id=? ORDER BY id", skill(0).id);
  checks.slice(1).forEach((c, i) => assert.equal(c.level_before, checks[i].level_after));
});

test("a grade can only be corrected when it was contested", async () => {
  await act(answer(), async (o) => {
    assert.match(await o.use("regrade", { grades: [{ skill: skill(0).id, verdict: "correct", quote: "because", note: "because I say so" }] }), /REFUSED/);
    await both(grade(0, "partial"), ask(0))(o);
  });
});

test("correcting an answer of the diagnostic leaves the placement alone", async () => {
  id = tutor.create({ title: "Chess", goal: "" });
  await act({ type: "go" }, async (o) => { assert.doesNotMatch(await o.use("set_skill_map", { units: [{ title: "Endings", skills: [{ title: "Opposition" }, { title: "Key squares" }, { title: "Rook endings" }] }] }), /^REFUSED/); await ask(0)(o); });
  await act(answer("because one"), both(grade(0, "correct", "one"), ask(1, "why")));
  const first = app.db.get("SELECT id FROM questions WHERE topic_id=? ORDER BY id LIMIT 1", id)!.id;
  await act(answer(), both(grade(1, "correct"), ask(2, "predict")));
  await act(answer(), both(grade(2, "correct"), async ({ use }) => { assert.match(await use("finish_diagnostic", { start_with: skill(0).id, placements: view().skillList.map((s) => ({ skill: s.id, level: 2 })) }), /lesson begins/); }, ask(0)));
  assert.equal(skill(0).level, 2);
  await act({ type: "contest", questionId: first, text: "That was a guess." }, both(async ({ use }) => { assert.match(await use("regrade", { grades: [{ skill: skill(0).id, verdict: "partial", quote: "because one", note: "It was a guess." }] }), /at level 2/); }, ask(0)));
  assert.equal(skill(0).level, 2);
});

test("an answer can be taken back until it is graded, and comes back as a draft", async () => {
  const q = view().question!.id;
  let go = () => {};
  const wait = new Promise<void>((r) => { go = r; });
  app.scripts.push(async ({ use }) => { await wait; assert.match(await use("grade_answer", { grades: [{ skill: 1, verdict: "correct", quote: "too early" }] }), /No turn is running/); });
  tutor.act(id, answer("too early", { confidence: "certain" }));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(view().canTakeBack, true);
  assert.deepEqual(tutor.takeBack(id), { text: "too early", images: [], confidence: "certain" });
  go();
  await settle();
  assert.equal(view().question!.id, q);
  assert.equal(view().question!.state, "open");
  assert.equal(view().draft, "too early");
  assert.equal(view().messages.some((m) => m.text === "too early"), false);
  assert.throws(() => tutor.takeBack(id), /answered already/);
  await act(answer("because now"), both(grade(0, "correct", "because now"), ask(0)));
  assert.equal(app.db.get("SELECT count(*) n FROM checks")!.n, 1);
});

test("a graded answer can't be taken back", async () => {
  let refused = "";
  await act(answer(), async (o) => { await grade(0, "correct")(o); try { tutor.takeBack(id); } catch (e) { refused = (e as Error).message; } await ask(0)(o); });
  assert.match(refused, /judged/);
});

test("a command of the learner's own reaches the tutor in their name, and not during an assessment", async () => {
  const own = addAddition(app.db, { kind: "command", name: "Counterexample", description: "Asks for one", body: "Give me a counterexample to look for." });
  await act({ type: "command", id: own, text: "about dice" }, async ({ text, use }) => {
    assert.match(text, /command of their own, "Counterexample"/);
    assert.match(text, /<learner>\nGive me a counterexample to look for\.\n\nabout dice\n<\/learner>/);
    await ask(0)({ text, use, say() {} });
  });
  const m = view().messages.at(-2)!;
  assert.deepEqual([m.kind, m.text, m.data.name], ["command", "about dice", "Counterexample"]);
  assert.throws(() => tutor.act(id, { type: "command", id: addAddition(app.db, { kind: "look", name: "Blue", body: ":root { --purple: #00f; }" }) }), /isn't a command/);
});

test("the tutor hears how the learner wants to be taught, what time there is and what their notes say", async () => {
  setPrefs(app.db, { manner: "Speak German with me." });
  app.db.update("topics", id, { manner: "Examples from poker." });
  const n = addNote(app.db, id, { title: "Two dice", text: "Order matters, see [[Coins]]" });
  await act({ type: "finish" }); // nothing was answered, so there is nothing to hand over
  await act({ type: "start", mode: "learn", minutes: 15 }, async (o) => {
    assert.match(o.text, /Speak German with me\.[\s\S]*In this topic: Examples from poker/);
    assert.match(o.text, /has 15 minutes/);
    assert.match(o.text, /\[\[Two dice\]\]/);
    assert.match(await o.use("read_notes", {}), /"Two dice"/);
    assert.match(await o.use("read_notes", { words: "order" }), /Order matters/);
    await ask(0)(o);
  });
  app.db.update("sessions", view().session!.id, { started_at: new Date(Date.now() - 12 * 60_000).toISOString() });
  await act(answer(), both(async ({ text }) => assert.match(text, /About 3 minutes are left/), grade(0, "correct"), ask(0)));
  assert.ok(n);
});

test("cards are offered and not kept, and nothing is folded away in a question", async () => {
  await act(answer(), async (o) => {
    await grade(0, "correct")(o);
    assert.match(await o.use("suggest_cards", { cards: [{ front: "Sample space", back: "All outcomes" }] }), /Offered/);
    assert.match(await o.use("ask_question", { skills: [skill(0).id], kind: "why", question: "Why?\n\n> [!tip]- Hint\n> Count." }), /REFUSED.*folded/);
    await ask(0)(o);
  });
  assert.equal(app.db.get("SELECT count(*) n FROM cards")!.n, 0);
  assert.equal(view().messages.at(-1)!.data.cards[0].cards[0].front, "Sample space");
});

test("a page that has the plan already isn't sent it again", () => {
  type Whole = ReturnType<typeof view> & { mark: string };
  const whole = slim(view(), null) as Whole, again = slim(view(), whole.mark) as Partial<Whole>;
  assert.equal(whole.skillList.length, 2);
  assert.equal(again.skillList, undefined);
  assert.equal(again.mark, whole.mark);
  app.db.update("skills", whole.skillList[0].id, { level: 2 });
  assert.equal((slim(view(), whole.mark) as Whole).skillList[0].level, 2);
});
