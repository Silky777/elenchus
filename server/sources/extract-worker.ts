import { parentPort, workerData } from "node:worker_threads";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import type { CompileData, HtmlExtension } from "micromark-util-types";
import type { Extracted, Passage, Section } from "./extract.ts";
import { docxToHtml, openEpub, within, Zip } from "./zip.ts";

const DROP = "script,style,noscript,iframe,object,embed,form,button,input,select,textarea,link,meta,svg use,.mw-editsection,.navbox,.noprint,.mw-jump-link,.sistersitebox,.metadata,.ambox,.hatnote.navigation-not-searchable,.ltx_page_footer,.ltx_page_header,.ltx_role_affiliations";
const BLOCKS = new Set(["P", "LI", "DD", "DT", "BLOCKQUOTE", "PRE", "TD", "TH", "FIGCAPTION", "CAPTION"]);
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const squeeze = (s: string) => s.replace(/\s+/g, " ").trim();

const KEPT = new Set(["alt", "title", "colspan", "rowspan", "data-tex", "data-block", "id", "width", "height", "start", "lang", "dir"]);

/** `all`: a file of the learner's own, which is taken whole. */
function fromHtml(html: string, url: string, all = false): Extracted {
  let { document } = parseHTML(html) as any;
  if (!document.documentElement || !document.body) ({ document } = parseHTML(`<html><head></head><body>${html}</body></html>`) as any);
  const heading = squeeze(document.querySelector("h1")?.textContent ?? "") || squeeze(document.title ?? "");
  mathToTex(document);
  for (const e of [...document.querySelectorAll(DROP)]) e.remove();

  // Wikipedia and arXiv are already clean, and Readability would cut parts of them.
  const whole = document.querySelector("#mw-content-text .mw-parser-output") ?? document.querySelector("article.ltx_document") ?? (all || /\bwikipedia\.org\/api\/rest/.test(url) ? document.body : null);
  const paper = !!document.querySelector("article.ltx_document");
  if (paper) for (const e of [...document.querySelectorAll(".ltx_title_document .ltx_note,.ltx_authors,.ltx_note_mark,.ltx_tag_note,.ltx_note_type")]) e.remove();
  let title = heading, byline = "", body = "";
  const top = document.querySelector(".ltx_title_document"), page0 = top?.textContent ?? "";
  top?.remove();
  if (whole) {
    for (const e of [...whole.querySelectorAll(".infobox,.sidebar,.reflist,.mw-references-wrap,sup.reference,.toc,#toc,.ltx_TOC,.shortdescription,.mbox-small,.portal")]) e.remove();
    body = whole.innerHTML;
    if (paper) title = squeeze(page0).replace(/Thanks:.*$/, "").trim() || heading;
  } else {
    const r = new Readability(document, { charThreshold: 200, keepClasses: true }).parse();
    if (!r?.content) throw new Error("No readable article was found on this page.");
    body = r.content; title = squeeze(r.title || heading); byline = squeeze(r.byline ?? "").slice(0, 120);
  }
  const page = (parseHTML(`<html><head></head><body><div id="root">${body}</div></body></html>`) as any).document;
  const root = page.querySelector("#root");
  for (const e of root.querySelectorAll("*")) {
    for (const a of [...e.attributes]) {
      const n = a.name.toLowerCase();
      if (n === "href" || n === "src") {
        let to = "";
        try { const u = new URL(a.value, url); if (["http:", "https:"].includes(u.protocol) || (n === "src" && /^data:image\/(png|jpeg|gif|webp)/i.test(a.value))) to = u.href; } catch {}
        if (n === "href" && a.value.startsWith("#")) to = a.value;
        if (to) e.setAttribute(n, to); else e.removeAttribute(n);
      } else if (!KEPT.has(n) && !(n === "class" && /^(language-|lang-|highlight)/.test(a.value))) e.removeAttribute(a.name);
    }
    if (e.tagName === "IMG" && !e.getAttribute("src")) e.remove();
  }
  return finish(title || "Untitled", byline, page, root);
}

