import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, showTooltip, WidgetType, type DecorationSet, type Tooltip } from "@codemirror/view";
import type { SyntaxNodeRef } from "@lezer/common";
import katex from "katex";
import { common, createLowlight } from "lowlight";
import { createRoot, type Root } from "react-dom/client";
import { CALLOUT, calloutKind, openText } from "../../../shared/markup.ts";
import { Markdown, PICTURE, Place } from "../markdown.tsx";

/**
 * Obsidian's live preview: what is written looks the way it will read, and the signs that make it so
 * show up only where the cursor is.
 */

export const focused = StateEffect.define<boolean>();
/** The topic whose notes and sources a link means first. */
export const setTopic = StateEffect.define<number | null>();
export const topicField = StateField.define<number | null>({ create: () => null, update: (v, tr) => tr.effects.reduce((x, e) => (e.is(setTopic) ? e.value : x), v) });

// ── Things drawn in place of text ─────────────────────────────────────────

function renderMath(tex: string, block: boolean, at: HTMLElement) { katex.render(tex, at, { displayMode: block, throwOnError: false, strict: false }); }
const texOf = (s: string) => s.replace(/^\$\$?/, "").replace(/\$?\$\s*$/, "").trim();

class MathWidget extends WidgetType {
  tex: string; block: boolean;
  constructor(tex: string, block: boolean) { super(); this.tex = tex; this.block = block; }
  override eq(o: MathWidget) { return o.tex === this.tex && o.block === this.block; }
  toDOM() { const e = document.createElement(this.block ? "div" : "span"); e.className = this.block ? "cm-math-block" : "cm-math"; renderMath(this.tex || "\\ldots", this.block, e); return e; }
  override ignoreEvent() { return false; }
}
/** Tables, diagrams and notes shown inside a note are drawn by the page's own renderer. */
class BlockWidget extends WidgetType {
  text: string; topicId: number | null;
  constructor(text: string, topicId: number | null) { super(); this.text = text; this.topicId = topicId; }
  override eq(o: BlockWidget) { return o.text === this.text && o.topicId === this.topicId; }
  toDOM(view: EditorView) {
    const e = document.createElement("div");
    e.className = "cm-block";
    const root = createRoot(e);
    (e as HTMLElement & { root?: Root }).root = root;
    root.render(<Place.Provider value={{ topicId: this.topicId, depth: 1 }}><Markdown text={this.text} /></Place.Provider>);
    // Its height is known only after it was drawn, and changes when a diagram arrives.
    const watch = new ResizeObserver(() => { if (e.isConnected) view.requestMeasure(); else watch.disconnect(); });
    watch.observe(e);
    return e;
  }
  override destroy(e: HTMLElement) { const { root } = e as HTMLElement & { root?: Root }; setTimeout(() => root?.unmount()); }
  override ignoreEvent(e: Event) { return e.target instanceof Element && !!e.target.closest("button, a"); }
}
class PictureWidget extends WidgetType {
  src: string; width: number | undefined;
  constructor(src: string, width?: number) { super(); this.src = src; this.width = width; }
  override eq(o: PictureWidget) { return o.src === this.src && o.width === this.width; }
  toDOM(view: EditorView) { const i = document.createElement("img"); i.src = this.src; i.className = "cm-picture"; if (this.width) i.width = this.width; i.onload = () => view.requestMeasure(); return i; }
  override ignoreEvent() { return false; }
}
class TaskWidget extends WidgetType {
  done: boolean;
  constructor(done: boolean) { super(); this.done = done; }
  override eq(o: TaskWidget) { return o.done === this.done; }
  toDOM(view: EditorView) {
    const i = document.createElement("input");
    i.type = "checkbox"; i.checked = this.done; i.className = "cm-task";
    i.setAttribute("aria-label", this.done ? "Done" : "Not done");
    i.onmousedown = (e) => {
      e.preventDefault();
      const at = view.posAtDOM(i), text = view.state.sliceDoc(at, at + 12), box = /\[(.)\]/.exec(text);
      if (box) view.dispatch({ changes: { from: at + box.index + 1, to: at + box.index + 2, insert: box[1] === " " ? "x" : " " } });
    };
    return i;
  }
  override ignoreEvent() { return true; }
}
class SignWidget extends WidgetType {
  text: string; kind: string;
  constructor(text: string, kind: string) { super(); this.text = text; this.kind = kind; }
  override eq(o: SignWidget) { return o.text === this.text && o.kind === this.kind; }
  toDOM() { const e = document.createElement("span"); e.className = this.kind; e.textContent = this.text; return e; }
  override ignoreEvent() { return false; }
}

