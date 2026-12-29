import "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { Stage, type Script } from "./stage.ts";
import { addressesIn, chaptersOf, missingChapters, pointsAt, type Section } from "../shared/book.ts";

const { Db } = await import("../server/db.ts");
const { dataPath } = await import("../server/config.ts");
const { Tutor } = await import("../server/tutor/tutor.ts");
const { Planner } = await import("../server/tutor/planner.ts");
const { Router } = await import("../server/http.ts");
const { bookRoutes, marksOf } = await import("../server/sources/books.ts");
const { copySource, searchPassages, store } = await import("../server/sources/library.ts");
const { topicView } = await import("../server/view.ts");
const { factsOf } = await import("../server/tutor/plan.ts");

// ── What is asked for ─────────────────────────────────────────────────────

test("“Teach me this textbook” points at a book, in several languages, and a subject doesn't", () => {
  for (const s of ["Teach me this textbook", "teach me this", "I want to learn this book from cover to cover.", "Work through these papers", "Teach me the attached PDF", "Bring mir dieses Lehrbuch bei", "Apprends-moi ce livre", "Enséñame este libro", "Insegnami questo libro", "Leer mij dit boek", "Help me understand it"]) assert.equal(pointsAt(s), "it", s);
  for (const s of ["Teach me this textbook about measure theory", "Understand this paper so that I can reimplement it"]) assert.equal(pointsAt(s), "more", s);
  for (const s of ["Real analysis", "Learn French with this book", "Teach me linear algebra from this textbook", "Spivak's Calculus", "How to write a book", "Learn to read", "Teach me", ""]) assert.equal(pointsAt(s), "", s);
  assert.equal(pointsAt("Teach me", true), "it", "with a file beside it, that is what is meant");
  assert.equal(pointsAt("Quantum mechanics\n\nfrom this textbook"), "", "the first line names the topic");
  assert.deepEqual(addressesIn("Teach me https://arxiv.org/abs/1706.03762."), { links: ["https://arxiv.org/abs/1706.03762"], rest: "Teach me ." });
});

const rows = (...list: [string, number][]): Section[] => list.map(([heading, depth], i) => ({ anchor: `s${i}`, heading, depth }));

test("the chapters of a book are found below its parts and beside them, without what stands around them", () => {
  const outline = rows(["Cover", 1], ["Contents", 1], ["Preface to the second edition", 1], ["Introduction", 1], ["Part I: Numbers", 1], ["1 Limits", 2], ["1.1 Sequences", 3], ["2 Series", 2], ["Part II: Functions", 1], ["3 Continuity", 2], ["Solutions to selected exercises", 1], ["Index", 1]);
  const found = chaptersOf(outline);
  assert.deepEqual(found.map((c) => c.title), ["Introduction", "1 Limits", "2 Series", "3 Continuity"]);
  assert.deepEqual([found[1].from, found[1].to], [5, 6], "a chapter goes as far as its sections");
  assert.deepEqual(chaptersOf(rows(["Start", 1], ["Counting", 1], ["Order", 2], ["Independence", 1], ["Chance", 1])).map((c) => c.title), ["Counting", "Independence", "Chance"], "without numbers, too");
  assert.deepEqual(chaptersOf(rows(["Page 1", 2], ["Page 2", 2], ["Page 3", 2])), [], "a PDF without contents shows none");
  assert.deepEqual(missingChapters(outline, found, ["s6"]).map((c) => c.title), ["Introduction", "2 Series", "3 Continuity"], "a section stands for its chapter");
  assert.deepEqual(missingChapters(outline, found, ["s4", "s3"]).map((c) => c.title), ["3 Continuity"], "and a part for all of its chapters");
});

