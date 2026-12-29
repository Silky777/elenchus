import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { App } from "./app.ts";
import { syncCards } from "./cards.ts";
import { dataPath } from "./config.ts";
import { now, type Db, type Row } from "./db.ts";
import type { Router } from "./http.ts";
import { coveredTopics, idOf, textOf, topicBy, uncovered } from "./params.ts";
import { Refused } from "./tools.ts";
import { excerptOf, linksIn, noteTitle, renameLinks, sameTitle, tagsIn } from "../shared/markup.ts";

/** The notebook: notes with titles that link to each other and to everything else that has a name. */

const titled = (n: Row) => noteTitle({ title: n.title, text: n.text, quote: n.quote });
/** What a list shows of a note. The text itself comes when the note is opened. */
export const noteRow = (n: Row) => ({
  id: n.id as number, topicId: n.topic_id as number, topic: (n.topic ?? "") as string, kind: n.kind as string, title: titled(n), pinned: !!n.pinned, updatedAt: n.updated_at as string,
  excerpt: excerptOf({ title: n.title, text: n.text, quote: n.quote }), tags: tagsIn(n.text), source: (n.source ?? null) as string | null, words: n.text.trim() ? n.text.trim().split(/\s+/).length as number : 0,
});
/** `covered`: a question waits in its topic, so what it says stays out of sight. */
export type NoteRow = ReturnType<typeof noteRow> & { covered?: boolean };
const LIST = "SELECT n.*, t.title topic, s.title source FROM notes n JOIN topics t ON t.id=n.topic_id LEFT JOIN sources s ON s.id=n.source_id";
export const notesOf = (db: Db, topicId: number, limit = 300) => db.all(`${LIST} WHERE n.topic_id=? ORDER BY n.pinned DESC, n.updated_at DESC LIMIT ?`, topicId, limit).map(noteRow);

