import "./helpers.ts";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { Stage } from "./stage.ts";
import { makeZip, PIXEL } from "./zip.ts";
import { sameAnswer } from "../shared/cards.ts";
import { share, type DayTopic } from "../shared/day.ts";
import { cardsIn } from "../shared/markup.ts";
import { languageOf, spoken } from "../shared/language.ts";
import { layers, paceOf } from "../shared/plan.ts";
import { credited, dueIn, LADDER } from "../shared/rules.ts";

const { Db } = await import("../server/db.ts");
const { dataPath, dataFolder } = await import("../server/config.ts");
const { fromAnki, fromList, takeIn, toList, toMarkdown } = await import("../server/anki.ts");
const { veil } = await import("../server/jev.ts");
const { progress } = await import("../server/progress.ts");
const { today } = await import("../server/today.ts");
const { Tutor } = await import("../server/tutor/tutor.ts");

const at = new Date("2026-12-28T12:00:00");
const day = (iso: string | null) => (iso ? Math.round((new Date(iso).setHours(12, 0, 0, 0) - new Date(at).setHours(12, 0, 0, 0)) / 86400_000) : null);

test("gaps in a note become cards, and formulas stay formulas", () => {
  assert.deepEqual(cardsIn("- Water boils at {{100 °C}} at {{sea level}}."), [
    { front: "Water boils at **[…]** at sea level.", back: "100 °C" }, { front: "Water boils at 100 °C at **[…]**.", back: "sea level" }]);
  assert.deepEqual(cardsIn("{{c1::Paris::city}} and {{c1::Lyon}} lie in {{c2::France}}"), [
    { front: "**[city]** and **[…]** lie in France", back: "Paris, Lyon" }, { front: "Paris and Lyon lie in **[…]**", back: "France" }]);
  assert.deepEqual(cardsIn("A half is $\\frac{{1}}{{2}}$ and nothing else."), []);
  assert.deepEqual(cardsIn("The derivative of $x^2$ is {{$2x$}}."), [{ front: "The derivative of $x^2$ is **[…]**.", back: "$2x$" }]);
});

test("a typed answer that says the same is seen without asking anyone", () => {
  assert.ok(sameAnswer("the house", "Das Haus.") === false && sameAnswer("Haus", "das Haus") && sameAnswer("  Café ", "cafe"));
  assert.ok(!sameAnswer("", "x") && !sameAnswer("x + 1", "$x - 1$") && sameAnswer("x+1", "$x + 1$"));
});

test("the time to a date is what is left, day by day", () => {
  assert.equal(paceOf(50, "2026-12-01", at), null);
  const p = paceOf(50, "2027-03-08", at)!;
  assert.ok(p.weeks > 9.9 && p.weeks < 10.3 && p.hoursWeek > 4.8 && p.hoursWeek < 5.1);
});

test("a right answer on a harder skill puts off the review of what it used, but not for ever", () => {
  const s = { level: 4, held: true, step: 3, dueAt: dueIn(2, at) }, ago = (n: number) => new Date(at.getTime() - n * 86400_000).toISOString();
  assert.equal(day(credited(s, ago(14), 1, at)), LADDER[3] / 2, "half its interval from now");
  assert.equal(day(credited(s, ago(14), 2, at)), LADDER[3] / 4);
  assert.equal(credited(s, ago(31), 1, at), null, "after twice its interval it has to be asked about itself");
  assert.equal(credited({ ...s, step: 0 }, ago(1), 1, at), null, "what is fresh comes back tomorrow all the same");
  assert.equal(credited({ ...s, level: 2 }, ago(5), 1, at), null);
  assert.equal(credited({ ...s, dueAt: dueIn(12, at) }, ago(4), 1, at), null, "a date never comes nearer");
});

// ── The day ───────────────────────────────────────────────────────────────