test("in a PDF the chapters reach from page to page", () => {
  const pages: Section[] = Array.from({ length: 9 }, (_, i) => ({ anchor: `p${i + 1}`, heading: `Page ${i + 1}`, depth: 2 }));
  Object.assign(pages[1], { heading: "Page 2: 1 Limits", rank: 1 }); Object.assign(pages[2], { heading: "Page 3: 1.1 Sequences", rank: 2 }); Object.assign(pages[5], { heading: "Page 6: 2 Series", rank: 1 }); Object.assign(pages[7], { heading: "Page 8: Index", rank: 1 });
  const found = chaptersOf(pages);
  assert.deepEqual(found.map((c) => [c.title, c.from, c.to]), [["1 Limits", 1, 4], ["2 Series", 5, 6]]);
  assert.deepEqual(missingChapters(pages, found, ["p5"]).map((c) => c.title), ["2 Series"], "page 5 is in the first chapter");
});

// ── In a topic ────────────────────────────────────────────────────────────

let app: Stage, tutor: InstanceType<typeof Tutor>, planner: InstanceType<typeof Planner>, id: number;
const topic = (of = id) => app.db.get("SELECT * FROM topics WHERE id=?", of)!;
const settled = async () => { for (let i = 0; i < 400 && (planner.busy(id) || tutor.live(id).busy); i++) await new Promise((r) => setTimeout(r, 2)); await new Promise((r) => setTimeout(r, 5)); if (app.broken) throw app.broken; };
const SECTIONS = rows(["Contents", 1], ["1 Wind", 1], ["1.1 Lift", 2], ["2 Hull", 1], ["3 Rig", 1], ["4 Racing rules", 1], ["Index", 1]);
const shelve = (more: { kind?: string; title?: string; file?: string; sections?: Section[]; words?: number; url?: string } = {}) => {
  const sections = more.sections ?? SECTIONS;
  return store(app.db, id, { kind: more.kind ?? "book", url: more.url ?? "", file: more.file ?? "", doc: { title: more.title ?? "The Sailor's Book", byline: "A. Example", html: "<p>x</p>", sections, passages: sections.map((s) => ({ anchor: s.anchor, heading: s.heading, text: `${s.heading}. ${"The keel answers the wind. ".repeat(60)}` })), words: more.words ?? 30_000, parts: [{ title: "Wind", html: "<p>wind</p>" }] } }, { addedBy: "learner" });
};
const outline = (units: { title: string; covers?: object[] }[], more = {}) => ({ language: "English", summary: "First the wind, then the boat that uses it.", hours: 40, basis: "The book itself and one sailing course", stages: [{ title: "The whole book", outcome: "Explains to a beginner why a boat can sail against the wind", units: units.map((u) => ({ aim: "What it is for, in a few words", ...u })) }], ...more });
const skill = (n: number) => [{ title: `Explain part ${n} with a drawing`, description: "Names every force and where it acts.", steps: ["Which forces act on the sail", "What the keel adds to them"] }];
const holds: Script = async () => {};

beforeEach(() => {
  app = new Stage(new Db(":memory:"));
  tutor = new Tutor(app);
  planner = new Planner(app, tutor);
  id = tutor.create({ title: "The Sailor's Book", goal: "Teach me this textbook", plan: true, target: 5 });
});

