import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import type { App } from "./app.ts";
import { dataFolder, dataPath } from "./config.ts";
import { now, type Db, type Row } from "./db.ts";
import { HANDLED, type Router } from "./http.ts";
import { topicBy } from "./params.ts";
import { decodeText, Zip } from "./sources/zip.ts";
import { Refused } from "./tools.ts";

/** Memory cards from Anki and back: whole decks (.apkg, .colpkg) with their schedule, or plain lists. */

const MOST = 20_000;
const DAY = 86400_000;
export interface Coming { front: string; back: string; stability?: number; difficulty?: number; lastAt?: string; dueAt?: string; reps?: number; lapses?: number }

const entity = (s: string) => s.replace(/&#x([\da-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&(nbsp|lt|gt|quot|amp);/g, (_, n) => ({ nbsp: " ", lt: "<", gt: ">", quot: '"', amp: "&" })[n as string]!);
/** The HTML of an Anki field as Markdown. `picture` says where a picture is kept now. */
export function toMarkdown(html: string, picture: (name: string) => string | null = () => null): string {
  return entity(html
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, "").replace(/\[sound:[^\]]*\]/g, "").replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<anki-mathjax\b([^>]*)>([\s\S]*?)<\/anki-mathjax>/gi, (_, a, tex) => (/block="true"/.test(a) ? `$$${tex}$$` : `$${tex}$`))
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, tex) => `$${tex.trim()}$`).replace(/\\\[([\s\S]*?)\\\]/g, (_, tex) => `$$${tex.trim()}$$`).replace(/\[(\$\$?)\]([\s\S]*?)\[\/\1\]/g, "$1$2$1").replace(/\[latex\]([\s\S]*?)\[\/latex\]/g, "$1")
    .replace(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi, (_, a, b, c) => { let name = a ?? b ?? c; try { name = decodeURIComponent(name); } catch {} const at = picture(name); return at ? `\n![](${at})\n` : ""; })
    .replace(/<br\b[^>]*>/gi, "\n").replace(/<hr\b[^>]*>/gi, "\n").replace(/<li\b[^>]*>/gi, "\n- ").replace(/<\/(div|p|tr|h\d|ul|ol|li|table|blockquote)>|<(div|p|tr|h\d|table|blockquote)\b[^>]*>/gi, "\n").replace(/<\/t[dh]>/gi, " ")
    .replace(/<(b|strong)\b[^>]*>(\s*)([\s\S]*?)(\s*)<\/\1>/gi, (_, _t, a, x, z) => (x ? `${a}**${x}**${z}` : "")).replace(/<(i|em)\b[^>]*>(\s*)([\s\S]*?)(\s*)<\/\1>/gi, (_, _t, a, x, z) => (x ? `${a}*${x}*${z}` : "")).replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
    .replace(/<\/?[a-z][^>]*>/gi, "")).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

