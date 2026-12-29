import { CALLOUT, calloutKind, TAG, WIKI } from "../../shared/markup.ts";

/** What Obsidian adds to Markdown, as a plugin for the parser that react-markdown uses. No page needed, so it can be tested alone. */

export interface Node { type: string; value?: string; children?: Node[]; data?: Record<string, any>; position?: { start: { offset?: number }; end: { offset?: number } }; [key: string]: any }

export function obsidian() {
  return (tree: Node, file: { value: unknown }) => { walk(tree, String(file.value), false); };
}

function walk(n: Node, source: string, inLink: boolean) {
  // $$x$$ inside a line stands on its own line, as in Obsidian.
  if (n.type === "inlineMath" && source.startsWith("$$", n.position?.start.offset ?? -1)) n.data = { ...n.data, hProperties: { className: ["language-math", "math-display"] } };
  if (!n.children || n.type === "wiki-link" || n.type === "tag-link") return;
  if (n.type === "blockquote") callout(n);
  const link = inLink || n.type === "link" || n.type === "linkReference";
  n.children = marks(n.children.flatMap((c) => (c.type === "text" ? pieces(c.value!, link) : [c])));
  for (const c of n.children) walk(c, source, link);
}

const text = (value: string): Node => ({ type: "text", value });
const element = (hName: string, hProperties: Record<string, unknown>, children: Node[]): Node => ({ type: hName, data: { hName, hProperties }, children });

/** Splits running text into links, tags, line breaks and the marks of highlights. */
function pieces(value: string, inLink: boolean): Node[] {
  const out: Node[] = [];
  const split = (s: string, pattern: RegExp, make: (m: RegExpMatchArray) => Node | null, rest: (s: string) => void) => {
    let at = 0;
    for (const m of s.matchAll(pattern)) {
      const node = make(m);
      if (!node) continue;
      if (m.index > at) rest(s.slice(at, m.index));
      out.push(node);
      at = m.index + m[0].length;
    }
    if (at < s.length) rest(s.slice(at));
  };
  const lines = (s: string) => split(s, /[ \t]*\n/g, () => ({ type: "break" }), (t) => split(t, /==(?!=)/g, () => ({ type: "mark-sign", value: "==" }), (x) => out.push(text(x))));
  if (inLink) { lines(value); return out; }
  split(value, WIKI, (m) => {
    const [, bang, target, heading, label] = m;
    if (!target.trim() && !heading?.trim()) return null;
    const shown = label?.trim() || [target.trim(), heading?.trim()].filter(Boolean).join(" › ");
    return element("wiki-link", { dataTarget: target.trim(), dataHeading: heading?.trim() ?? "", dataLabel: label?.trim() ?? "", ...(bang ? { dataEmbed: "1" } : {}) }, [text(shown)]);
  }, (s) => split(s, TAG, (m) => element("tag-link", { dataTag: m[1] }, [text(`#${m[1]}`)]), lines));
  return out;
}

/** ==highlighted==, also around bold text or a formula. A sign that has no partner stays as it is, and so does "a == b". */
function marks(nodes: Node[]): Node[] {
  if (!nodes.some((n) => n.type === "mark-sign")) return nodes;
  const out: Node[] = [];
  const before = (i: number) => (nodes[i - 1]?.type === "text" ? nodes[i - 1].value!.slice(-1) : nodes[i - 1] && nodes[i - 1].type !== "break" ? "x" : "");
  const after = (i: number) => (nodes[i + 1]?.type === "text" ? nodes[i + 1].value![0] : nodes[i + 1] && nodes[i + 1].type !== "break" ? "x" : "");
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].type !== "mark-sign") { out.push(nodes[i]); continue; }
    const opens = /\S/.test(after(i)) && !/[\p{L}\p{N}]/u.test(before(i));
    const end = opens ? nodes.findIndex((n, k) => k > i + 1 && n.type === "mark-sign" && /\S/.test(before(k))) : -1;
    if (end < 0) { out.push(text("==")); continue; }
    out.push(element("mark", {}, nodes.slice(i + 1, end).map((n) => (n.type === "mark-sign" ? text("==") : n))));
    i = end;
  }
  return out;
}

/** > [!tip] Title, with - or + to fold. */
function callout(n: Node) {
  const first = n.children![0], start = first?.type === "paragraph" ? first.children![0] : undefined;
  const m = start?.type === "text" ? CALLOUT.exec(start.value!) : null;
  if (!m) return;
  const inside = [text(start!.value!.slice(m[0].length)), ...first.children!.slice(1)];
  // The title is the rest of the first line.
  const title: Node[] = [], body: Node[] = [];
  for (const c of inside) {
    if (body.length) { body.push(c); continue; }
    const at = c.type === "text" ? c.value!.indexOf("\n") : -1;
    if (c.type === "break") body.push(text(""));
    else if (at < 0) title.push(c);
    else { title.push(text(c.value!.slice(0, at))); body.push(text(c.value!.slice(at + 1))); }
  }
  const kind = calloutKind(m[1]), fold = !!m[2], named = title.some((c) => c.type !== "text" || c.value!.trim());
  if (!named) title.splice(0, title.length, text(m[1][0].toUpperCase() + m[1].slice(1).toLowerCase().replaceAll("-", " ")));
  n.data = { hName: fold ? "details" : "div", hProperties: { className: ["callout"], dataKind: kind, ...(m[2] === "+" ? { open: true } : {}) } };
  n.children = [
    element(fold ? "summary" : "div", { className: ["callout-title"], dataKind: kind }, title),
    ...(body.some((c) => c.type !== "text" || c.value!.trim()) ? [{ type: "paragraph", children: body }] : []),
    ...n.children!.slice(1),
  ];
}

/** Models also write \( … \) and \[ … \]. */
const brackets = (s: string) => s
  .replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => `\n$$\n${t.trim()}\n$$\n`)
  .replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => `$${t}$`);
/** A dollar sign that only means money is escaped: a formula has no space inside its signs and no digit right after. */
const money = (s: string) => s
  .split(/(\$\$[\s\S]*?\$\$|\$(?=\S)[^$\n]*?[^\s$]\$(?!\d)|\$[^\s$]\$(?!\d))/)
  .map((part, i) => (i % 2 ? part : part.replace(/(?<!\\)\$/g, "\\$"))).join("");
/** What has to happen before the parser sees the text. Code is left alone; %% comments %% are not shown. */
export const prepare = (s: string) => s.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((part, i) => (i % 2 ? part : money(brackets(part.replace(/%%[\s\S]*?%%/g, ""))))).join("");
