import "./helpers.ts";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Stage, type Script } from "./stage.ts";
import { book, makeZip } from "./zip.ts";
import { locate } from "../shared/anchor.ts";

const { Db } = await import("../server/db.ts");
const { Tutor } = await import("../server/tutor/tutor.ts");
const { Router } = await import("../server/http.ts");
const { bookRoutes, wantsOf } = await import("../server/sources/books.ts");
const { fromFile, searchPassages, store } = await import("../server/sources/library.ts");
const { saveMap, unitText } = await import("../server/tutor/plan.ts");
const { brief } = await import("../server/tutor/brief.ts");

test("a marked passage is found again when the text is laid out anew", () => {
  const text = "The coin has no\n memory. “Really?” asked the ﬁrst. The coin has no memory.";
  const at = (r: ReturnType<typeof locate>) => r && text.slice(r.from, r.to);
  assert.equal(at(locate(text, "coin has no memory")), "coin has no\n memory");
  assert.equal(locate(text, "coin has no memory", 60)!.from, text.lastIndexOf("coin"), "the nearest one counts");
  assert.equal(at(locate(text, '"Really?" asked the first')), "“Really?” asked the ﬁrst");
  assert.equal(locate(text, "the coin remembers"), null);
  assert.equal(locate(text, "  "), null);
});

test("an EPUB becomes chapters with names, pictures, links between them and nothing that runs", async () => {
  const { doc, kind, file } = await fromFile("chance.epub", book());
  assert.deepEqual([kind, doc.title, doc.byline], ["book", "Chance & Reason", "Ada Example"]);
  assert.match(file, /\.epub$/);
  assert.deepEqual(doc.parts!.map((p) => p.title), ["Cover", "Counting", "Independence"]);
  assert.deepEqual(doc.sections.map((s) => [s.anchor, s.heading, s.part]), [["s0", "Cover", 0], ["s1", "Counting", 1], ["s2", "Order", 1], ["s3", "Independence", 2]]);
  const one = doc.parts![1].html;
  assert.match(one, /data-in="OEBPS\/img\/dice\.png"/);
  assert.match(one, /data-to="2#deep"/);
  assert.match(one, /href="https:\/\/example\.org\/x"/);
  assert.match(one, /data-section="s1"/);
  assert.doesNotMatch(one, /script|onerror|alert/);
  assert.match(doc.parts![0].html, /data-in="OEBPS\/img\/dice\.png"/, "the picture on the cover");
  assert.ok(doc.passages.some((p) => p.anchor === "s3" && /no memory/.test(p.text)));
});

test("a book with a shop's lock is refused with a reason, one with scrambled fonts isn't", async () => {
  const lock = (a: string) => ({ "META-INF/encryption.xml": `<encryption><EncryptedData><EncryptionMethod Algorithm="${a}"/></EncryptedData></encryption>` });
  await assert.rejects(fromFile("x.epub", book(lock("http://www.w3.org/2001/04/xmlenc#aes128-cbc"))), /locked by the shop/);
  assert.ok((await fromFile("x.epub", book(lock("http://www.idpf.org/2008/embedding")))).doc.words, "fonts don't matter");
});