export function findNotes(db: Db, q: string, topicId: number | null): NoteRow[] {
  const tags = [...q.matchAll(/#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[1].toLowerCase()), words = q.replace(/#[\p{L}\p{N}_/-]+/gu, " ").toLowerCase().split(/\s+/).filter(Boolean), hidden = coveredTopics(db);
  return db.all(`${LIST} WHERE (?1 IS NULL OR n.topic_id=?1) ORDER BY n.pinned DESC, n.updated_at DESC`, topicId).filter((n) => {
    if (hidden.has(n.topic_id) && words.length) return false; // finding a word in it would already tell
    const all = `${n.title} ${n.text} ${n.quote} ${n.topic} ${n.source ?? ""}`.toLowerCase(), own = tags.length ? tagsIn(n.text).map((t) => t.toLowerCase()) : [];
    return words.every((w) => all.includes(w)) && tags.every((t) => own.some((o) => o === t || o.startsWith(`${t}/`)));
  }).slice(0, 500).map((n) => (hidden.has(n.topic_id) ? { ...noteRow(n), excerpt: "", covered: true } : noteRow(n)));
}

/** Everything that a [[link]] can mean. Titles only, so it is small even for years of work. */
export function indexOf(db: Db) {
  const row = (type: string) => (r: Row) => ({ type, id: r.id as number, topicId: (r.topic_id ?? r.id) as number, title: r.title as string, topic: (r.topic ?? "") as string });
  const of = (table: string, where: string) => db.all(`SELECT x.id, x.topic_id, x.title, t.title topic FROM ${table} x JOIN topics t ON t.id=x.topic_id WHERE ${where}`);
  return [
    ...db.all(LIST).map((n) => ({ ...row("note")(n), title: titled(n) })), ...of("sources", "x.state='ready'").map(row("source")),
    ...of("skills", "x.retired=0").map(row("skill")), ...of("units", "x.state<>'gone'").map(row("unit")), ...db.all("SELECT id, title FROM topics").map(row("topic")),
  ];
}

function backlinks(db: Db, n: Row) {
  const title = titled(n), hidden = coveredTopics(db);
  return db.all(`${LIST} WHERE n.id<>? AND n.text LIKE '%[[%' ORDER BY n.updated_at DESC`, n.id).filter((x) => !hidden.has(x.topic_id)).flatMap((x) => {
    const link = linksIn(x.text).find((l) => sameTitle(l.target, title));
    if (!link) return [];
    const from = x.text.lastIndexOf("\n", link.from) + 1, to = x.text.indexOf("\n", link.to);
    return [{ id: x.id as number, title: titled(x), topic: x.topic as string, line: (x.text as string).slice(from, to < 0 ? undefined : to).slice(0, 240) }];
  });
}

export function addNote(db: Db, topicId: number, n: { title?: string; text?: string; quote?: string; sourceId?: number | null; anchor?: string }): number {
  const row = { title: (n.title ?? "").replace(/[[\]|#\n]/g, " ").trim().slice(0, 200), text: (n.text ?? "").slice(0, 200_000), quote: (n.quote ?? "").slice(0, 5000) };
  if (!row.title && !row.text.trim() && !row.quote.trim()) throw new Refused("Write something first.");
  const id = db.insert("notes", { topic_id: topicId, kind: row.quote ? "passage" : "note", ...row, source_id: n.sourceId ?? null, anchor: n.anchor ?? "", created_at: now(), updated_at: now() });
  syncCards(db, id);
  return id;
}

/** Files for Obsidian or any other editor: a folder for each topic, a file for each note. Written anew each time. */
export function writeVault(db: Db): { folder: string; notes: number } {
  const folder = dataPath("vault"), clean = (s: string) => s.replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g, " ").replace(/\s+/g, " ").replace(/^\.+|[. ]+$/g, "").trim().slice(0, 100) || "Untitled";
  // Only what this app wrote is replaced. Files that were changed or added since then are kept aside.
  const made = join(folder, ".elenchus");
  if (existsSync(folder)) {
    const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !f.parentPath.includes(".obsidian")).map((f) => join(f.parentPath, f.name));
    const since = existsSync(made) ? statSync(made).mtimeMs + 1000 : 0;
    if (files.some((f) => statSync(f).mtimeMs > since)) renameSync(folder, `${folder}-${now().slice(0, 19).replace(/:/g, "-")}`);
    else for (const f of readdirSync(folder)) if (f !== ".obsidian") rmSync(join(folder, f), { recursive: true, force: true });
  }
  mkdirSync(folder, { recursive: true });
  const used = new Set<string>(), pictures = new Set<string>();
  const notes = db.all(`${LIST} ORDER BY n.id`);
  for (const n of notes) {
    const dir = join(folder, clean(n.topic)), name = clean(titled(n));
    let path = join(dir, `${name}.md`);
    for (let i = 2; used.has(path.toLowerCase()); i++) path = join(dir, `${name} ${i}.md`);
    used.add(path.toLowerCase());
    mkdirSync(dir, { recursive: true });
    const quote = n.quote ? `> [!quote]${n.source ? ` ${n.source}` : ""}\n> ${n.quote.replace(/\n/g, "\n> ")}\n\n` : "";
    writeFileSync(path, `---\ncreated: ${n.created_at.slice(0, 10)}\nupdated: ${n.updated_at.slice(0, 10)}\n---\n${quote}${n.text}\n`);
    for (const l of linksIn(n.text)) if (l.embed && /\.(png|jpe?g|gif|webp)$/i.test(l.target)) pictures.add(basename(l.target));
  }
  for (const p of pictures) if (existsSync(dataPath("files", p))) { mkdirSync(join(folder, "Pictures"), { recursive: true }); copyFileSync(dataPath("files", p), join(folder, "Pictures", p)); }
  writeFileSync(made, "Written by Elenchus. The notes here are replaced each time you write them out, so change them in the app.\n");
  return { folder, notes: notes.length };
}

export function noteRoutes(r: Router, app: App) {
  const { db } = app;
  const note = (v: string): Row => { const n = db.get(`${LIST} WHERE n.id=?`, idOf(v)); if (!n) throw new Refused("This note doesn't exist any more."); return n; };
  const changed = (topicId: number) => { app.topicChanged(topicId); app.emit({ type: "index" }); };
  r.on("GET", "/api/index", () => indexOf(db));
  r.on("GET", "/api/notes", ({ query }) => findNotes(db, query.get("q") ?? "", Number(query.get("topic")) || null));
  r.on("GET", "/api/notes/:id", ({ params }) => {
    const n = note(params[0]);
    uncovered(db, n.topic_id, "This note");
    return { ...noteRow(n), given: n.title as string, text: n.text as string, quote: n.quote as string, sourceId: n.source_id as number | null, anchor: n.anchor as string, createdAt: n.created_at as string, backlinks: backlinks(db, n), cards: db.get("SELECT count(*) n FROM cards WHERE note_id=? AND state<>'gone'", n.id)!.n as number };
  });
  r.on("POST", "/api/topics/:id/notes", ({ params, body }) => {
    const t = topicBy(db, params[0]), id = addNote(db, t.id, { title: String(body.title ?? ""), text: String(body.text ?? ""), quote: String(body.quote ?? ""), sourceId: body.sourceId ?? null, anchor: String(body.anchor ?? "") });
    changed(t.id);
    return { id };
  });
  // Files from Obsidian or elsewhere. A note that is here already, word for word, isn't added twice.
  r.on("POST", "/api/topics/:id/notes/files", ({ params, body }) => {
    const t = topicBy(db, params[0]), have = db.all("SELECT title, text FROM notes WHERE topic_id=?", t.id);
    let added = 0;
    db.tx(() => {
      for (const f of (Array.isArray(body.files) ? body.files : []).slice(0, 2000)) {
        const text = String(f.text ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n+/, "").trimEnd();
        let title = String(f.title ?? "").replace(/[[\]|#\n]/g, " ").trim();
        if (!title && !text || have.some((n) => sameTitle(n.title, title) && n.text.trimEnd() === text)) continue;
        for (let k = 2, first = title; have.some((n) => sameTitle(n.title, title)); k++) title = `${first} ${k}`;
        addNote(db, t.id, { title, text });
        have.push({ title, text });
        added++;
      }
    });
    if (added) changed(t.id);
    return { added };
  });
  r.on("PATCH", "/api/notes/:id", ({ params, body }) => {
    const n = note(params[0]), row: Row = {}, before = titled(n);
    if (typeof body.text === "string") row.text = textOf(body.text);
    if (typeof body.title === "string") row.title = body.title.replace(/[[\]|#\n]/g, " ").trim().slice(0, 200);
    if (typeof body.pinned === "boolean") row.pinned = body.pinned ? 1 : 0;
    if (body.topicId) row.topic_id = topicBy(db, body.topicId).id;
    if (row.text !== undefined || row.title !== undefined) row.updated_at = now();
    const after = titled({ ...n, ...row });
    db.tx(() => {
      db.update("notes", n.id, row);
      if (row.topic_id) db.run("UPDATE cards SET topic_id=? WHERE note_id=?", row.topic_id, n.id);
      // Only a title that was given moves the links. A first line changes with every letter.
      if (row.title !== undefined && row.title && !sameTitle(before, after))
        for (const x of db.all("SELECT id, text FROM notes WHERE text LIKE '%[[%'")) { const text = renameLinks(x.text, before, after); if (text !== x.text) db.update("notes", x.id, { text }); }
      if (row.text !== undefined) syncCards(db, n.id);
    });
    // While someone types, the lists hear of it only when something in them changes.
    if (before !== after || row.pinned !== undefined || row.topic_id) changed(row.topic_id ?? n.topic_id);
    return { title: after, cards: db.get("SELECT count(*) n FROM cards WHERE note_id=? AND state<>'gone'", n.id)!.n };
  });
  r.on("DELETE", "/api/notes/:id", ({ params }) => {
    const n = note(params[0]);
    db.tx(() => { db.run("DELETE FROM cards WHERE note_id=? AND reps=0", n.id); db.run("UPDATE cards SET note_id=NULL WHERE note_id=?", n.id); db.run("DELETE FROM notes WHERE id=?", n.id); });
    changed(n.topic_id);
    return {};
  });
  r.on("POST", "/api/vault", () => writeVault(db));
}
export type NoteView = NoteRow & { given: string; text: string; quote: string; sourceId: number | null; anchor: string; createdAt: string; backlinks: ReturnType<typeof backlinks>; cards: number };