test("a plan that follows a book has a place for every chapter, or says why one is left out", async () => {
  const s = shelve(), c = (...sections: string[]) => [{ source: s, sections }];
  app.scripts.push(async ({ text, use }) => {
    assert.match(text, /The book they want to learn as a whole[\s\S]*Its 4 chapters:\n- s1 1 Wind \([\d,]+ words\): s2 1\.1 Lift\n- s3 2 Hull/);
    assert.doesNotMatch(text, /The rest of their library/);
    assert.match(await use("set_outline", outline([{ title: "Wind", covers: c("s2") }, { title: "Boat", covers: c("s3") }])), /REFUSED 2 of the 4 chapters of source \d+ have no place in the plan: s4 "3 Rig", s5 "4 Racing rules"/);
    assert.match(await use("set_outline", outline([{ title: "Wind", covers: c("s99") }])), /REFUSED Source \d+ has no section s99/);
    assert.match(await use("set_outline", outline([{ title: "Wind", covers: c("s1") }, { title: "Boat", covers: c("s3", "s4") }], { left_out: [{ source: s, sections: ["s5"], why: "You don't want to race" }] })), /^Saved/);
  }, async ({ text, use }) => {
    assert.match(text, /- unit 1 "Wind".*\n {2}It teaches: source \d+ s1 "1 Wind" \([\d,]+ words\)/);
    assert.match(text, /Read these parts of the book with read_source first/);
    assert.match(await use("write_unit", { unit: 1, skills: skill(1) }), /REFUSED This unit teaches from source \d+: s1 "1 Wind"\. Give its reading/);
    for (const unit of [1, 2]) assert.match(await use("write_unit", { unit, skills: skill(unit), reading: [{ source: s, section: unit === 1 ? "s1" : "s3", what: "The whole chapter", why: "After they have tried to draw the forces" }] }), /^Saved/);
  }, holds);
  planner.follow(id, [s]);
  await settled();
  assert.equal(topic().plan_state, "ready");
  const v = topicView(app, tutor, planner, id)!;
  assert.deepEqual(v.planner.books, [s]);
  assert.deepEqual(v.planner.leftOut.map((x) => [x.title, x.why]), [["4 Racing rules", "You don't want to race"]]);
  assert.deepEqual(v.units.map((u) => u.covers.map((x) => x.title)), [["1 Wind"], ["2 Hull", "3 Rig"]]);

  // A later change keeps what the units teach, and can't lose a chapter either.
  app.scripts.push(async ({ use }) => {
    assert.match(await use("set_outline", outline([{ title: "Wind" }], { left_out: undefined })), /REFUSED 2 of the 4 chapters/);
    assert.match(await use("set_outline", outline([{ title: "Wind" }, { title: "Boat" }])), /^Saved/);
  }, holds);
  planner.start(id, { wish: "Look it over." });
  await settled();
  assert.deepEqual(topicView(app, tutor, planner, id)!.units.map((u) => u.covers.length), [1, 2]);
});

test("the planner can find out by itself that the goal is one book of the library", async () => {
  const s = shelve();
  app.scripts.push(async ({ text, use }) => {
    assert.match(text, /Their library\n- source/);
    assert.match(await use("set_outline", outline([{ title: "Wind" }], { books: [s] })), /REFUSED 4 of the 4 chapters/);
    assert.match(await use("set_outline", outline([{ title: "Wind", covers: [{ source: s, sections: ["s1", "s3", "s4", "s5"] }] }], { books: [s] })), /^Saved/);
  }, async ({ use }) => { await use("write_unit", { unit: 1, skills: skill(1), reading: [{ source: s, section: "s1", what: "Chapter 1", why: "Before the first drawing" }] }); }, holds);
  planner.start(id);
  await settled();
  assert.deepEqual(factsOf(topic()).books, [s]);
});

