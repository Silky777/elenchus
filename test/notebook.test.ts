import "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { Stage } from "./stage.ts";

const { Db, now } = await import("../server/db.ts");
const { Router } = await import("../server/http.ts");
const { Tutor } = await import("../server/tutor/tutor.ts");
const { addNote, findNotes, indexOf, noteRoutes, writeVault } = await import("../server/notes.ts");
const { addCard, cardCounts, cardRoutes, rate, unrate } = await import("../server/cards.ts");
const { searchAll } = await import("../server/search.ts");
const { progress, spend } = await import("../server/progress.ts");
const { setPrefs } = await import("../server/prefs.ts");

let app: Stage, id: number, r: InstanceType<typeof Router>;
/** A request as the page makes it. */
const call = (method: string, path: string, body: object = {}): any => { const [p, q] = path.split("?"), hit = r.find(method, p); assert.ok(hit, `${method} ${path} exists`); return hit.run({ params: hit.params, query: new URLSearchParams(q), body, raw: Buffer.alloc(0) } as any); };
const wait = () => app.db.insert("questions", { topic_id: id, session_id: app.db.insert("sessions", { topic_id: id, mode: "learn", started_at: now() }), skills: "[]", kind: "why", prompt: "Why?", purpose: "learn", state: "open", created_at: now() });
beforeEach(() => {
  app = new Stage(new Db(":memory:"));
  id = new Tutor(app).create({ title: "Music", goal: "" });
  r = new Router();
  noteRoutes(r, app);
  cardRoutes(r, app);
});

test("links follow a title that changes, and lead back", () => {
  const a = addNote(app.db, id, { title: "Circle of fifths", text: "Twelve keys." }), b = addNote(app.db, id, { text: "Keys\nSee [[circle of fifths#Order|the circle]] and ![[Circle of fifths]]" });
  assert.deepEqual(call("GET", `/api/notes/${a}`).backlinks.map((l: any) => [l.id, l.title]), [[b, "Keys"]]);
  call("PATCH", `/api/notes/${a}`, { title: "Fifths" });
  assert.equal(call("GET", `/api/notes/${b}`).text, "Keys\nSee [[Fifths#Order|the circle]] and ![[Fifths]]");
  assert.deepEqual(indexOf(app.db).filter((e) => e.type === "note").map((e) => e.title), ["Fifths", "Keys"]);
});

test("notes are found by words and tags, but not in a topic where a question waits", () => {
  addNote(app.db, id, { title: "Modes", text: "Dorian is minor with a raised sixth. #theory/modes" });
  assert.equal(findNotes(app.db, "dorian #theory", null).length, 1);
  assert.equal(findNotes(app.db, "#modes", null).length, 0);
  assert.equal(searchAll(app.db, "raised sixth").hits.some((h) => h.type === "note"), true);
  wait();
  assert.equal(findNotes(app.db, "dorian", null).length, 0);
  assert.deepEqual(findNotes(app.db, "", null).map((n) => [n.title, n.excerpt, n.covered]), [["Modes", "", true]]);
  assert.throws(() => call("GET", "/api/notes/1"), /covered while a question/);
  assert.deepEqual([searchAll(app.db, "raised sixth").hits.length, searchAll(app.db, "raised sixth").covered], [0, ["Music"]]);
});

test("a line in a note is a card, and keeps its schedule while the note is edited", () => {
  const n = addNote(app.db, id, { text: "Tritone :: six semitones\nTonic ::: first degree" });
  assert.deepEqual(app.db.all("SELECT front, back FROM cards ORDER BY id").map((c) => [c.front, c.back]), [["Tritone", "six semitones"], ["Tonic", "first degree"], ["first degree", "Tonic"]]);
  const c = app.db.get("SELECT id FROM cards")!.id;
  rate(app.db, c, 3);
  call("PATCH", `/api/notes/${n}`, { text: "Tritone :: six semitones, or three whole tones" });
  assert.deepEqual(app.db.all("SELECT back, reps FROM cards").map((x) => [x.back, x.reps]), [["six semitones, or three whole tones", 1]]);
  assert.throws(() => call("DELETE", `/api/cards/${c}`), /stands in a note/);
});

test("cards: a day's new ones are limited, a rating sends one away, and can be taken back", () => {
  setPrefs(app.db, { newCards: 2 });
  for (const f of ["a", "b", "c"]) addCard(app.db, id, { front: f, back: f });
  assert.deepEqual(call("GET", "/api/cards/round").cards.map((c: any) => c.front), ["a", "b"]);
  const first = call("GET", "/api/cards/round").cards[0];
  assert.deepEqual(first.choices.map((c: any) => c.days > 0), [false, true, true, true]);
  const next = rate(app.db, first.id, 3);
  assert.ok(Date.parse(next.dueAt!) > Date.now() && next.reps === 1);
  assert.deepEqual([cardCounts(app.db).fresh, call("GET", "/api/cards/round").cards.length], [1, 1]);
  assert.equal(unrate(app.db), first.id);
  assert.equal(cardCounts(app.db).fresh, 2);
  wait();
  assert.deepEqual([call("GET", "/api/cards/round").cards.length, call("GET", "/api/cards/round").covered], [0, 2]);
});

test("notes are written out as files, and what was changed there isn't lost", () => {
  addNote(app.db, id, { title: "A/B: test?", text: "One [[Two]]" });
  addNote(app.db, id, { title: "Two", text: "Second" });
  const { folder, notes } = writeVault(app.db), file = join(folder, "Music", "Two.md");
  assert.equal(notes, 2);
  assert.match(readFileSync(join(folder, "Music", "A B test.md"), "utf8"), /^---\ncreated: \d{4}[\s\S]*One \[\[Two\]\]/);
  writeVault(app.db);
  assert.equal(readdirSync(dirname(folder)).filter((f) => f.startsWith("vault-")).length, 0, "nothing was changed, so nothing is kept aside");
  writeFileSync(file, "Changed in Obsidian");
  const later = new Date(Date.now() + 60_000);
  utimesSync(file, later, later);
  writeVault(app.db);
  const aside = readdirSync(dirname(folder)).find((f) => f.startsWith("vault-"))!;
  assert.equal(readFileSync(join(dirname(folder), aside, "Music", "Two.md"), "utf8"), "Changed in Obsidian");
  assert.ok(existsSync(file));
});

test("Markdown files become notes, once", () => {
  const files = [{ title: "Chords", text: "---\ntags: [a]\n---\nThree notes, see [[Scales]]\n" }, { title: "Scales", text: "Seven notes" }];
  assert.equal(call("POST", `/api/topics/${id}/notes/files`, { files }).added, 2);
  assert.equal(call("POST", `/api/topics/${id}/notes/files`, { files: [...files, { title: "Scales", text: "Or five" }] }).added, 1);
  assert.deepEqual(app.db.all("SELECT title, text FROM notes ORDER BY id").map((n) => [n.title, n.text]), [["Chords", "Three notes, see [[Scales]]"], ["Scales", "Seven notes"], ["Scales 2", "Or five"]]);
});

test("time, answers and what comes back are counted by the learner's day", () => {
  const at = new Date(2026, 4, 20, 2, 30); // before four in the morning it is still the day before
  spend(app.db, id, 60, at);
  spend(app.db, id, 5000, at);
  const p = progress(app.db, at);
  assert.deepEqual([p.days.at(-1)!.day, p.days.at(-1)!.minutes, p.days.length], ["2026-05-19", 3, 183]);
  assert.deepEqual([p.topics[0].week, p.ahead.length, p.reviews.n], [3, 28, 0]);
});