const topic = (id: number, more: Partial<DayTopic> = {}): DayTopic => ({ id, title: `Topic ${id}`, due: 0, unit: "", next: "Next", hoursWeek: null, until: null, spent: 0, testing: false, starting: false, reading: null, ...more });
test("a day holds what would be forgotten first, and the lessons share the rest", () => {
  const d = share({ minutes: 90, spent: 0, cards: { due: 40, fresh: 8 }, topics: [topic(1, { due: 5 }), topic(2, { hoursWeek: 7 }), topic(3, { hoursWeek: 3.5 }), topic(4)] });
  assert.deepEqual(d.items.slice(0, 2).map((i) => [i.kind, i.minutes]), [["cards", 10], ["review", 15]]);
  const lessons = d.items.slice(2);
  assert.ok(lessons.every((i) => i.kind === "lesson") && lessons.length === 3);
  assert.equal((lessons[0] as { topicId: number }).topicId, 2, "the one with most of its week still open");
  assert.ok(Math.abs(d.items.reduce((n, i) => n + i.minutes, 0) - 90) <= 15);
  assert.equal(d.later.length, 1);
});
test("a full day keeps its reviews and leaves the lessons for later; a day without a set time has no end", () => {
  const full = share({ minutes: 30, spent: 25, cards: { due: 20, fresh: 0 }, topics: [topic(1, { due: 30 })] });
  assert.deepEqual(full.items.map((i) => [i.kind, i.minutes]), [["cards", 3], ["review", 36]]);
  assert.deepEqual(full.later.map((i) => i.kind), ["lesson"]);
  const open = share({ minutes: 0, spent: 300, cards: { due: 0, fresh: 0 }, topics: [topic(1, { testing: true, due: 9 }), topic(2, { starting: true, next: "" }), topic(3, { reading: { id: 1, heading: "Ch. 2", source: 7, title: "Jaynes" } })] });
  assert.deepEqual(open.items.map((i) => i.kind).sort(), ["lesson", "reading", "start", "test"]);
  assert.ok(open.items.every((i) => Number.isFinite(i.minutes) && i.minutes > 0));
});

// ── Anki ──────────────────────────────────────────────────────────────────

test("a voice reads each text in its language, and formulas and code aren't spelled out", () => {
  const is = { en: "Why does the coin have no memory of what it did?", de: "Warum hat die Münze kein Gedächtnis, und was folgt daraus für den Wurf?", es: "¿Por qué la moneda no recuerda lo que hizo una vez?", fr: "Pourquoi est-ce que la pièce ne sait pas ce que vous avez vu ?", ru: "Почему монета ничего не помнит?", ja: "なぜコインは覚えていないのですか", el: "Γιατί το νόμισμα δεν θυμάται;" };
  for (const [lang, text] of Object.entries(is)) assert.equal(languageOf(text), lang, text);
  assert.equal(languageOf("Why is the angle α of the triangle that you drew equal to β?"), "en", "a few signs of another script don't count");
  assert.equal(languageOf("$x^2$ 42"), "", "nothing to go by");
  assert.equal(spoken("## Look\n\nThe **odds** are $\\frac{a}{b}$, see [[Odds form|this note]].\n\n```py\nx = 1\n```\n\n$$\\int f$$").replace(/\s+/g, " "), "Look The odds are frac a b , see this note. …");
});

test("skills are drawn below what they build on, however they are listed", () => {
  const s = (id: number, ...builds: number[]) => ({ id, builds });
  assert.deepEqual(layers([s(1), s(2, 1), s(3, 2), s(4, 1), s(5, 99)]).map((l) => [...l].sort()), [[1, 5], [2, 4], [3]], "what isn't shown doesn't count");
  assert.deepEqual(layers([s(1), s(2), s(3, 2), s(4, 1)])[1], [4, 3], "close to what they come from");
  assert.equal(layers([s(1, 2), s(2, 1)]).flat().length, 2, "a circle doesn't hang it up");
  assert.deepEqual(layers([]), []);
});

test("what Anki keeps as HTML becomes Markdown", () => {
  assert.equal(toMarkdown('<div>The <b>first </b>law</div><div>\\(E = mc^2\\)&nbsp;&lt;x&gt;</div>[sound:a.mp3]<img src="a%20b.png">', (n) => (n === "a b.png" ? "/api/images/x.png" : null)), "The **first** law\n\n$E = mc^2$ <x>\n\n![](/api/images/x.png)");
  assert.equal(toMarkdown("<script>alert(1)</script><ul><li>one</li><li>two</li></ul>"), "- one\n\n- two");
});