test("a PDF without contents gets its chapters from its printed ones, and then they count", async () => {
  const pages: Section[] = Array.from({ length: 40 }, (_, i) => ({ anchor: `p${i + 1}`, heading: `Page ${i + 1}`, depth: 2 })), s = shelve({ kind: "pdf", sections: pages });
  app.scripts.push(async ({ text, use }) => {
    assert.match(text, /The app can't see its chapters/);
    assert.match(await use("set_outline", outline([{ title: "Wind", covers: [{ source: s, sections: ["p3"] }] }])), /REFUSED The app can't see the chapters/);
    assert.match(await use("name_chapters", { source: s, chapters: [{ section: "p3", title: "1 Wind" }, { section: "p99", title: "2 Hull" }] }), /REFUSED The file has no page p99/);
    assert.match(await use("name_chapters", { source: s, chapters: [{ section: "p3", title: "1 Wind" }, { section: "p20", title: "2 Hull" }, { section: "p31", title: "3 Rig" }] }), /^Kept/);
    assert.match(await use("set_outline", outline([{ title: "Wind", covers: [{ source: s, sections: ["p5"] }] }])), /REFUSED 2 of the 3 chapters.*p20 "2 Hull", p31 "3 Rig"/);
    assert.match(await use("set_outline", outline([{ title: "Wind", covers: [{ source: s, sections: ["p3", "p20", "p31"] }] }])), /^Saved/);
  }, async ({ use }) => { await use("write_unit", { unit: 1, skills: skill(1), reading: [{ source: s, section: "p3", what: "Pages 3 to 19", why: "After the first drawing" }] }); }, holds);
  planner.follow(id, [s]);
  await settled();
  assert.equal(topic().plan_state, "ready");
  assert.match(app.db.get("SELECT outline FROM sources WHERE id=?", s)!.outline, /"heading":"Page 20: 2 Hull","rank":1/);
});

test("a book goes into a topic of its own with its text and marks, and its file stays as long as one of them needs it", async () => {
  writeFileSync(dataPath("files", "one.epub"), "x");
  const s = shelve({ file: "one.epub" }), routes = new Router();
  bookRoutes(routes, app);
  const call = async (method: string, path: string, body: unknown = {}) => { const url = new URL(path, "http://x"), hit = routes.find(method, url.pathname)!; return await hit.run({ params: hit.params, query: url.searchParams, body, raw: Buffer.alloc(0), req: {} as never, res: {} as never }) as any; };
  await call("POST", `/api/sources/${s}/marks`, { anchor: "s1", quote: "The keel answers the wind.", note: "why?" });
  const other = tutor.create({ title: "Its own", goal: "", plan: true, target: 5 });
  const { id: to, title } = await call("POST", `/api/topics/${other}/sources`, { from: s });
  assert.notEqual(to, s);
  assert.equal(title, "The Sailor's Book");
  assert.equal(copySource(app.db, s, other), to, "twice is once");
  assert.equal(searchPassages(app.db, other, "keel").length > 0, true);
  assert.deepEqual(marksOf(app.db, to).map((m) => m.note), ["why?"]);
  assert.equal(app.db.get("SELECT count(*) n FROM parts WHERE source_id=?", to)!.n, 1);
  await call("DELETE", `/api/sources/${s}`);
  assert.ok(existsSync(dataPath("files", "one.epub")));
  await call("DELETE", `/api/sources/${to}`);
  assert.ok(!existsSync(dataPath("files", "one.epub")));
});

test("in a conversation the tutor offers to learn the whole book, and the plan that stands takes it in", async () => {
  app.scripts.push(async ({ use }) => { await use("set_outline", outline([{ title: "Knots" }])); }, async ({ use }) => { await use("write_unit", { unit: 1, skills: skill(1) }); }, holds);
  planner.start(id);
  await settled();
  app.scripts.push(async ({ use }) => { await use("ask_question", { question: "What holds a boat against the wind?", skills: [1], kind: "why" }); });
  tutor.agree(id);
  await settled();
  const s = shelve(), q = app.db.get("SELECT id FROM questions ORDER BY id DESC")?.id;
  assert.ok(q);
  app.scripts.push(async ({ text, use }) => {
    assert.match(text, /They attached source \d+ "The Sailor's Book"/);
    assert.match(await use("follow_book", { source: s }), /^They see the choice/);
  });
  tutor.act(id, { type: "answer", text: "Teach me this textbook", files: [s] });
  await settled();
  assert.deepEqual(JSON.parse(app.db.get("SELECT data FROM messages WHERE role='tutor' ORDER BY id DESC")!.data).cards, [{ type: "follow", id: s, title: "The Sailor's Book" }]);

  app.scripts.push(async ({ text, use }) => {
    assert.match(text, /The reason: Work “The Sailor's Book” into the plan/);
    assert.match(await use("set_outline", outline([{ title: "Knots" }, { title: "Boat", covers: [{ source: s, sections: ["s1", "s3", "s4", "s5"] }] }])), /^Saved/);
  }, async ({ use }) => { await use("write_unit", { unit: 2, skills: skill(2), reading: [{ source: s, section: "s3", what: "Chapter 2", why: "After the first drawing" }] }); }, holds);
  planner.follow(id, [s]);
  await settled();
  app.scripts.push(async ({ text }) => { assert.match(text, /The plan follows source \d+ "The Sailor's Book"/); });
  tutor.drop(id);
  tutor.act(id, { type: "answer", text: "Go on" });
  await settled();
});
