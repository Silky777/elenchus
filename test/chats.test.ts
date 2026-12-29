import "./helpers.ts";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Stage, type Script } from "./stage.ts";

const { Db } = await import("../server/db.ts");
const { Tutor } = await import("../server/tutor/tutor.ts");
const { Planner } = await import("../server/tutor/planner.ts");
const { olderMessages, topicView } = await import("../server/view.ts");
const { covered } = await import("../server/params.ts");
const { searchAll } = await import("../server/search.ts");
const { pasted, store } = await import("../server/sources/library.ts");
const { saveMap } = await import("../server/tutor/plan.ts");

let app: Stage, tutor: InstanceType<typeof Tutor>, planner: InstanceType<typeof Planner>, id: number;
const view = (chat = 0) => topicView(app, tutor, planner, id, chat)!;
const act = async (chat: number, a: Parameters<typeof tutor.act>[1], ...scripts: Script[]) => {
  app.scripts.push(...scripts);
  tutor.act(id, a, chat);
  for (let i = 0; i < 200 && tutor.live(id, chat).busy; i++) await new Promise((r) => setTimeout(r, 2));
  await new Promise((r) => setTimeout(r, 5));
  if (app.broken) throw app.broken;
  assert.equal(app.scripts.length, 0);
};
const skills = () => app.db.all("SELECT id FROM skills ORDER BY id").map((s) => s.id as number);
const ask = (n: number, question = "What happens next?"): Script => async ({ use }) => { assert.match(await use("ask_question", { skills: [skills()[n]], kind: "apply", question }), /on the learner's screen/); };
beforeEach(async () => {
  app = new Stage(new Db(":memory:"));
  tutor = new Tutor(app);
  planner = new Planner(app, tutor);
  id = tutor.create({ title: "Probability", goal: "bet well" });
  saveMap(app.db, id, [{ title: "Basics", later: false, skills: [{ title: "Count outcomes", description: "" }, { title: "Judge independence", description: "" }] }] as Parameters<typeof saveMap>[2]);
  app.db.run("UPDATE sessions SET mode='learn', state='closed'");
  await act(0, { type: "start", mode: "learn" }, ask(0, "How many ways can two dice fall?"));
});

test("a second chat has a conversation, a question and a focus of its own", async () => {
  const chat = tutor.open(id, {});
  await act(chat, { type: "answer", text: "Why do we multiply at all?" }, async ({ text, say }) => {
    assert.match(text, /side chat/);
    assert.match(text, /in the lessons: "How many ways can two dice fall\?"/, "it knows what must not be given away");
    say("What would you do with one die?");
  });
  assert.equal(app.heard.length, 2, "nobody is told to ask a question here");
  await act(chat, { type: "answer", text: "Count to six." }, ask(1, "And with a coin?"));
  assert.equal(view().question!.prompt, "How many ways can two dice fall?", "the question in the lessons is still open");
  assert.equal(view(chat).question!.prompt, "And with a coin?");
  assert.equal(view(chat).messages.length, 4);
  assert.equal(view().messages.length, 1);
  assert.equal(view().focus, skills()[0]);
  assert.equal(view(chat).focus, skills()[1]);
  assert.deepEqual(view().chats.map((c) => [c.title, c.waiting]), [["Lessons", true], ["Why do we multiply at all?", true]]);
  assert.equal(olderMessages(app.db, id, chat, 1e9).messages.length, 4);
});

test("what is explained in one chat counts as help in another, and an answer anywhere moves the same skill", async () => {
  const chat = tutor.open(id, {});
  await act(chat, { type: "answer", text: "Tell me how to count them, please." }, async ({ use, say }) => { assert.match(await use("record_telling", { skill: skills()[0], reason: "learner_asked", what: "the product rule" }), /Recorded/); say("Six for each of six."); });
  assert.equal(view().question!.aided, true);
  await act(0, { type: "answer", text: "because six times six" }, async (o) => { await o.use("grade_answer", { grades: [{ skill: skills()[0], verdict: "correct", quote: "six times six" }] }); await ask(0)(o); });
  assert.equal(view(chat).skillList[0].level, 1);
});

test("both can be answered at the same time, and closing keeps what was said", async () => {
  const chat = tutor.open(id, {});
  let go = () => {};
  const held = new Promise<void>((r) => { go = r; });
  app.scripts.push(async ({ say }) => { await held; say("Later."); });
  tutor.act(id, { type: "answer", text: "A long one" }, chat);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(view(chat).live.busy, true);
  assert.throws(() => tutor.close(id, chat), /still answering/);
  await act(0, { type: "answer", text: "because" }, async (o) => { await o.use("grade_answer", { grades: [{ skill: skills()[0], verdict: "partial", quote: "because" }] }); await ask(0)(o); });
  assert.equal(view().messages.length, 3);
  go();
  for (let i = 0; i < 100 && tutor.live(id, chat).busy; i++) await new Promise((r) => setTimeout(r, 2));
  tutor.close(id, chat);
  assert.equal(view().chats[1].state, "closed");
  assert.equal(view(chat).messages.length, 2);
  await act(chat, { type: "answer", text: "One more thing" }, async ({ text, say }) => { assert.match(text, /A long one/); say("Yes?"); });
  assert.equal(view().chats[1].state, "open", "writing opens it again");
  tutor.close(id, tutor.open(id, {}));
  assert.equal(view().chats.length, 2, "an empty chat leaves nothing behind");
});

test("when the learner teaches, the tutor is told to be the pupil", async () => {
  const chat = tutor.open(id, { kind: "teach", skill: skills()[1] });
  assert.equal(view(chat).chatTitle, "Teaching: Judge independence");
  await act(chat, { type: "go" }, async (o) => { assert.match(o.text, /you are the pupil/); assert.match(o.text, /Greet them in one sentence as the pupil/); await o.use("ask_question", { skills: [skills()[1]], kind: "teach_back", question: "So a coin remembers?" }); });
  await act(chat, { type: "answer", text: "No, because each throw is new" }, async (o) => { await o.use("grade_answer", { grades: [{ skill: skills()[1], verdict: "correct", quote: "each throw is new" }] }); await ask(1)(o); });
  assert.equal(app.db.get("SELECT kind FROM checks")!.kind, "teach_back");
});

test("an assessment closes everything else, and lessons keep what belongs to them", async () => {
  const chat = tutor.open(id, {});
  assert.throws(() => tutor.act(id, { type: "start", mode: "review" }, chat), /belongs to the lessons/);
  app.db.run("UPDATE sessions SET mode='assessment' WHERE chat_id IS NULL AND state='open'");
  assert.throws(() => tutor.act(id, { type: "answer", text: "Psst" }, chat), /Finish the assessment/);
  assert.equal(covered(app.db, id), "assessment");
  assert.equal(view(chat).held, true);
});

test("a question waiting in any chat covers what could answer it", async () => {
  await act(0, { type: "answer", text: "because" }, async (o) => { await o.use("grade_answer", { grades: [{ skill: skills()[0], verdict: "partial", quote: "because" }] }); await ask(0)(o); });
  await act(0, { type: "finish" }, async ({ use }) => { await use("end_session", { handoff: "Stopped after the first question about two dice." }); });
  assert.equal(covered(app.db, id), "");
  const chat = tutor.open(id, {});
  await act(chat, { type: "answer", text: "Quiz me" }, ask(1));
  assert.equal(covered(app.db, id), "question");
});

test("what was said in a side chat is found there, and a source named in the words is known to the tutor", async () => {
  const chat = tutor.open(id, {}), s = store(app.db, id, await pasted("On dice", "A die has no memory of its last throw."), { addedBy: "learner" });
  await act(chat, { type: "answer", text: "Is what [[On dice]] says about zebras true?" }, async ({ text, say }) => { assert.match(text, new RegExp(`\\[\\[On dice\\]\\] is source ${s}`)); say("What does it say?"); });
  assert.deepEqual(searchAll(app.db, "zebras").hits.filter((h) => h.type === "message").map((h) => h.chat), []);
  app.db.run("UPDATE questions SET state='withdrawn'");
  assert.deepEqual(searchAll(app.db, "zebras").hits.filter((h) => h.type === "message").map((h) => h.chat), [chat]);
});