test("Word files, saved pages, plain texts and code can be read, and other files say what to do", async () => {
  const p = (text: string, style = "", list = false) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${list ? "<w:numPr/>" : ""}</w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const word = await fromFile("essay.docx", makeZip({ "word/document.xml": `<w:document><w:body>${p("On chance", "Heading1")}${p("It has &lt;laws&gt;.")}${p("one", "", true)}${p("two", "", true)}<w:tbl><w:tr><w:tc>${p("cell")}</w:tc></w:tr></w:tbl></w:body></w:document>` }));
  assert.equal(word.doc.title, "On chance");
  assert.match(word.doc.html, /<h1[^>]*><strong>On chance<\/strong><\/h1>[\s\S]*&lt;laws&gt;[\s\S]*<ul><li>[\s\S]*<td>/);
  assert.match((await fromFile("Page.html", Buffer.from("<html><head><title>Saved</title></head><body><nav>x</nav><p>Short but whole.</p></body></html>"))).doc.html, /Short but whole/);
  assert.equal((await fromFile("My notes.txt", Buffer.from("Just a line"))).doc.title, "My notes");
  assert.match((await fromFile("dice.py", Buffer.from("def roll():\n    return 4  # random"))).doc.html, /<pre><code[^>]*>def roll\(\):\n {4}return 4/);
  assert.match((await fromFile("latin.txt", Buffer.from("Käse und Übermut", "latin1"))).doc.html, /Käse und Übermut/);
  await assert.rejects(fromFile("novel.mobi", Buffer.from("x".repeat(100))), /Calibre/);
  await assert.rejects(fromFile("a.zip", makeZip({ "a.txt": "a" })), /EPUB, PDF, Word/);
  await assert.rejects(fromFile("a.bin", Buffer.from([1, 0, 2, 0])), /isn't a text/);
  await assert.rejects(fromFile("broken.epub", book().subarray(0, 700)), /damaged/);
});

// ── In a topic ────────────────────────────────────────────────────────────

let app: Stage, tutor: InstanceType<typeof Tutor>, id: number, routes: InstanceType<typeof Router>, source: number;
const call = async (method: string, path: string, body: unknown = {}, raw: Buffer = Buffer.alloc(0)) => {
  const url = new URL(path, "http://x"), hit = routes.find(method, url.pathname)!;
  return await hit.run({ params: hit.params, query: url.searchParams, body, raw, req: {} as never, res: {} as never }) as any;
};
const act = async (a: Parameters<typeof tutor.act>[1], ...s: Script[]) => {
  app.scripts.push(...s);
  tutor.act(id, a);
  for (let i = 0; i < 200 && tutor.live(id).busy; i++) await new Promise((r) => setTimeout(r, 2));
  if (app.broken) throw app.broken;
};
const skill = () => app.db.get("SELECT id FROM skills")!.id as number;
const topic = () => app.db.get("SELECT * FROM topics")!, session = () => app.db.get("SELECT * FROM sessions ORDER BY id DESC")!;
beforeEach(async () => {
  app = new Stage(new Db(":memory:"));
  tutor = new Tutor(app);
  id = tutor.create({ title: "Probability", goal: "bet well" });
  saveMap(app.db, id, [{ title: "Basics", later: false, skills: [{ title: "Count outcomes", description: "" }] }] as Parameters<typeof saveMap>[2]);
  app.db.run("UPDATE sessions SET mode='learn', state='closed'");
  bookRoutes((routes = new Router()), app);
  source = store(app.db, id, await fromFile("chance.epub", book()), { addedBy: "learner" });
});

test("a book is read part by part, and its place and marks are kept", async () => {
  const doc = await call("GET", `/api/sources/${source}`);
  assert.deepEqual(doc.parts, ["Cover", "Counting", "Independence"]);
  assert.equal(doc.html, "");
  assert.match((await call("GET", `/api/sources/${source}/part/1`)).html, /thirty-six/);
  await call("PATCH", `/api/sources/${source}`, { place: "1:0.4200" });
  assert.equal((await call("GET", `/api/sources/${source}`)).place, "1:0.4200");
  const made = await call("POST", `/api/sources/${source}/marks`, { anchor: "s1", at: 4, quote: "thirty-six ways", colour: "green", note: "Why not 21?" });
  assert.deepEqual(made.marks.map((m: any) => [m.quote, m.colour, m.note, m.by]), [["thirty-six ways", "green", "Why not 21?", "learner"]]);
  assert.equal((await call("PATCH", `/api/marks/${made.id}`, { colour: "no such", note: "21 or 36?" })).marks[0].note, "21 or 36?");
  assert.match(brief(app.db, topic(), session()), /marked lately while reading[\s\S]*thirty-six ways[\s\S]*21 or 36\?/);
  assert.deepEqual((await call("DELETE", `/api/marks/${made.id}`)).marks, []);
  assert.equal(searchPassages(app.db, id, "memory of a coin")[0].anchor, "s3");
});

test("the tutor writes questions into the margin and assigns the reading; what was marked meanwhile comes back with it", async () => {
  await act({ type: "start", mode: "learn" }, async ({ use }) => {
    assert.match(await use("annotate", { source, section: "s1", quote: "Two dice fall in twenty ways", note: "Is that so?" }), /REFUSED.*Copy them exactly/);
    assert.match(await use("annotate", { source, section: "s1", quote: "each of six goes with each of six", note: "What would change with three dice?" }), /margin/);
    assert.match(await use("assign_reading", { source, section: "s1", purpose: "Why is it a product and not a sum?" }), /assignment/);
  });
  assert.deepEqual(JSON.parse(app.db.get("SELECT data FROM messages")!.data).cards.map((c: any) => c.type), ["margin", "reading"]);
  await call("POST", `/api/sources/${source}/marks`, { anchor: "s1", quote: "Order matters here" });
  await act({ type: "read", readingId: app.db.get("SELECT id FROM readings")!.id }, async ({ text, use }) => {
    assert.match(text, /While reading they marked:\n- "Order matters here"/);
    assert.doesNotMatch(text, /three dice/);
    assert.match(await use("read_source", { source, section: "s1" }), /a tutor at "each of six[\s\S]*three dice/);
    await use("ask_question", { skills: [skill()], kind: "why", question: "Why a product?" });
  });
  const own = (r: any) => r.marks.find((m: any) => m.by === "tutor").note;
  assert.equal(own(await call("PATCH", `/api/marks/${app.db.get("SELECT id FROM marks WHERE by='tutor'")!.id}`, { note: "changed" })), "What would change with three dice?", "the tutor's words stay the tutor's");
});

test("a wanted book is asked for once, and the answer reaches the tutor", async () => {
  await act({ type: "start", mode: "learn" }, async ({ use }) => {
    assert.match(await use("request_book", { title: "Probability Theory", author: "E. T. Jaynes", why: "The second stage follows its chapters." }), /button to upload/);
    assert.match(await use("request_book", { title: "probability theory", why: "The second stage follows it." }), /REFUSED.*already/);
    await use("request_book", { title: "Another one", why: "It has the better exercises." });
    await use("ask_question", { skills: [skill()], kind: "why", question: "Why a product?" });
  });
  const [other, jaynes] = wantsOf(app.db, id);
  await call("PATCH", `/api/wants/${other.id}`, { state: "declined" });
  const got = await call("POST", `/api/topics/${id}/file?name=jaynes.epub&want=${jaynes.id}`, {}, book());
  assert.match(brief(app.db, topic(), session()), new RegExp(`"Another one": they don't have it[\\s\\S]*|"Probability Theory" by E\\. T\\. Jaynes: there now as source ${got.id}`));
  assert.equal(wantsOf(app.db, id).find((w) => w.id === jaynes.id)!.source_id, got.id);
  await call("DELETE", `/api/sources/${got.id}`);
  assert.equal(wantsOf(app.db, id).find((w) => w.id === jaynes.id)!.state, "open", "it is missing again");
});

test("reading that the plan foresees is there when the unit is taught", async () => {
  const unit = app.db.get("SELECT * FROM units")!;
  await act({ type: "start", mode: "learn" }, async ({ use }) => {
    const skills = [{ id: skill(), title: "Count outcomes", description: "Counts them without a list and says why.", steps: ["Find out how two dice combine", "Decide when order matters"] }];
    assert.match(await use("write_unit", { unit: unit.id, skills, reading: [{ source, section: "s77", what: "All of it", why: "Before they try" }] }), /REFUSED.*no section s77/);
    assert.match(await use("write_unit", { unit: unit.id, skills, demand: 1, reading: [{ source, section: "s2", what: "Order", why: "After they have tried it with two dice" }, { what: "Jaynes, chapter 1", why: "Where the rules come from" }] }), /Saved/);
    await use("ask_question", { skills: [skill()], kind: "why", question: "Why a product?" });
  });
  assert.match(unitText(app.db, topic(), app.db.get("SELECT * FROM units")!), new RegExp(`source ${source}, section s2: Order \\(After they have tried[\\s\\S]*not in the library: Jaynes`));
  assert.equal(app.db.get("SELECT demand FROM units")!.demand, 1);
});