/** Formulas become their TeX source, which the reader draws in its own colours. */
function mathToTex(document: any) {
  const put = (e: any, tex: string, block: boolean) => {
    const s = document.createElement("span");
    s.setAttribute("data-tex", tex);
    if (block) s.setAttribute("data-block", "1");
    s.textContent = tex;
    e.replaceWith(s);
  };
  for (const e of [...document.querySelectorAll(".mwe-math-element")]) {
    let own = "";
    try { own = JSON.parse(e.getAttribute("data-mw") ?? "{}").body?.extsrc ?? ""; } catch {}
    const tex = own || (e.querySelector("annotation")?.textContent ?? e.querySelector("img")?.getAttribute("alt") ?? e.querySelector("math")?.getAttribute("alttext") ?? "");
    const looks = (e.getAttribute("class") ?? "") + (e.querySelector("img,.mwe-math-mathml-display")?.getAttribute("class") ?? "");
    if (tex) put(e, unwrap(tex), /display|block/.test(looks) || e.getAttribute("display") === "block");
  }
  for (const e of [...document.querySelectorAll("math")]) {
    const tex = e.getAttribute("alttext") ?? e.querySelector("annotation[encoding='application/x-tex']")?.textContent ?? "";
    if (tex) put(e, unwrap(tex), e.getAttribute("display") === "block");
  }
  for (const e of [...document.querySelectorAll("script[type^='math/tex']")]) put(e, e.textContent ?? "", /display/.test(e.getAttribute("type") ?? ""));
}
const unwrap = (s: string) => s.trim().replace(/^\{\\displaystyle([\s\S]*)\}$/, "$1").trim();

