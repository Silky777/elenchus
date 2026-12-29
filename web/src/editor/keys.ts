import { completionStatus, snippetCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { indentLess, indentMore } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, type Command, type KeyBinding } from "@codemirror/view";
import { peek } from "../store.ts";
import type { Entry } from "../vault.ts";
import { topicField } from "./preview.tsx";

/** Puts signs around the selection, or takes them away when they are there. */
export const around = (sign: string, end = sign): Command => (view) => {
  const { state } = view;
  view.dispatch(state.changeByRange((r) => {
    const word = r.empty ? state.wordAt(r.head) : null, from = word?.from ?? r.from, to = word?.to ?? r.to;
    if (state.sliceDoc(from - sign.length, from) === sign && state.sliceDoc(to, to + end.length) === end)
      return { changes: [{ from: from - sign.length, to: from }, { from: to, to: to + end.length }], range: EditorSelection.range(from - sign.length, to - sign.length) };
    return { changes: [{ from, insert: sign }, { from: to, insert: end }], range: r.empty ? EditorSelection.cursor(r.head + sign.length) : EditorSelection.range(from + sign.length, to + sign.length) };
  }), { userEvent: "input", scrollIntoView: true });
  return true;
};
const names = (state: EditorState, pos: number) => { const out: string[] = []; for (const side of [-1, 1] as const) for (let n: { name: string; parent: any } | null = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) out.push(n.name); return out; };
/** Where a new line belongs to what is being written, Enter never sends. */
export const inBlock = (state: EditorState) => { const { head } = state.selection.main; return names(state, head).some((n) => ["FencedCode", "BlockMath", "ListItem", "Blockquote", "Table"].includes(n)) || openBlock(state, head); };
const openBlock = (state: EditorState, pos: number) => (state.sliceDoc(0, pos).match(/^\s*(```|\$\$)\s*\S*\s*$/gm) ?? []).length % 2 === 1;

/** Tab moves list items and code. Everywhere else it goes on to the next field, as in the rest of the page. */
const tab = (move: Command, code: boolean): Command => (view) => {
  const { state } = view, { main } = state.selection;
  if (!code && main.empty && !names(state, main.head).some((n) => n === "FencedCode" || n === "ListItem")) return false;
  if (!code && names(state, main.head).includes("FencedCode") && main.empty && move === indentMore) { view.dispatch(state.replaceSelection("  ")); return true; }
  return move(view);
};
/** Enter on an empty line of a quote, a box or a list ends it. The empty line stays, because the next line would still belong to it otherwise. */
const leave: Command = (view) => {
  const { state } = view, { main } = state.selection, line = state.doc.lineAt(main.head);
  if (!main.empty || !/^(?:\s*>[\s>]*|(?:[-*+]|\d+[.)])\s+(?:\[.\]\s*)?)$/.test(line.text) || names(state, main.head).includes("FencedCode")) return false;
  const insert = line.number > 1 ? "\n" : "";
  view.dispatch({ changes: { from: line.from, to: line.to, insert }, selection: { anchor: line.from + insert.length }, userEvent: "input", scrollIntoView: true });
  return true;
};
const link: Command = (view) => {
  const { state } = view, { from, to } = state.selection.main, text = state.sliceDoc(from, to), insert = `[[${text}]]`;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + 2 + text.length }, userEvent: "input" });
  return true;
};
export const markdownKeys: KeyBinding[] = [
  { key: "Enter", run: leave },
  { key: "Mod-b", run: around("**") }, { key: "Mod-i", run: around("*") }, { key: "Mod-Shift-h", run: around("==") }, { key: "Mod-Shift-x", run: around("~~") }, { key: "Mod-e", run: around("`") }, { key: "Mod-Shift-m", run: around("$") }, { key: "Mod-Shift-l", run: link },
];
export const tabKeys = (code: boolean): KeyBinding[] => [{ key: "Tab", run: tab(indentMore, code), shift: tab(indentLess, code) }];

/** Typing a sign with text selected wraps it. A pasted address turns the selected words into a link. */
export const wrapping: Extension = [
  EditorView.inputHandler.of((view, _from, _to, text) => {
    if (!["*", "_", "`", "=", "~", "$"].includes(text) || view.state.selection.main.empty) return false;
    const sign = text === "=" || text === "~" ? text + text : text;
    view.dispatch(view.state.changeByRange((r) => ({ changes: [{ from: r.from, insert: sign }, { from: r.to, insert: sign }], range: EditorSelection.range(r.from + sign.length, r.to + sign.length) })), { userEvent: "input" });
    return true;
  }),
  EditorView.domEventHandlers({
    paste(e, view) {
      const url = e.clipboardData?.getData("text/plain").trim() ?? "", { main } = view.state.selection;
      if (main.empty || !/^https?:\/\/\S+$/.test(url)) return false;
      e.preventDefault();
      view.dispatch({ changes: { from: main.from, to: main.to, insert: `[${view.state.sliceDoc(main.from, main.to)}](${url})` }, selection: { anchor: main.from + main.to - main.from + url.length + 4 }, userEvent: "input.paste" });
      return true;
    },
  }),
];

// ── Completion ────────────────────────────────────────────────────────────

const KIND: Record<Entry["type"], string> = { note: "note", source: "source", skill: "skill", unit: "unit", topic: "topic" };
/** [[ offers everything that has a name, the own topic first. */
export function linkSource(cx: CompletionContext): CompletionResult | null {
  const m = cx.matchBefore(/\[\[[^[\]\n|#]*$/), index = peek().index;
  if (!m || !index) return null;
  const topicId = cx.state.field(topicField, false), seen = new Set<string>();
  const options = index.toSorted((a, b) => Number(b.topicId === topicId) - Number(a.topicId === topicId)).filter((e) => !/[[\]|#]/.test(e.title) && !seen.has(e.title.toLowerCase()) && !!seen.add(e.title.toLowerCase()))
    .map((e): Completion => ({
      label: e.title, detail: e.topicId === topicId ? KIND[e.type] : `${KIND[e.type]}, ${e.topic}`, boost: (e.topicId === topicId ? 20 : 0) + (e.type === "note" ? 10 : 0),
      apply: (view, _, from, to) => { const closed = view.state.sliceDoc(to, to + 2) === "]]"; view.dispatch({ changes: { from, to, insert: e.title + (closed ? "" : "]]") }, selection: { anchor: from + e.title.length + 2 }, userEvent: "input.complete" }); },
    }));
  return { from: m.from + 2, options, validFor: /^[^[\]\n|#]*$/ };
}

const PLAIN = "alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi rho sigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Phi Psi Omega cdot cdots ldots vdots ddots times div pm mp circ bullet oplus otimes wedge vee cap cup setminus subset subseteq supset supseteq in notin ni forall exists nexists neg emptyset varnothing infty partial nabla hbar ell Re Im aleph leq geq neq approx equiv sim simeq cong propto ll gg prec succ mid parallel perp angle triangle to gets mapsto rightarrow leftarrow leftrightarrow Rightarrow Leftarrow Leftrightarrow implies iff uparrow downarrow longrightarrow hookrightarrow sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh log ln exp det dim ker deg gcd min max sup inf arg Pr limsup liminf langle rangle lfloor rfloor lceil rceil quad qquad dagger star ast prime because therefore".split(" ");
const FILLED: [string, string][] = [
  ["frac", "\\frac{${a}}{${b}}"], ["dfrac", "\\dfrac{${a}}{${b}}"], ["sqrt", "\\sqrt{${x}}"], ["sum", "\\sum_{${i=1}}^{${n}}"], ["prod", "\\prod_{${i=1}}^{${n}}"], ["int", "\\int_{${a}}^{${b}}"], ["oint", "\\oint_{${C}}"], ["iint", "\\iint_{${D}}"], ["lim", "\\lim_{${x \\to 0}}"],
  ["binom", "\\binom{${n}}{${k}}"], ["vec", "\\vec{${v}}"], ["hat", "\\hat{${x}}"], ["bar", "\\bar{${x}}"], ["tilde", "\\tilde{${x}}"], ["dot", "\\dot{${x}}"], ["ddot", "\\ddot{${x}}"], ["overline", "\\overline{${x}}"], ["underline", "\\underline{${x}}"], ["overbrace", "\\overbrace{${x}}^{${text}}"], ["underbrace", "\\underbrace{${x}}_{${text}}"],
  ["mathbb", "\\mathbb{${R}}"], ["mathcal", "\\mathcal{${L}}"], ["mathbf", "\\mathbf{${v}}"], ["mathrm", "\\mathrm{${d}}"], ["mathfrak", "\\mathfrak{${g}}"], ["text", "\\text{${words}}"], ["operatorname", "\\operatorname{${name}}"], ["boxed", "\\boxed{${x}}"], ["cancel", "\\cancel{${x}}"], ["xrightarrow", "\\xrightarrow{${f}}"],
  ["left(", "\\left( ${x} \\right)"], ["left[", "\\left[ ${x} \\right]"], ["left|", "\\left| ${x} \\right|"], ["langle|", "\\langle ${a} | ${b} \\rangle"],
  ["pmatrix", "\\begin{pmatrix} ${a} & ${b} \\\\ ${c} & ${d} \\end{pmatrix}"], ["bmatrix", "\\begin{bmatrix} ${a} & ${b} \\\\ ${c} & ${d} \\end{bmatrix}"], ["cases", "\\begin{cases} ${a} & ${x > 0} \\\\ ${b} & ${x \\leq 0} \\end{cases}"], ["aligned", "\\begin{aligned} ${a} &= ${b} \\\\ &= ${c} \\end{aligned}"],
];
const TEX: Completion[] = [...FILLED.map(([label, template]) => snippetCompletion(template, { label: `\\${label}`, boost: 5 })), ...PLAIN.map((n) => ({ label: `\\${n}` }))];
/** A backslash inside a formula offers the commands of TeX. */
export function texSource(cx: CompletionContext): CompletionResult | null {
  const m = cx.matchBefore(/\\[a-zA-Z]*$/);
  if (!m) return null;
  const inside = names(cx.state, m.from).some((n) => n === "InlineMath" || n === "BlockMath") || openBlock(cx.state, m.from) || (cx.state.doc.lineAt(m.from).text.slice(0, m.from - cx.state.doc.lineAt(m.from).from).replace(/\\\$/g, "").split("$").length % 2 === 0);
  return inside ? { from: m.from, options: TEX, validFor: /^\\[a-zA-Z]*$/ } : null;
}

export interface Slash { name: string; hint: string; run: () => void }
/** A slash at the beginning of an empty answer offers the learner's own commands. */
export const slashSource = (list: () => Slash[]) => (cx: CompletionContext): CompletionResult | null => {
  const m = cx.matchBefore(/^\/[^\n]*$/);
  if (!m || m.from !== 0 || cx.state.doc.length !== cx.pos) return null;
  return { from: 0, options: list().map((s) => ({ label: `/${s.name}`, detail: s.hint, apply: (view) => { view.dispatch({ changes: { from: 0, to: view.state.doc.length } }); s.run(); } })), validFor: /^\/[^\n]*$/ };
};
export const choosing = (view: EditorView) => completionStatus(view.state) === "active";
