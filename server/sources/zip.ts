import { crc32, inflateRawSync, zstdDecompressSync } from "node:zlib";

/** Reads ZIP archives: EPUB, Word and Anki files are all of that kind. */
const MOST_FILES = 30_000;
/** A small archive can unpack into something that fills the memory. */
const LARGEST = 400_000_000;

interface Entry { name: string; method: number; packed: number; size: number; at: number; crc: number; locked: boolean }

export class Zip {
  #data: Buffer;
  #entries = new Map<string, Entry>();
  constructor(data: Buffer) {
    this.#data = data;
    const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0 || end + 22 > data.length) throw new Error("This file is damaged: its table of contents is missing.");
    let count = data.readUInt16LE(end + 10), at = data.readUInt32LE(end + 16);
    // Large archives keep the real numbers in a second table.
    const far = data.lastIndexOf(Buffer.from([0x50, 0x4b, 6, 6]), end);
    if ((count === 0xffff || at === 0xffffffff) && far >= 0) { count = Number(data.readBigUInt64LE(far + 32)); at = Number(data.readBigUInt64LE(far + 48)); }
    if (count > MOST_FILES) throw new Error("This file holds too many parts.");
    for (let i = 0; i < count; i++) {
      if (at + 46 > data.length || data.readUInt32LE(at) !== 0x02014b50) throw new Error("This file is damaged.");
      const flags = data.readUInt16LE(at + 8), names = data.readUInt16LE(at + 28), extra = data.readUInt16LE(at + 30), note = data.readUInt16LE(at + 32);
      const name = data.subarray(at + 46, at + 46 + names).toString("utf8").replaceAll("\\", "/");
      this.#entries.set(name, { name, method: data.readUInt16LE(at + 10), crc: data.readUInt32LE(at + 16), packed: data.readUInt32LE(at + 20), size: data.readUInt32LE(at + 24), at: data.readUInt32LE(at + 42), locked: !!(flags & 1) });
      at += 46 + names + extra + note;
    }
  }
  names() { return [...this.#entries.keys()]; }
  has(name: string) { return this.#entries.has(name); }
  read(name: string): Buffer {
    const e = this.#entries.get(name), d = this.#data;
    if (!e) throw new Error(`"${name}" is missing in this file.`);
    if (e.locked) throw new Error("This file is locked with a password.");
    if (e.size > LARGEST) throw new Error("A part of this file is too large.");
    if (e.at + 30 > d.length || d.readUInt32LE(e.at) !== 0x04034b50) throw new Error("This file is damaged.");
    const from = e.at + 30 + d.readUInt16LE(e.at + 26) + d.readUInt16LE(e.at + 28), packed = d.subarray(from, from + e.packed);
    const out = e.method === 0 ? packed : e.method === 8 ? inflateRawSync(packed, { maxOutputLength: LARGEST }) : e.method === 93 ? zstdDecompressSync(packed, { maxOutputLength: LARGEST }) : null;
    if (!out) throw new Error("This file is packed in a way that can't be read.");
    if (crc32(out) !== e.crc) throw new Error("This file is damaged.");
    return out;
  }
  text(name: string) { return decodeText(this.read(name)); }
}

/** Text files say little about how they are written, so it is tried in the usual order. */
export function decodeText(b: Buffer): string {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch {}
  const named = /(?:encoding|charset)=["']?([\w-]+)/i.exec(b.subarray(0, 1024).toString("latin1"))?.[1];
  try { return new TextDecoder(named ?? "windows-1252").decode(b); } catch { return new TextDecoder("windows-1252").decode(b); }
}

const attributes = (tag: string) => Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1].replace(/^\w+:/, "").toLowerCase(), plain(m[2] ?? m[3])]));
const plain = (s: string) => s.replace(/&#x([\da-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&(lt|gt|quot|apos|amp);/g, (_, n) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[n as string]!);
const tags = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${name}\\b([^>]*)>`, "g"))].map((m) => attributes(m[1]));
const words = (s: string) => plain(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const content = (xml: string, name: string) => words(new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`).exec(xml)?.[1] ?? "");
/** The path of a link inside the archive, seen from the file that has it. */
export function within(from: string, to: string): string {
  const out = from.split("/").slice(0, -1);
  let path = to.split("#")[0];
  try { path = decodeURIComponent(path); } catch {}
  for (const p of path.split("/")) if (p === "..") out.pop(); else if (p && p !== ".") out.push(p);
  return out.join("/");
}