// ── Reading the text ──────────────────────────────────────────────────────

const hide = Decoration.replace({});
const mark = (c: string, attributes?: Record<string, string>) => Decoration.mark({ class: c, attributes });
const line = (c: string) => Decoration.line({ class: c });
const MARKS: Record<string, Decoration> = { StrongEmphasis: mark("cm-strong"), Emphasis: mark("cm-em"), Strikethrough: mark("cm-strike"), Highlight: mark("cm-mark"), InlineCode: mark("cm-code") };
const SIGNS = new Set(["EmphasisMark", "StrikethroughMark", "HighlightMark", "CodeMark"]);
const CLOSED_LABELS: Record<string, string> = { js: "JavaScript", ts: "TypeScript", py: "Python", sh: "Shell", cpp: "C++" };
const lowlight = createLowlight(common);

/** Colours for code, from the same library as the finished text. */
function paint(code: string, language: string, from: number, out: Range<Decoration>[]) {
  if (!language || !lowlight.registered(language) || code.length > 20_000) return;
  let at = from;
  const walk = (n: any, c: string) => {
    if (n.type === "text") { if (c) out.push(mark(c).range(at, at + n.value.length)); at += n.value.length; return; }
    for (const x of n.children ?? []) walk(x, (n.properties?.className as string[] | undefined)?.join(" ") || c);
  };
  walk(lowlight.highlight(language, code), "");
}

