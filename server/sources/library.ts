import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dataPath } from "../config.ts";
import { now, type Db, type Row } from "../db.ts";
import { extract, type Extracted } from "./extract.ts";
import { decode, fetchPublic } from "./fetch.ts";
import { decodeText, Zip } from "./zip.ts";
import { chaptersOf, type Chapter, type Section } from "../../shared/book.ts";

export interface Loaded { kind: string; url: string; doc: Extracted; file: string }

const video = (url: string) => /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/.exec(url)?.[1];
const none = (title: string, byline = ""): Extracted => ({ title, byline, html: "", sections: [], passages: [], words: 0 });

/** Fetches an address and turns it into something that can be read, searched and cited. */
export async function load(address: string): Promise<Loaded> {
  const url = address.trim();
  const id = video(url);
  if (id) {
    const r = await fetchPublic(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`, { accept: "application/json" })
      .catch(() => { throw new Error("This video doesn't exist or can't be embedded."); });
    const o = JSON.parse(decode(r));
    return { kind: "video", url: `https://www.youtube.com/watch?v=${id}`, doc: none(o.title, o.author_name), file: "" };
  }
  const paper = /arxiv\.org\/(?:abs|pdf|html)\/([\w.-]+?\/?\d+(?:\.\d+)?(?:v\d+)?)(?:\.pdf)?(?:[?#].*)?$/.exec(url)?.[1];
  if (paper) {
    // The web version reads better than the PDF, but only newer papers have one.
    try {
      const got = await page(`https://arxiv.org/html/${paper}`);
      if (got.doc.words > 500) return { ...got, kind: "paper", url: `https://arxiv.org/abs/${paper}` };
    } catch {}
    const pdf = await page(`https://arxiv.org/pdf/${paper}`);
    if (!pdf.doc.title) pdf.doc.title = `arXiv ${paper}`;
    return { ...pdf, url: `https://arxiv.org/abs/${paper}` };
  }
  return page(url);
}

async function page(url: string): Promise<Loaded> {
  const got = await fetchPublic(url);
  if (got.type.includes("pdf") || got.body.subarray(0, 5).toString("latin1") === "%PDF-") return pdf(got.body, got.url);
  if (/^(text\/(plain|markdown)|application\/json)/.test(got.type)) return { kind: "web", url: got.url, file: "", doc: titled(await extract({ kind: "text", text: decode(got) }), got.url) };
  if (!got.type.includes("html") && !/^\s*</.test(got.body.subarray(0, 200).toString("latin1"))) throw new Error("That link is neither a web page nor a PDF.");
  const doc = await extract({ kind: "html", html: decode(got), url: got.url });
  if (doc.words < 60) throw new Error(`Only ${doc.words} words could be read. The page may need a sign-in or build itself with scripts.`);
  return { kind: /\bwikipedia\.org\//.test(got.url) ? "wikipedia" : "web", url: got.url, doc, file: "" };
}

export async function pdf(body: Buffer, url: string, name = ""): Promise<Loaded> {
  if (body.subarray(0, 1024).indexOf("%PDF-") < 0) throw new Error("That file isn't a PDF.");
  const doc = await extract({ kind: "pdf", data: new Uint8Array(body) }, 6);
  const file = `${randomUUID()}.pdf`;
  writeFileSync(dataPath("files", file), body);
  if (!doc.title || /^(untitled|microsoft word)/i.test(doc.title)) doc.title = name.replace(/\.pdf$/i, "") || decodeURIComponent(url.split("/").pop() ?? "").replace(/\.pdf.*$/i, "") || "PDF";
  return { kind: "pdf", url, doc, file };
}

const PROSE = /\.(txt|text|md|markdown)$/i;
/** A file of the learner's own: a book, a paper, a Word file, a saved page, a text or code. */
export async function fromFile(name: string, body: Buffer): Promise<Loaded> {
  const bare = name.replace(/\.[^.]+$/, ""), kept = (doc: Extracted, kind: string, file = ""): Loaded => { if (!doc.title) doc.title = bare; return { kind, url: "", doc, file }; };
  if (!body.length) throw new Error("This file is empty.");
  if (body.subarray(0, 1024).indexOf("%PDF-") >= 0) return pdf(body, "", name);
  if (body.readUInt32BE(0) === 0x504b0304) {
    const zip = new Zip(body);
    if (zip.has("META-INF/container.xml")) {
      const doc = await extract({ kind: "epub", data: new Uint8Array(body) }, 6), file = `${randomUUID()}.epub`;
      writeFileSync(dataPath("files", file), body);
      return kept(doc, "book", file);
    }
    if (zip.has("word/document.xml")) return kept(await extract({ kind: "docx", data: new Uint8Array(body) }, 3), "text");
    throw new Error("The app reads EPUB, PDF, Word, web pages and text. Save this file as one of these.");
  }
  if (/\.(mobi|azw3?|kfx|djvu?|doc|rtf|odt|pages)$/i.test(name) || /^(BOOKMOBI|TPZ)/.test(body.subarray(60, 68).toString("latin1"))) throw new Error(`${/\.(doc|rtf|odt|pages)$/i.test(name) ? "Save it as a Word file (.docx) or a PDF" : "Convert it to EPUB or PDF"}, and the app can read it. The free program Calibre does that for most books.`);
  if (body.subarray(0, 4000).includes(0) && !(body[0] === 0xff || body[0] === 0xfe)) throw new Error("This isn't a text. The app reads EPUB, PDF, Word, web pages and text. Pictures go into a message to the tutor.");
  const text = decodeText(body);
  if (/\.x?html?$/i.test(name) || /^\s*<(!doctype html|html)/i.test(text)) return kept(await extract({ kind: "html", html: text, url: "", whole: true }, 3), "text");
  // Code keeps its lines.
  const doc = await extract({ kind: "text", text: PROSE.test(name) || !/\.\w+$/.test(name) ? text : `\`\`\`\`${/\.(\w+)$/.exec(name)![1]}\n${text}\n\`\`\`\`` }, 3);
  if (!doc.words) throw new Error("There is no text in this file.");
  return kept(doc, "text");
}

const titled = (doc: Extracted, url: string) => { if (!doc.title) doc.title = decodeURIComponent(new URL(url).pathname.split("/").pop() || url); return doc; };

export async function pasted(title: string, text: string): Promise<Loaded> {
  const doc = await extract({ kind: "text", text });
  doc.title = title.trim() || text.trim().split("\n")[0].slice(0, 80);
  return { kind: "text", url: "", doc, file: "" };
}

/** Writes a loaded document into a topic's library. */
export function store(db: Db, topicId: number, l: Loaded, more: { why?: string; addedBy: string; state?: "ready" | "suggested" }): number {
  return db.tx(() => {
    const same = l.url ? db.get<{ id: number; state: string }>("SELECT id, state FROM sources WHERE topic_id=? AND url=?", topicId, l.url) : undefined;
    if (same) {
      if (same.state !== "ready" && more.state !== "suggested") db.update("sources", same.id, { state: "ready" });
      return same.id;
    }
    const id = db.insert("sources", {
      topic_id: topicId, kind: l.kind, title: l.doc.title || l.url, url: l.url, byline: l.doc.byline, why: more.why ?? "", state: more.state ?? "ready",
      html: l.doc.html, file: l.file, words: l.doc.words, outline: JSON.stringify(l.doc.sections), added_by: more.addedBy, created_at: now(),
    });
    l.doc.parts?.forEach((p, i) => db.insert("parts", { source_id: id, position: i, title: p.title, html: p.html }));
    for (const p of l.doc.passages) db.insert("passages", { source_id: id, topic_id: topicId, anchor: p.anchor, heading: p.heading, text: p.text });
    return id;
  });
}

/** Puts a source into another topic, with what the learner marked in it. The file itself is there once; it goes when no source needs it any more. */
export function copySource(db: Db, id: number, topicId: number): number {
  return db.tx(() => {
    const { id: _, ...s } = db.get("SELECT * FROM sources WHERE id=?", id)!;
    const same = db.get("SELECT id FROM sources WHERE topic_id=? AND ((url<>'' AND url=?) OR (file<>'' AND file=?))", topicId, s.url, s.file);
    if (same) return same.id as number;
    const to = db.insert("sources", { ...s, topic_id: topicId, state: "ready", why: "", added_by: "learner", created_at: now() });
    db.run("INSERT INTO parts(source_id, position, title, html) SELECT ?, position, title, html FROM parts WHERE source_id=?", to, id);
    db.run("INSERT INTO passages(source_id, topic_id, anchor, heading, text) SELECT ?, ?, anchor, heading, text FROM passages WHERE source_id=? ORDER BY id", to, topicId, id);
    db.run("INSERT INTO marks(topic_id, source_id, anchor, at, quote, colour, note, by, created_at, updated_at) SELECT ?, ?, anchor, at, quote, colour, note, by, created_at, updated_at FROM marks WHERE source_id=? AND by='learner' ORDER BY id", topicId, to, id);
    return to;
  });
}

export const outlineOf = (s: Row) => JSON.parse(s.outline || "[]") as Section[];
/** The chapters of a source, each with about how many words it has. */
export function contentsOf(db: Db, s: Row): (Chapter & { words: number })[] {
  const outline = outlineOf(s), chapters = chaptersOf(outline);
  if (!chapters.length) return [];
  const long = new Map(db.all("SELECT anchor, sum(length(text)) n FROM passages WHERE source_id=? GROUP BY anchor", s.id).map((r) => [r.anchor as string, r.n as number]));
  return chapters.map((c) => ({ ...c, words: Math.round(outline.slice(c.from, c.to + 1).reduce((n, o) => n + (long.get(o.anchor) ?? 0), 0) / 6) }));
}

export function searchPassages(db: Db, topicId: number, query: string, limit = 6): Row[] {
  const words = query.match(/[\p{L}\p{N}]+/gu)?.slice(0, 12) ?? [];
  if (!words.length) return [];
  const find = (glue: string) => db.all(
    `SELECT p.source_id, p.anchor, p.heading, p.text, s.title FROM passages_fts f JOIN passages p ON p.id=f.rowid JOIN sources s ON s.id=p.source_id
     WHERE passages_fts MATCH ? AND p.topic_id=? AND s.state='ready' ORDER BY rank LIMIT ?`, words.map((w) => `"${w}"`).join(glue), topicId, limit);
  const all = find(" ");
  return all.length ? all : find(" OR ");
}

export function sectionText(db: Db, sourceId: number, anchor: string): string {
  return db.all<{ text: string }>("SELECT text FROM passages WHERE source_id=? AND anchor=? ORDER BY id", sourceId, anchor).map((p) => p.text).join("\n\n");
}