interface Kind { cloze: boolean; fields: string[]; templates: { q: string; a: string }[] }
/** Fills a card template the way Anki does: fields, conditions, clozes. */
export function render(template: string, kind: Kind, values: string[], ord: number, front = "", back = false): string {
  const value = (name: string) => values[kind.fields.indexOf(name.trim())] ?? "";
  const cloze = (text: string) => {
    let hit = false;
    const out = text.replace(/\{\{c(\d+)::([\s\S]*?)(?:::([^{}]*?))?\}\}/g, (_, n, answer, hint) => { if (Number(n) !== ord + 1) return answer; hit = true; return back ? `<b>${answer}</b>` : `[${hint || "…"}]`; });
    return hit ? out : "";
  };
  let out = template;
  for (let was = ""; was !== out;) { was = out; out = out.replace(/\{\{([#^])([^{}]+)\}\}([\s\S]*?)\{\{\/\2\}\}/g, (_, sign, name, inner) => ((sign === "#") === !!value(name).trim() ? inner : "")); }
  return out.replace(/\{\{([^{}]+)\}\}/g, (_, tag: string) => {
    if (tag.trim() === "FrontSide") return front;
    const parts = tag.split(":"), name = parts.pop()!, how = parts.map((p) => p.trim());
    if (how.includes("cloze")) return cloze(value(name));
    return how.includes("type") || how.some((h) => h.startsWith("tts")) ? "" : value(name);
  });
}
/** The text fields of a protocol buffer message by their number. */
function strings(b: Uint8Array): Map<number, string | number> {
  const out = new Map<number, string | number>();
  let i = 0;
  const number = () => { let n = 0, shift = 1; for (;;) { const c = b[i++]; n += (c & 127) * shift; if (!(c & 128) || i > b.length) return n; shift *= 128; } };
  while (i < b.length) {
    const key = number(), field = Math.floor(key / 8), type = key % 8;
    if (type === 0) out.set(field, number());
    else if (type === 2) { const n = number(); out.set(field, Buffer.from(b.subarray(i, i + n)).toString("utf8")); i += n; }
    else if (type === 5) i += 4; else if (type === 1) i += 8; else break;
  }
  return out;
}

function kindsOf(anki: DatabaseSync): Map<string, Kind> {
  const out = new Map<string, Kind>(), models = (anki.prepare("SELECT models FROM col").get() as Row | undefined)?.models as string | undefined;
  if (models && models.length > 2) {
    for (const [id, m] of Object.entries(JSON.parse(models) as Record<string, Row>)) out.set(id, { cloze: m.type === 1, fields: m.flds.map((f: Row) => f.name), templates: m.tmpls.map((t: Row) => ({ q: t.qfmt, a: t.afmt })) });
    return out;
  }
  const all = (sql: string) => { const s = anki.prepare(sql); s.setReadBigInts(true); return s.all() as Row[]; };
  for (const t of all("SELECT id, config FROM notetypes")) out.set(String(t.id), { cloze: strings(t.config).get(1) === 1, fields: [], templates: [] });
  for (const f of all("SELECT ntid, ord, name FROM fields")) { const k = out.get(String(f.ntid)); if (k) k.fields[Number(f.ord)] = f.name; }
  for (const t of all("SELECT ntid, ord, config FROM templates")) { const k = out.get(String(t.ntid)), c = strings(t.config); if (k) k.templates[Number(t.ord)] = { q: String(c.get(1) ?? ""), a: String(c.get(2) ?? "") }; }
  return out;
}

const PICTURE = /\.(png|jpe?g|gif|webp)$/i;
export function fromAnki(body: Buffer): Coming[] {
  const zip = new Zip(body), name = ["collection.anki21b", "collection.anki21", "collection.anki2"].find((n) => zip.has(n));
  if (!name) throw new Error("This isn't a deck that Anki exported.");
  const zstd = (b: Buffer) => (b.length > 4 && b.readUInt32LE(0) === 0xfd2fb528 ? zstdDecompressSync(b, { maxOutputLength: 1_000_000_000 }) : b);
  const path = dataPath("run", `anki-${randomUUID()}.db`);
  dataFolder("run");
  writeFileSync(path, name.endsWith("b") ? zstd(zip.read(name)) : zip.read(name));
  // Pictures are kept under numbers, with a list of their names.
  const media = new Map<string, string>(), kept = new Map<string, string | null>();
  if (zip.has("media")) {
    const list = zstd(zip.read("media"));
    try { for (const [n, file] of Object.entries(JSON.parse(list.toString("utf8")) as Record<string, string>)) media.set(file, n); }
    catch {
      let i = 0, n = 0;
      while (i < list.length && list[i] === 0x0a) { let len = 0, shift = 1; i++; for (;;) { const c = list[i++]; len += (c & 127) * shift; if (!(c & 128)) break; shift *= 128; } const file = strings(list.subarray(i, i + len)).get(1); if (file) media.set(String(file), String(n)); n++; i += len; }
    }
  }
  const picture = (file: string) => {
    if (!kept.has(file)) {
      const at = media.get(file), ext = PICTURE.exec(file)?.[1].toLowerCase().replace("jpeg", "jpg");
      let to: string | null = null;
      if (at && ext && zip.has(at)) { to = `${randomUUID()}.${ext}`; writeFileSync(dataPath("files", to), zstd(zip.read(at))); }
      kept.set(file, to && `/api/images/${to}`);
    }
    return kept.get(file)!;
  };
  const anki = new DatabaseSync(path, { readOnly: true });
  try {
    const kinds = kindsOf(anki), start = Number((anki.prepare("SELECT crt FROM col").get() as Row).crt) * 1000, out: Coming[] = [];
    const query = anki.prepare("SELECT c.ord, c.type, c.queue, c.due, c.odue, c.ivl, c.factor, c.reps, c.lapses, c.data, CAST(n.mid AS TEXT) mid, n.flds FROM cards c JOIN notes n ON n.id=c.nid ORDER BY c.due, c.id LIMIT ?");
    for (const c of query.iterate(MOST) as Iterable<Row>) {
      const kind = kinds.get(c.mid), template = kind?.templates[kind.cloze ? 0 : c.ord], values = String(c.flds).split("\x1f");
      if (!kind || !template) continue;
      const q = render(template.q, kind, values, c.ord), rest = kind.cloze ? template.a : template.a.replace(/\{\{FrontSide\}\}/g, "").replace(/^[\s\S]*?<hr[^>]*id=["']?answer["']?[^>]*>/i, "");
      const front = toMarkdown(q, picture), back = toMarkdown(render(rest, kind, values, c.ord, "", true), picture);
      if (!front || !back) continue;
      const card: Coming = { front: front.slice(0, 5000), back: back.slice(0, 10_000) };
      if (c.type === 2 && c.ivl > 0) {
        let own: Row = {};
        try { own = JSON.parse(c.data || "{}"); } catch {}
        const due = start + (c.odue || c.due) * DAY, last = Math.min(due - c.ivl * DAY, Date.now());
        Object.assign(card, { stability: own.s ?? c.ivl, difficulty: own.d ?? Math.min(10, Math.max(1, 11 - (c.factor || 2500) / 400)), lastAt: new Date(last).toISOString(), dueAt: new Date(due).toISOString(), reps: Math.max(1, c.reps), lapses: c.lapses });
      }
      out.push(card);
    }
    return out;
  } finally { anki.close(); rmSync(path, { force: true }); }
}

/** One card on each line, front and back apart by a tab, a semicolon or a comma. Quotes hold what has line ends in it. */
export function fromList(text: string): Coming[] {
  const named = /^#separator:(.+)$/im.exec(text)?.[1].trim().toLowerCase(), html = !/^#html:false/im.test(text), body = text.replace(/^\uFEFF?(?:#[^\n]*\n)*/, "");
  const first = body.split("\n", 1)[0], sep = named ? ({ tab: "\t", comma: ",", semicolon: ";", pipe: "|", space: " ", colon: ":" })[named] ?? named : ["\t", ";", ","].find((s) => first.includes(s)) ?? "\t";
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quoted) { if (c !== '"') cell += c; else if (body[i + 1] === '"') { cell += c; i++; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (body.startsWith(sep, i)) { row.push(cell); cell = ""; i += sep.length - 1; }
    else if (c === "\n") { rows.push([...row, cell]); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  const read = (s: string) => (html && /<[a-z/][^>]*>|&\w+;/i.test(s) ? toMarkdown(s) : s.trim());
  return rows.slice(0, MOST).map((r) => ({ front: read(r[0] ?? ""), back: read(r[1] ?? "") })).filter((c) => c.front && c.back);
}

/** A card with the same front stays as it is, with its schedule. */
export function takeIn(db: Db, topicId: number, cards: Coming[]): { added: number; same: number } {
  let added = 0;
  db.tx(() => {
    const have = new Set(db.all("SELECT lower(front) f FROM cards WHERE topic_id=? AND state<>'gone'", topicId).map((c) => c.f as string));
    for (const c of cards) {
      const key = c.front.toLowerCase();
      if (have.has(key)) continue;
      have.add(key);
      added++;
      db.insert("cards", { topic_id: topicId, front: c.front, back: c.back, origin: "anki", stability: c.stability ?? null, difficulty: c.difficulty ?? null, last_at: c.lastAt ?? null, due_at: c.dueAt ?? null, reps: c.reps ?? 0, lapses: c.lapses ?? 0, created_at: now(), updated_at: now() });
    }
  });
  return { added, same: cards.length - added };
}
const cell = (s: string) => (/[\t\n"]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
export const toList = (cards: { front: string; back: string }[]) => `#separator:tab\n#html:false\n${cards.map((c) => `${cell(c.front)}\t${cell(c.back)}`).join("\n")}\n`;

export function ankiRoutes(r: Router, app: App) {
  r.on("POST", "/api/topics/:id/cards/import", ({ params, query, raw }) => {
    const t = topicBy(app.db, params[0]), name = query.get("name") ?? "";
    let cards: Coming[];
    try { cards = /\.(apkg|colpkg)$/i.test(name) || raw.subarray(0, 2).toString("latin1") === "PK" ? fromAnki(raw) : fromList(decodeText(raw)); }
    catch (e) { if (e instanceof Refused) throw e; console.error("[anki]", e); throw new Refused(`This file can't be taken in. ${e instanceof Error ? e.message : ""}`.trim()); }
    if (!cards.length) throw new Refused("There are no cards in this file. A list needs one card on each line, front and back apart by a tab, a semicolon or a comma.");
    const done = takeIn(app.db, t.id, cards);
    app.topicChanged(t.id);
    app.emit({ type: "topics" });
    return done;
  });
  r.on("GET", "/api/cards/export", ({ query, res }) => {
    const topic = Number(query.get("topic")) || null, cards = app.db.all("SELECT front, back FROM cards WHERE state<>'gone' AND (?1 IS NULL OR topic_id=?1) ORDER BY id", topic) as { front: string; back: string }[];
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "content-disposition": 'attachment; filename="cards.txt"' });
    res.end(toList(cards));
    return HANDLED;
  });
}