export interface Book { title: string; byline: string; chapters: { path: string; name: string; depth: number }[] }
/** The order of an EPUB and what its chapters are called. */
export function openEpub(zip: Zip): Book {
  const locks = zip.has("META-INF/encryption.xml") ? tags(zip.text("META-INF/encryption.xml"), "EncryptionMethod").map((t) => t.algorithm ?? "") : [];
  // Some publishers only scramble the fonts, which aren't needed.
  if (locks.some((a) => !/idpf\.org\/2008\/embedding|ns\.adobe\.com\/pdf\/enc#RC/i.test(a))) throw new Error("This book is locked by the shop it comes from, so no other program can open it. A copy without that lock works.");
  const opf = tags(zip.text("META-INF/container.xml"), "rootfile")[0]?.["full-path"];
  if (!opf || !zip.has(opf)) throw new Error("This EPUB doesn't say where its text is.");
  const xml = zip.text(opf), items = new Map(tags(xml, "item").map((t) => [t.id, t]));
  const spine = tags(xml, "itemref").filter((t) => t.linear !== "no").map((t) => items.get(t.idref)).filter((t) => !!t && /html|xml/.test(t["media-type"] ?? "")).map((t) => within(opf, t!.href)).filter((p) => zip.has(p));
  if (!spine.length) throw new Error("This EPUB has no text in it.");

  const names = new Map<string, { name: string; depth: number }>(), put = (path: string, name: string, depth: number) => { if (name && !names.has(path)) names.set(path, { name: name.slice(0, 160), depth }); };
  const nav = [...items.values()].find((t) => /\bnav\b/.test(t.properties ?? "")), ncx = [...items.values()].find((t) => t["media-type"] === "application/x-dtbncx+xml");
  if (nav && zip.has(within(opf, nav.href))) {
    const at = within(opf, nav.href), html = zip.text(at), list = /<nav\b[^>]*type\s*=\s*["'][^"']*\btoc\b[^"']*["'][^>]*>([\s\S]*?)<\/nav>/i.exec(html)?.[1] ?? html;
    let depth = 0;
    for (const m of list.matchAll(/<ol\b|<\/ol>|<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) if (/^<ol/i.test(m[0])) depth++; else if (/^<\/ol/i.test(m[0])) depth--; else put(within(at, attributes(m[1]).href ?? ""), words(m[2]), Math.max(1, depth));
  }
  if (!names.size && ncx && zip.has(within(opf, ncx.href))) {
    const at = within(opf, ncx.href);
    let depth = 0, label = "";
    for (const m of zip.text(at).matchAll(/<(?:\w+:)?navPoint\b|<\/(?:\w+:)?navPoint>|<(?:\w+:)?text>([\s\S]*?)<\/(?:\w+:)?text>|<(?:\w+:)?content\b([^>]*)>/g))
      if (m[2] !== undefined) put(within(at, attributes(m[2]).src ?? ""), label, Math.max(1, depth)); else if (m[1] !== undefined) label = words(m[1]); else depth += m[0].startsWith("</") ? -1 : 1;
  }
  return {
    title: content(xml, "title"), byline: [...xml.matchAll(/<(?:\w+:)?creator\b[^>]*>([\s\S]*?)<\/(?:\w+:)?creator>/g)].map((m) => words(m[1])).slice(0, 4).join(", ").slice(0, 160),
    chapters: spine.map((path) => ({ path, name: names.get(path)?.name ?? "", depth: names.get(path)?.depth ?? 1 })),
  };
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** The text of a Word file with its headings, lists, tables and emphasis. */
export function docxToHtml(zip: Zip): string {
  const xml = zip.text("word/document.xml").replace(/<w:(del|moveFrom)\b[\s\S]*?<\/w:\1>/g, ""), out: string[] = [];
  const styles = new Map(zip.has("word/styles.xml") ? [...zip.text("word/styles.xml").matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)].map((m) => [attributes(m[1]).styleid, (tags(m[2], "name")[0]?.val ?? "").toLowerCase()] as const) : []);
  const paragraph = (p: string) => {
    const style = tags(p, "pStyle")[0]?.val ?? "", name = styles.get(style) ?? style.toLowerCase(), level = /heading ?(\d)|überschrift ?(\d)/.exec(name), text = [...p.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>|<m:t\b[^>]*>([\s\S]*?)<\/m:t>/g)].map((m) => {
      if (m[2] !== undefined) return m[2];
      const run = [...m[1].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)\b[^>]*>/g)].map((t) => (t[1] !== undefined ? escape(plain(t[1])) : t[2] === "tab" ? " " : "<br>")).join(""), on = (tag: string) => new RegExp(`<w:${tag}(?:\\s*/>|\\s+w:val="(?!0|false|none)[^"]*"\\s*/>)`).test(m[1]);
      return run && `${on("b") ? "<strong>" : ""}${on("i") ? "<em>" : ""}${run}${on("i") ? "</em>" : ""}${on("b") ? "</strong>" : ""}`;
    }).join("");
    if (!text.trim()) return "";
    if (level || /^(sub)?title$/.test(name)) { const n = Math.min(6, Number(level?.[1] ?? level?.[2] ?? 1)); return `<h${n}>${text}</h${n}>`; }
    return /<w:numPr\b/.test(p) ? `<li>${text}</li>` : `<p>${text}</p>`;
  };
  for (const m of xml.matchAll(/<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b(?:[^>]*[^/])?>[\s\S]*?<\/w:p>/g)) {
    if (!m[0].startsWith("<w:tbl")) { out.push(paragraph(m[0])); continue; }
    out.push(`<table>${[...m[0].matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)].map((r) => `<tr>${[...r[0].matchAll(/<w:tc\b[\s\S]*?<\/w:tc>/g)].map((c) => `<td>${[...c[0].matchAll(/<w:p\b(?:[^>]*[^/])?>[\s\S]*?<\/w:p>/g)].map((p) => paragraph(p[0])).join("")}</td>`).join("")}</tr>`).join("")}</table>`);
  }
  return out.filter(Boolean).join("\n").replace(/(?:<li>[\s\S]*?<\/li>\n?)+/g, (list) => `<ul>${list}</ul>`);
}
