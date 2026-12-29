import { readFileSync, rmSync } from "node:fs";
import { basename } from "node:path";
import type { App } from "../app.ts";
import { dataFolder, dataPath } from "../config.ts";
import { now, type Db, type Row } from "../db.ts";
import { HANDLED, sendFile, type Router } from "../http.ts";
import { idOf, textOf, topicBy } from "../params.ts";
import { Refused } from "../tools.ts";
import { openSession } from "../tutor/state.ts";
import { COLOURS } from "../../shared/anchor.ts";
import { copySource, fromFile, load, pasted, searchPassages, store } from "./library.ts";
import { Zip } from "./zip.ts";

/** What is read in the app: material as it comes in, its parts, what is marked in it, and the books that tutors ask for. */

export const marksOf = (db: Db, sourceId: number) =>
  db.all("SELECT id, anchor, at, quote, colour, note, by, created_at FROM marks WHERE source_id=? ORDER BY id", sourceId) as { id: number; anchor: string; at: number; quote: string; colour: string; note: string; by: "learner" | "tutor"; created_at: string }[];
export const addMark = (db: Db, s: Row, m: { anchor: string; at?: number; quote: string; colour?: string; note?: string; by: "learner" | "tutor" }) =>
  db.insert("marks", { topic_id: s.topic_id, source_id: s.id, anchor: m.anchor, at: m.at ?? -1, quote: m.quote, colour: m.colour ?? "yellow", note: m.note ?? "", by: m.by, created_at: now(), updated_at: now() });

export const wantsOf = (db: Db, topicId: number) =>
  db.all("SELECT id, title, author, edition, why, state, source_id FROM wants WHERE topic_id=? ORDER BY state='open' DESC, id DESC LIMIT 20", topicId) as { id: number; title: string; author: string; edition: string; why: string; state: "open" | "got" | "declined"; source_id: number | null }[];
/** As agents read it, so that nobody asks twice. */
export const booksText = (db: Db, topicId: number) => wantsOf(db, topicId).map((w) => {
  const name = `"${w.title}"${w.author ? ` by ${w.author}` : ""}${w.edition ? `, ${w.edition}` : ""}`;
  return `- ${name}: ${w.state === "got" ? `there now as source ${w.source_id}` : w.state === "declined" ? "they don't have it and won't get it, so do without" : "asked for, not there yet. Go on without it until it comes"}`;
}).join("\n");

/** The last book that was opened, because every picture in it is asked for by itself. */
let shelf: { file: string; zip: Zip; clock: NodeJS.Timeout } | null = null;
function opened(file: string): Zip {
  if (shelf) clearTimeout(shelf.clock);
  const zip = shelf?.file === file ? shelf.zip : new Zip(readFileSync(dataPath("files", basename(file))));
  shelf = { file, zip, clock: setTimeout(() => { shelf = null; }, 2 * 60_000).unref() };
  return zip;
}
const PICTURES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };

export function bookRoutes(r: Router, app: App) {
  const { db } = app;
  const topic = (s: string) => topicBy(db, s);
  const source = (s: string): Row => {
    const x = db.get("SELECT * FROM sources WHERE id=?", idOf(s));
    if (!x) throw new Refused("This source doesn't exist.");
    if (openSession(db, x.topic_id)?.mode === "assessment") throw new Refused("Sources stay closed during the assessment.");
    return x;
  };
  r.on("POST", "/api/topics/:id/sources", async ({ params, body }) => {
    const t = topic(params[0]);
    if (body.from) {
      const s = source(String(body.from)), id = copySource(db, s.id, t.id);
      app.topicChanged(t.id);
      return { id, title: s.title as string };
    }
    const l = body.url ? await load(textOf(body.url, 4000)).catch((e: Error) => { throw new Refused(e.message); }) : await pasted(String(body.title ?? ""), textOf(body.text, 5_000_000));
    if (!body.url && !l.doc.words) throw new Refused("Paste some text first.");
    const id = store(db, t.id, l, { addedBy: "learner" });
    app.topicChanged(t.id);
    return { id, title: db.get("SELECT title FROM sources WHERE id=?", id)!.title as string };
  });
  /** Any file that can be read. `want`: the book that was asked for. */
  r.on("POST", "/api/topics/:id/file", async ({ params, query, raw }) => {
    const t = topic(params[0]), name = basename(query.get("name") ?? "file"), want = db.get("SELECT id FROM wants WHERE id=? AND topic_id=?", Number(query.get("want")) || 0, t.id);
    const l = await fromFile(name, raw).catch((e: Error) => { throw new Refused(e.message); });
    const id = store(db, t.id, l, { addedBy: "learner" });
    if (want) db.update("wants", want.id, { state: "got", source_id: id, updated_at: now() });
    app.topicChanged(t.id);
    return { id, title: l.doc.title, words: l.doc.words, kind: l.kind };
  });
  r.on("PATCH", "/api/wants/:id", ({ params, body }) => {
    const w = db.get("SELECT * FROM wants WHERE id=?", idOf(params[0]));
    if (!w) throw new Refused("Nobody asks for this book any more.");
    if (["open", "declined"].includes(body.state)) db.update("wants", w.id, { state: body.state, updated_at: now() });
    app.topicChanged(w.topic_id);
    return {};
  });
  r.on("GET", "/api/topics/:id/find", ({ params, query }) => searchPassages(db, topic(params[0]).id, query.get("q") ?? "", 12).map((h) => ({ ...h, text: h.text.slice(0, 260) })));
  r.on("GET", "/api/sources", () => db.all("SELECT s.id, s.topic_id, s.kind, s.title, s.url, s.byline, s.why, s.state, s.words, s.opened_at, s.created_at, t.title topic FROM sources s JOIN topics t ON t.id=s.topic_id WHERE s.state='ready' ORDER BY s.id DESC"));
  r.on("GET", "/api/sources/:id", ({ params }) => {
    const s = source(params[0]);
    if (!s.opened_at && s.state === "ready") db.update("sources", s.id, { opened_at: now() });
    const { file, outline, ...rest } = s;
    return { ...rest, hasFile: !!file, outline: JSON.parse(outline), parts: db.all("SELECT position, title FROM parts WHERE source_id=? ORDER BY position", s.id).map((p) => p.title as string), marks: marksOf(db, s.id) };
  });
  r.on("GET", "/api/sources/:id/part/:n", ({ params }) => {
    const p = db.get("SELECT html FROM parts WHERE source_id=? AND position=?", source(params[0]).id, Number(params[1]) || 0);
    if (!p) throw new Refused("This book has no such part.");
    return { html: p.html as string };
  });
  /** A picture inside a book. */
  r.on("GET", "/api/sources/:id/in/:path", ({ params, res }) => {
    const s = source(params[0]), type = PICTURES[/\.(\w+)$/.exec(params[1])?.[1].toLowerCase() ?? ""], zip = type && s.file ? opened(s.file) : null;
    if (!zip?.has(params[1])) throw new Refused("This picture is missing in the book.");
    const data = zip.read(params[1]);
    res.writeHead(200, { "content-type": type!, "content-length": data.length, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
    res.end(data);
    return HANDLED;
  });
  r.on("GET", "/api/sources/:id/file", ({ params, req, res }) => {
    const s = source(params[0]);
    if (!s.file || !sendFile({ req, res }, dataFolder("files"), basename(s.file), { "content-disposition": "inline", "cache-control": "private, max-age=3600" })) throw new Refused("The file is gone.");
    return HANDLED;
  });
  r.on("PATCH", "/api/sources/:id", ({ params, body }) => {
    const s = db.get("SELECT id, topic_id FROM sources WHERE id=?", idOf(params[0])), row: Row = {};
    if (!s) throw new Refused("This source doesn't exist.");
    if (body.state === "ready") row.state = "ready";
    if (typeof body.title === "string" && body.title.trim()) row.title = body.title.trim().slice(0, 300);
    if (typeof body.place === "string") row.place = body.place.slice(0, 60);
    db.update("sources", s.id, row);
    if (row.state || row.title) app.topicChanged(s.topic_id);
    return {};
  });
  r.on("DELETE", "/api/sources/:id", ({ params }) => {
    const s = source(params[0]);
    db.run("DELETE FROM sources WHERE id=?", s.id);
    db.run("UPDATE wants SET state='open', source_id=NULL WHERE source_id=?", s.id);
    if (s.file && !db.get("SELECT 1 FROM sources WHERE file=?", s.file)) { if (shelf?.file === s.file) shelf = null; rmSync(dataPath("files", basename(s.file)), { force: true }); }
    app.topicChanged(s.topic_id);
    return {};
  });

  r.on("POST", "/api/sources/:id/marks", ({ params, body }) => {
    const s = source(params[0]), quote = textOf(body.quote, 20_000).trim();
    if (!quote) throw new Refused("Select some text first.");
    const id = addMark(db, s, { anchor: String(body.anchor ?? "").slice(0, 20), at: Number.isInteger(body.at) ? body.at : -1, quote, colour: COLOURS.includes(body.colour) ? body.colour : "yellow", note: String(body.note ?? "").trim().slice(0, 20_000), by: "learner" });
    return { id, marks: marksOf(db, s.id) };
  });
  const mark = (v: string): Row => { const m = db.get("SELECT * FROM marks WHERE id=?", idOf(v)); if (!m) throw new Refused("This mark is gone."); return m; };
  r.on("PATCH", "/api/marks/:id", ({ params, body }) => {
    const m = mark(params[0]), row: Row = { updated_at: now() };
    if (COLOURS.includes(body.colour)) row.colour = body.colour;
    // What the tutor wrote in the margin stays theirs. The learner can remove it.
    if (typeof body.note === "string" && m.by === "learner") row.note = body.note.trim().slice(0, 20_000);
    db.update("marks", m.id, row);
    return { marks: marksOf(db, m.source_id) };
  });
  r.on("DELETE", "/api/marks/:id", ({ params }) => { const m = mark(params[0]); db.run("DELETE FROM marks WHERE id=?", m.id); return { marks: marksOf(db, m.source_id) }; });
}