function build(state: EditorState, focus: boolean): DecorationSet {
  const out: Range<Decoration>[] = [], { doc } = state, topicId = state.field(topicField, false) ?? null;
  const touched = (from: number, to: number) => focus && state.selection.ranges.some((r) => r.from <= to && r.to >= from);
  const lineTouched = (from: number, to = from) => touched(doc.lineAt(from).from, doc.lineAt(to).to);
  const eachLine = (from: number, to: number, f: (l: { from: number; to: number; text: string; number: number }, first: boolean, last: boolean) => void) => {
    const a = doc.lineAt(from).number, b = doc.lineAt(to).number;
    for (let n = a; n <= b; n++) f(doc.line(n), n === a, n === b);
  };
  /** Draws whole lines as something else, unless the cursor is in them. */
  const replaceLines = (from: number, to: number, widget: WidgetType) => { out.push(Decoration.replace({ widget, block: true }).range(doc.lineAt(from).from, doc.lineAt(to).to)); };
  const ownLines = (n: SyntaxNodeRef) => !doc.sliceString(doc.lineAt(n.from).from, n.from).trim() && !doc.sliceString(n.to, doc.lineAt(n.to).to).trim();

  syntaxTree(state).iterate({ enter: (n) => {
    const { name, from, to } = n;
    if (/^(ATX|Setext)Heading/.test(name)) { out.push(line(`cm-h cm-h${name.slice(-1)}`).range(doc.lineAt(from).from)); return; }
    if (name === "HeaderMark") {
      if (n.node.parent?.name.startsWith("Setext")) out.push(mark("cm-sign").range(from, to));
      else if (!lineTouched(from)) { const end = doc.sliceString(to, to + 1) === " " ? to + 1 : to; if (end > from) out.push(hide.range(from, end)); }
      else out.push(mark("cm-sign").range(from, to));
      return;
    }
    if (MARKS[name]) { if (to > from) out.push(MARKS[name].range(from, to)); return; }
    if (SIGNS.has(name)) { const p = n.node.parent!; if (p.name === "FencedCode") return; out.push((touched(p.from, p.to) ? mark("cm-sign") : hide).range(from, to)); return; }
    if (name === "Escape") { if (!touched(from, to)) out.push(hide.range(from, from + 1)); return; }

    if (name === "InlineMath" || name === "BlockMath") {
      const source = doc.sliceString(from, to), block = name === "BlockMath" || source.startsWith("$$");
      if (touched(from, to)) { out.push(mark("cm-tex").range(from, to)); return false; }
      const widget = new MathWidget(texOf(source.replace(/^[ \t]*>[ \t]?/gm, "")), block);
      if (name === "BlockMath" && ownLines(n)) replaceLines(from, to, widget);
      else if (!source.includes("\n")) out.push(Decoration.replace({ widget }).range(from, to));
      return false;
    }
    if (name === "FencedCode") {
      const info = n.node.getChild("CodeInfo"), language = info ? doc.sliceString(info.from, info.to).trim().split(/\s/)[0].toLowerCase() : "";
      const open = lineTouched(from, to), text = n.node.getChildren("CodeText");
      if (language === "mermaid" && !open && ownLines(n)) { replaceLines(from, to, new BlockWidget(doc.sliceString(from, to), topicId)); return false; }
      const closed = n.node.getChildren("CodeMark").length > 1;
      eachLine(from, to, (l, first, last) => {
        out.push(line(`cm-fence${first ? " cm-fence-first" : ""}${last ? " cm-fence-last" : ""}`).range(l.from));
        if (!open && first) out.push(Decoration.replace({ widget: new SignWidget(CLOSED_LABELS[language] ?? language, "cm-fence-name") }).range(Math.max(l.from, from), l.to));
        else if (!open && last && closed) { if (l.to > l.from) out.push(hide.range(l.from, l.to)); }
        else if (first || (last && closed)) { if (l.to > l.from) out.push(mark("cm-sign").range(l.from, l.to)); }
      });
      if (text.length === 1) paint(doc.sliceString(text[0].from, text[0].to), language, text[0].from, out);
      return false;
    }
    if (name === "Table") {
      if (!lineTouched(from, to) && ownLines(n)) { replaceLines(from, to, new BlockWidget(doc.sliceString(from, to), topicId)); return false; }
      eachLine(from, to, (l) => out.push(line("cm-table").range(l.from)));
      return;
    }
    if (name === "HorizontalRule") { if (!lineTouched(from)) out.push(Decoration.replace({ widget: new SignWidget("", "cm-rule") }).range(from, to)); return; }

    if (name === "Blockquote") {
      if (n.node.parent?.name === "Blockquote") return;
      const head = CALLOUT.exec(doc.sliceString(from, doc.lineAt(from).to).replace(/^>\s?/, "")), kind = head ? calloutKind(head[1]) : "";
      eachLine(from, to, (l, first) => out.push(line(head ? `cm-callout cm-callout-${kind}${first ? " cm-callout-title" : ""}` : "cm-quote").range(l.from)));
      if (head && !lineTouched(from)) {
        const l = doc.lineAt(from), at = l.from + l.text.indexOf("[!"), end = at + head[0].length, named = l.text.slice(end - l.from).trim();
        out.push(Decoration.replace({ widget: new SignWidget(named ? "" : head[1][0].toUpperCase() + head[1].slice(1).toLowerCase(), "cm-callout-name") }).range(at, end));
      }
      return;
    }
    if (name === "QuoteMark") { const end = doc.sliceString(to, to + 1) === " " ? to + 1 : to; out.push((lineTouched(from) ? mark("cm-sign") : hide).range(from, end)); return; }
    if (name === "ListItem") {
      // Wrapped lines start under the text and not under the bullet.
      const first = doc.lineAt(from), m = /^(\s*(?:>\s?)*)((?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?)/.exec(first.text), wide = m ? Math.min(16, m[1].length + m[2].replace(/\[.\]\s+/, "  ").length) : 0;
      if (m && first.from + m[1].length === from) out.push(Decoration.line({ class: "cm-item", attributes: { style: `--in:${wide}` } }).range(first.from));
      return;
    }
    if (name === "ListMark") {
      const text = doc.sliceString(from, to), task = /^\s+\[.\]\s/.test(doc.sliceString(to, to + 5));
      if (/^\d/.test(text)) out.push(mark("cm-number").range(from, to));
      else if (touched(from, to)) out.push(mark("cm-sign").range(from, to));
      else if (task) out.push(hide.range(from, to + 1));
      else out.push(Decoration.replace({ widget: new SignWidget("•", "cm-bullet") }).range(from, to));
      return;
    }
    if (name === "TaskMarker") {
      const done = !/\[ \]/.test(doc.sliceString(from, to));
      if (!touched(from, to)) out.push(Decoration.replace({ widget: new TaskWidget(done) }).range(from, to));
      if (done && doc.lineAt(from).to > to) out.push(mark("cm-done").range(to, doc.lineAt(from).to));
      return;
    }

    if (name === "WikiLink") {
      const source = doc.sliceString(from, to), embed = source.startsWith("!"), start = from + (embed ? 3 : 2), [whole, label] = source.slice(start - from, -2).split("|"), target = whole.split("#")[0].trim();
      const here = touched(from, to);
      if (embed && PICTURE.test(target)) {
        out.push((here ? Decoration.widget({ widget: new PictureWidget(`/api/images/${encodeURIComponent(target)}`, Number(label) || undefined), side: 1 }).range(to) : Decoration.replace({ widget: new PictureWidget(`/api/images/${encodeURIComponent(target)}`, Number(label) || undefined) }).range(from, to)));
        if (here) out.push(mark("cm-sign").range(from, to));
        return false;
      }
      if (embed && !here && ownLines(n)) { replaceLines(from, to, new BlockWidget(source, topicId)); return false; }
      const shown = label?.trim() ? start + whole.length + 1 : start, link = mark("cm-wiki", { "data-wiki": whole.trim(), title: "Ctrl+click follows it" });
      if (here) { out.push(mark("cm-sign").range(from, start), link.range(start, to - 2), mark("cm-sign").range(to - 2, to)); return false; }
      out.push(hide.range(from, shown), hide.range(to - 2, to));
      if (to - 2 > shown) out.push(link.range(shown, to - 2));
      return false;
    }
    if (name === "Tag") { out.push(mark("cm-tag", { "data-tag": doc.sliceString(from + 1, to) }).range(from, to)); return; }
    if (name === "Comment") { out.push(mark("cm-comment").range(from, to)); return false; }
    if (name === "Image") {
      const url = n.node.getChild("URL"), src = url ? doc.sliceString(url.from, url.to) : "";
      if (src.startsWith("/api/images/") && !touched(from, to)) { out.push(Decoration.replace({ widget: new PictureWidget(src) }).range(from, to)); return false; }
      return;
    }
    if (name === "Link") {
      const marks = n.node.getChildren("LinkMark"), url = n.node.getChild("URL");
      if (marks.length < 2 || !url) return;
      const href = doc.sliceString(url.from, url.to);
      if (marks[1].from > marks[0].to) out.push(mark("cm-link", { "data-href": href, title: "Ctrl+click opens it" }).range(marks[0].to, marks[1].from));
      if (!touched(from, to)) out.push(hide.range(marks[0].from, marks[0].to), hide.range(marks[1].from, to));
      return;
    }
    if (name === "URL" && n.node.parent?.name !== "Link" && n.node.parent?.name !== "Image") out.push(mark("cm-link", { "data-href": doc.sliceString(from, to), title: "Ctrl+click opens it" }).range(from, to));
  } });
  // Footnotes, and the sign between the two sides of a memory card.
  const bare = openText(doc.toString());
  for (const m of bare.matchAll(/\[\^[^\]\s]+\]/g)) {
    const from = m.index, to = from + m[0].length;
    if (touched(from, to)) out.push(mark("cm-sign").range(from, to));
    else out.push(hide.range(from, from + 2), mark("cm-foot").range(from + 2, to - 1), hide.range(to - 1, to));
  }
  for (const m of bare.matchAll(/(?<=\S[ \t]+):::?(?=[ \t]+\S)/g)) out.push(mark("cm-sides", { title: "A memory card" }).range(m.index, m.index + m[0].length));
  return Decoration.set(out, true);
}