/** Numbers the sections and cuts the text into passages that can be searched and cited. A book hands in one part after the other. */
class Cutter {
  sections: Section[] = [];
  passages: Passage[] = [];
  words = 0;
  #pile = "";
  #at: Section = { anchor: "s0", heading: "Start", depth: 1 };
  #flush() { const t = this.#pile.trim(); this.#pile = ""; if (t.length > 1) this.passages.push({ anchor: this.#at.anchor, heading: this.#at.heading, text: t }); }
  #add(t: string) {
    if (!t) return;
    this.words += t.split(/\s+/).length;
    for (const part of t.length > 1800 ? t.match(/[\s\S]{1,1500}(?:[.!?]\s|\s|$)/g) ?? [t] : [t]) { if (this.#pile.length + part.length > 1400) this.#flush(); this.#pile += (this.#pile ? "\n" : "") + part; }
  }
  part(root: any, o: { heading: string; depth: number; part?: number }) {
    this.#at = { anchor: `s${this.sections.length}`, ...o };
    this.sections.push(this.#at);
    const opening = this.#at, from = this.passages.length;
    let named = false;
    const walk = (node: any) => {
      for (const e of [...node.childNodes]) {
        if (e.nodeType === 3) { if (squeeze(e.textContent).length > 1) this.#add(squeeze(e.textContent)); continue; }
        if (e.nodeType !== 1) continue;
        const h = /^H([1-6])$/.exec(e.tagName);
        if (h) {
          const text = squeeze(e.textContent);
          if (!text) continue;
          this.#flush();
          // The heading that a chapter begins with is its name.
          if (o.part !== undefined && !named && this.#at === opening && this.passages.length === from) { named = true; if (!o.heading) opening.heading = text.slice(0, 160); e.setAttribute("data-section", opening.anchor); continue; }
          this.#at = { anchor: `s${this.sections.length}`, heading: text.slice(0, 160), depth: Number(h[1]) + (o.part !== undefined ? o.depth - 1 : 0), ...(o.part !== undefined ? { part: o.part } : {}) };
          this.sections.push(this.#at);
          e.setAttribute("data-section", this.#at.anchor);
        } else if (e.tagName === "PRE") this.#add(e.textContent.trim());
        else if (BLOCKS.has(e.tagName) && !e.querySelector("p,li,pre,blockquote,h1,h2,h3,h4,h5,h6")) this.#add(squeeze(e.textContent));
        else if (e.querySelector?.("p,li,pre,blockquote,h1,h2,h3,h4,h5,h6,table,dl,div,section")) walk(e);
        else this.#add(squeeze(e.textContent));
      }
    };
    walk(root);
    this.#flush();
    if (o.part !== undefined && !named) (root.firstElementChild ?? root).setAttribute("data-section", opening.anchor);
    return opening;
  }
}
function finish(title: string, byline: string, _page: any, root: any): Extracted {
  const c = new Cutter();
  c.part(root, { heading: "Start", depth: 1 });
  return { title: title.slice(0, 200), byline, html: root.innerHTML, sections: c.sections.length > 1 && !c.passages.some((p) => p.anchor === "s0") ? c.sections.slice(1) : c.sections, passages: c.passages, words: c.words };
}

function fromEpub(data: Uint8Array): Extracted {
  const zip = new Zip(Buffer.from(data)), book = openEpub(zip), at = new Map(book.chapters.map((c, i) => [c.path, i])), c = new Cutter(), parts: { title: string; html: string }[] = [];
  for (const [i, chapter] of book.chapters.entries()) {
    // XHTML closes empty elements by themselves, which HTML would leave open.
    const xhtml = zip.text(chapter.path).replace(/<(a|abbr|b|blockquote|cite|code|dd|div|dt|em|figcaption|figure|h[1-6]|i|li|ol|p|pre|q|s|script|section|small|span|strong|style|sub|sup|table|tbody|td|th|title|tr|u|ul)\b([^>]*)\/>/gi, "<$1$2></$1>").replace(/^\s*<\?xml[^>]*>/, "");
    const { document } = parseHTML(xhtml) as any;
    if (!document.body) { parts.push({ title: chapter.name || `Part ${i + 1}`, html: "" }); continue; }
    mathToTex(document);
    // A cover is often a drawing around a picture.
    for (const e of [...document.querySelectorAll("svg")]) { const inner = e.querySelector("image"), to = inner?.getAttribute("xlink:href") ?? inner?.getAttribute("href"); if (to) { const img = document.createElement("img"); img.setAttribute("src", to); e.replaceWith(img); } else e.remove(); }
    for (const e of [...document.body.querySelectorAll(DROP)]) e.remove();
    for (const e of document.body.querySelectorAll("*")) {
      for (const a of [...e.attributes]) {
        const n = a.name.toLowerCase(), v = a.value as string;
        if (n === "href") {
          e.removeAttribute(a.name);
          if (/^https?:/i.test(v)) e.setAttribute("href", v);
          else if (!/^[a-z]+:/i.test(v)) { const to = v.startsWith("#") ? i : at.get(within(chapter.path, v)); if (to !== undefined) { e.setAttribute("href", "#"); e.setAttribute("data-to", `${to}#${v.split("#")[1] ?? ""}`); } }
        } else if (n === "src") {
          e.removeAttribute(a.name);
          const path = within(chapter.path, v);
          if (!/^[a-z]+:/i.test(v) && zip.has(path)) e.setAttribute("data-in", path);
        } else if (!KEPT.has(n)) e.removeAttribute(a.name);
      }
      if (e.tagName === "IMG" && !e.getAttribute("data-in")) e.remove();
    }
    const opening = c.part(document.body, { heading: chapter.name, depth: chapter.depth, part: i });
    if (!opening.heading) opening.heading = document.body.textContent.trim() ? squeeze(document.body.textContent).slice(0, 50) : i ? `Part ${i + 1}` : "Cover";
    for (const p of c.passages) if (p.anchor === opening.anchor) p.heading = opening.heading;
    parts.push({ title: opening.heading, html: document.body.innerHTML });
  }
  return { title: book.title.slice(0, 200), byline: book.byline, html: "", sections: c.sections, passages: c.passages, words: c.words, parts };
}
function fromDocx(data: Uint8Array): Extracted {
  const page = (parseHTML(`<html><head></head><body><div id="root">${docxToHtml(new Zip(Buffer.from(data)))}</div></body></html>`) as any).document, root = page.querySelector("#root");
  return finish(squeeze(root.querySelector("h1")?.textContent ?? ""), "", page, root);
}

async function fromPdf(data: Uint8Array): Promise<Extracted> {
  const { getDocumentProxy, extractText, getMeta } = await import("unpdf");
  const pdf = await getDocumentProxy(data);
  const { text } = await extractText(pdf, { mergePages: false });
  const meta = await getMeta(pdf).catch(() => ({ info: {} as Record<string, unknown> }));
  const sections: Section[] = [], passages: Passage[] = [];
  let words = 0;
  text.forEach((page, i) => {
    const heading = `Page ${i + 1}`, anchor = `p${i + 1}`;
    sections.push({ anchor, heading, depth: 2 });
    const t = page.trim();
    words += t ? t.split(/\s+/).length : 0;
    for (const part of t.match(/[\s\S]{1,1400}(?:[.!?]\s|\s|$)/g) ?? []) if (part.trim()) passages.push({ anchor, heading, text: part.trim() });
  });
  // The outline gives pages the names of their chapters.
  try {
    const walk = async (items: any[], rank = 1) => {
      for (const o of items ?? []) {
        const dest = typeof o.dest === "string" ? await pdf.getDestination(o.dest) : o.dest;
        if (dest?.[0]) { const n = await pdf.getPageIndex(dest[0]); const s = sections[n]; if (s && !s.heading.includes(":")) { s.heading = `Page ${n + 1}: ${squeeze(String(o.title)).slice(0, 100)}`; s.rank = rank; } }
        await walk(o.items, rank + 1);
      }
    };
    await walk(await pdf.getOutline());
  } catch {}
  const info = meta.info as Record<string, unknown>;
  return { title: squeeze(String(info?.Title ?? "")).slice(0, 200), byline: squeeze(String(info?.Author ?? "")).slice(0, 120), html: "", sections, passages, words };
}

/** Formulas in Markdown, as their TeX source for the reader. */
const INSIDE = "texOpen" as keyof CompileData;
const TEX: HtmlExtension = {
  enter: {
    mathFlow() { this.lineEndingIfNeeded(); },
    mathFlowFenceMeta() { this.buffer(); },
    mathText() { this.buffer(); },
  },
  exit: {
    mathFlow() { const tex = escape(this.resume().trim()); this.tag(`<p><span data-tex="${tex}" data-block="1">${tex}</span></p>`); this.setData(INSIDE); this.setData("slurpOneLineEnding"); },
    mathFlowFence() { if (!this.getData(INSIDE)) { this.setData(INSIDE, true as never); this.setData("slurpOneLineEnding", true); this.buffer(); } },
    mathFlowFenceMeta() { this.resume(); },
    mathFlowValue(token) { this.raw(this.sliceSerialize(token)); },
    mathText() { const tex = escape(this.resume()); this.tag(`<span data-tex="${tex}">${tex}</span>`); },
    mathTextData(token) { this.raw(this.sliceSerialize(token)); },
  },
};
/** Text that was pasted, a Markdown file, or a plain one. */
function fromText(raw: string): Extracted {
  const text = raw.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  const html = micromark(text, { extensions: [gfm(), math()], htmlExtensions: [gfmHtml(), TEX] });
  const page = (parseHTML(`<html><head></head><body><div id="root">${html}</div></body></html>`) as any).document, root = page.querySelector("#root");
  // A line ends where it was ended, as in Obsidian, unless the whole text is cut at a fixed width.
  const joined = [...text.matchAll(/^(.+)\n(?=\S)/gm)].map((m) => m[1].length), cut = joined.length > 3 && joined.filter((n) => n > 54 && n < 100).length > joined.length * 0.6;
  if (!cut) for (const p of root.querySelectorAll("p")) {
    if (!p.textContent.includes("\n")) continue;
    for (const t of [...p.childNodes]) if (t.nodeType === 3 && t.textContent.includes("\n")) {
      const parts = t.textContent.split("\n");
      parts.forEach((part: string, i: number) => { if (i) { if (t.previousSibling?.nodeName !== "BR") p.insertBefore(page.createElement("br"), t); p.insertBefore(page.createTextNode("\n"), t); } if (part) p.insertBefore(page.createTextNode(part), t); });
      t.remove();
    }
  }
  return finish("", "", page, root);
}

try {
  const job = workerData;
  const value = job.kind === "html" ? fromHtml(job.html, job.url, job.whole) : job.kind === "pdf" ? await fromPdf(job.data) : job.kind === "epub" ? fromEpub(job.data) : job.kind === "docx" ? fromDocx(job.data) : fromText(job.text);
  parentPort!.postMessage({ value });
} catch (e) {
  parentPort!.postMessage({ error: e instanceof Error ? e.message : String(e) });
}