/** A deck the way Anki writes it: a database in a ZIP archive. */
function deck() {
  dataFolder("run");
  const path = dataPath("run", `deck-${Math.random()}.db`), d = new DatabaseSync(path), crt = Math.floor(Date.now() / 1000) - 100 * 86400;
  d.exec("CREATE TABLE col (crt INTEGER, models TEXT); CREATE TABLE notes (id INTEGER PRIMARY KEY, mid INTEGER, flds TEXT); CREATE TABLE cards (id INTEGER PRIMARY KEY, nid INTEGER, ord INTEGER, type INTEGER, queue INTEGER, due INTEGER, odue INTEGER, ivl INTEGER, factor INTEGER, reps INTEGER, lapses INTEGER, data TEXT)");
  const models = {
    1500000000001: { type: 0, flds: [{ name: "Front" }, { name: "Back" }, { name: "Extra" }], tmpls: [{ qfmt: "{{Front}}", afmt: '{{FrontSide}}<hr id="answer">{{Back}}{{#Extra}}<br>({{Extra}}){{/Extra}}' }, { qfmt: "{{Back}}", afmt: "{{FrontSide}}<hr id=answer>{{Front}}" }] },
    1500000000002: { type: 1, flds: [{ name: "Text" }], tmpls: [{ qfmt: "{{cloze:Text}}", afmt: "{{cloze:Text}}" }] },
  };
  d.prepare("INSERT INTO col VALUES (?,?)").run(crt, JSON.stringify(models));
  const note = d.prepare("INSERT INTO notes VALUES (?,?,?)"), card = d.prepare("INSERT INTO cards VALUES (?,?,?,?,?,?,0,?,?,?,?,?)");
  note.run(1, 1500000000001, ["<b>der Hund</b>", 'the dog<img src="dog.png">', ""].join("\x1f"));
  note.run(2, 1500000000001, ["die Katze", "the cat", "pl. Katzen"].join("\x1f"));
  note.run(3, 1500000000002, "{{c1::Bern}} is the capital of {{c2::Switzerland::country}}");
  card.run(1, 1, 0, 2, 2, 105, 20, 2500, 6, 1, ""); // due in five days, seen every twenty
  card.run(2, 2, 1, 0, 0, 1, 0, 0, 0, 0, "");
  card.run(3, 3, 1, 2, 2, 98, 10, 2500, 3, 0, '{"s":12.5,"d":4.2}');
  d.close();
  return makeZip({ "collection.anki2": readFileSync(path), media: '{"0":"dog.png"}', 0: PIXEL });
}
test("a deck comes over from Anki with its pictures and its schedule", () => {
  const cards = fromAnki(deck()), by = (s: string) => cards.find((c) => c.front.includes(s))!;
  assert.equal(cards.length, 3);
  assert.match(by("der Hund").front, /^\*\*der Hund\*\*$/);
  assert.match(by("der Hund").back, /^the dog\n+!\[\]\(\/api\/images\/[\w-]+\.png\)$/);
  assert.equal(by("the cat").back, "die Katze");
  assert.deepEqual([by("Bern").front, by("Bern").back], ["Bern is the capital of [country]", "Bern is the capital of **Switzerland**"]);
  const days = (iso?: string) => Math.round((Date.parse(iso!) - Date.now()) / 86400_000);
  assert.deepEqual([days(by("der Hund").dueAt), days(by("der Hund").lastAt), by("der Hund").stability, by("der Hund").reps], [5, -15, 20, 6]);
  assert.deepEqual([by("Bern").stability, by("Bern").difficulty, by("the cat").reps], [12.5, 4.2, undefined]);
  assert.throws(() => fromAnki(makeZip({ "x.txt": "x" })), /isn't a deck/);
});
test("lists come in and go out again, and what is there already stays as it is", () => {
  assert.deepEqual(fromList("#separator:tab\n#html:true\nun <b>chien</b>\ta dog\nmissing\n"), [{ front: "un **chien**", back: "a dog" }]);
  assert.deepEqual(fromList('a,"1, 2\nand ""3"""\nb,x'), [{ front: "a", back: '1, 2\nand "3"' }, { front: "b", back: "x" }]);
  const cards = [{ front: "a\tb", back: 'say "x"\nand y' }, { front: "c", back: "<d>" }];
  assert.deepEqual(fromList(toList(cards)), cards);
  const db = new Db(":memory:"), id = new Tutor(new Stage(db)).create({ title: "French", goal: "" });
  assert.deepEqual(takeIn(db, id, [{ front: "A", back: "1", stability: 9, reps: 3 }, { front: "a", back: "2" }]), { added: 1, same: 1 });
  assert.deepEqual(takeIn(db, id, [{ front: "a", back: "3" }]), { added: 0, same: 1 });
  assert.equal(db.get("SELECT back FROM cards")!.back, "1");
});

// ── Jev ───────────────────────────────────────────────────────────────────

test("keys, addresses and the name of the account don't leave the computer with a question", () => {
  const v = veil("Mail me@example.org, password: hunter2, sk-abcdefghijklmnop123 in C:\\Users\\somebody\\x and /home/other/y");
  assert.doesNotMatch(v, /example|hunter2|abcdef|somebody|other/);
  assert.equal(veil("Is x^2 = 4 only for x = 2?"), "Is x^2 = 4 only for x = 2?");
});
test("without Jev everything goes on, and nothing follows from its silence", async () => {
  const app = new Stage(new Db(":memory:"));
  assert.equal(app.jev.on, false);
  assert.deepEqual([await app.jev.leaks("x", "y"), await app.jev.compare("a", "b", "c"), await app.jev.demanding("a", "b")], [false, null, false]);
});

// ── What an answer leaves behind ──────────────────────────────────────────

let app: Stage, tutor: InstanceType<typeof Tutor>, id: number;
const skillId = (title: string) => app.db.get("SELECT id FROM skills WHERE title=?", title)!.id as number;
const act = async (a: Parameters<typeof tutor.act>[1], script: Stage["scripts"][number]) => {
  app.scripts.push(script);
  tutor.act(id, a);
  for (let i = 0; i < 200 && tutor.live(id).busy; i++) await new Promise((r) => setTimeout(r, 2));
  if (app.broken) throw app.broken;
};
beforeEach(() => { app = new Stage(new Db(":memory:")); tutor = new Tutor(app); id = tutor.create({ title: "Algebra", goal: "solve things" }); });

test("mistakes stay in view until they are put right, and certainty is held against what came of it", async () => {
  const { saveMap } = await import("../server/tutor/plan.ts");
  saveMap(app.db, id, [{ title: "Basics", later: false, skills: [{ title: "Expand brackets", description: "" }, { title: "Solve equations", description: "", needs: ["Expand brackets"] }] }] as Parameters<typeof saveMap>[2]);
  app.db.run("UPDATE sessions SET mode='learn', state='closed'");
  const easy = skillId("Expand brackets"), hard = skillId("Solve equations");
  assert.deepEqual(app.db.all("SELECT skill_id, needs_id FROM skill_needs").map((r) => ({ ...r })), [{ skill_id: hard, needs_id: easy }]);
  // Learned a while ago, and due tomorrow.
  const old = new Date(Date.now() - 6 * 86400_000).toISOString();
  app.db.update("skills", easy, { level: 4, held: 1, step: 2, due_at: dueIn(1, new Date()) });
  const q = app.db.insert("questions", { topic_id: id, session_id: app.db.get("SELECT id FROM sessions")!.id, prompt: "Old", kind: "apply", purpose: "learn", skills: JSON.stringify([easy]), state: "graded", created_at: old });
  const said = app.db.insert("messages", { topic_id: id, session_id: app.db.get("SELECT id FROM sessions")!.id, role: "learner", kind: "answer", text: "x", created_at: old });
  app.db.insert("checks", { topic_id: id, answer_id: said, session_id: app.db.get("SELECT id FROM sessions")!.id, skill_id: easy, question_id: q, verdict: "correct", kind: "apply", purpose: "learn", quote: "x", note: "", level_before: 3, level_after: 4, aided: 0, open_book: 0, state_before: "{}", created_at: old });
  const ask = (use: Parameters<Stage["scripts"][number]>[0]["use"]) => use("ask_question", { skills: [hard], kind: "apply", question: "Solve 2(x+1)=6." });
  await act({ type: "start", mode: "learn" }, async ({ use }) => { await ask(use); });
  await act({ type: "answer", text: "x is 3", confidence: "certain" }, async ({ use }) => { await use("grade_answer", { grades: [{ skill: hard, verdict: "incorrect", quote: "x is 3", note: "The bracket wasn't doubled." }] }); await ask(use); });
  let p = progress(app.db);
  assert.deepEqual([p.mistakes, p.covered], [[], ["Algebra"]], "covered while a question waits");
  app.db.run("UPDATE questions SET state='dropped' WHERE state='open'");
  assert.deepEqual(progress(app.db).mistakes.map((m) => [m.skill, m.quote, m.certain]), [["Solve equations", "x is 3", true]]);
  app.db.run("UPDATE questions SET state='open' WHERE state='dropped'");
  assert.deepEqual(p.calibration.at(-1), { confidence: "certain", n: 1, right: 0 });
  const before = app.db.get("SELECT due_at FROM skills WHERE id=?", easy)!.due_at;
  await act({ type: "answer", text: "x is 2", confidence: "certain" }, async ({ use }) => { await use("grade_answer", { grades: [{ skill: hard, verdict: "correct", quote: "x is 2" }] }); await ask(use); });
  assert.equal(app.db.get("SELECT due_at FROM skills WHERE id=?", easy)!.due_at, before, "right after a miss proves too little");
  p = progress(app.db);
  assert.deepEqual([p.mistakes.length, p.calibration.at(-1)!.n, p.calibration.at(-1)!.right], [0, 2, 1]);
  await act({ type: "answer", text: "x is 2" }, async ({ use }) => { await use("grade_answer", { grades: [{ skill: hard, verdict: "correct", quote: "x is 2" }] }); await ask(use); });
  assert.ok(app.db.get("SELECT due_at FROM skills WHERE id=?", easy)!.due_at > before, "the review of what it used can wait");
  const d = today(app.db);
  assert.deepEqual([d.items[0].kind, d.own], ["lesson", false]);
});