const previewField = StateField.define<{ set: DecorationSet; focus: boolean }>({
  create: (state) => ({ set: build(state, false), focus: false }),
  update(v, tr) {
    const focus = tr.effects.reduce((x, e) => (e.is(focused) ? e.value : x), v.focus);
    if (tr.docChanged || tr.selection || focus !== v.focus || tr.effects.some((e) => e.is(setTopic)) || syntaxTree(tr.startState) !== syntaxTree(tr.state)) return { set: build(tr.state, focus), focus };
    return v;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.set),
});

/** While a formula is being written, it is shown above the line. */
const formula = StateField.define<Tooltip | null>({
  create: () => null,
  update(v, tr) {
    if (!tr.docChanged && !tr.selection) return v;
    const { state } = tr, { head, empty } = state.selection.main;
    if (!empty) return null;
    let at: SyntaxNodeRef | null = null;
    for (const side of [-1, 1] as const) for (let n = syntaxTree(state).resolveInner(head, side) as { name: string; from: number; to: number; parent: any } | null; n; n = n.parent) if (n.name === "InlineMath" || n.name === "BlockMath") { at = n as unknown as SyntaxNodeRef; break; }
    if (!at) return null;
    const source = state.sliceDoc(at.from, at.to), tex = texOf(source);
    if (!tex) return null;
    return { pos: at.from, above: true, create: () => { const dom = document.createElement("div"); dom.className = "cm-formula"; renderMath(tex, source.startsWith("$$"), dom); return { dom }; } };
  },
  provide: (f) => showTooltip.from(f),
});

export const livePreview = [topicField, previewField, formula, EditorView.focusChangeEffect.of((_, focus) => focused.of(focus))];
