import { GFM, type MarkdownConfig } from "@lezer/markdown";
import { tags as t } from "@lezer/highlight";

/** Obsidian's additions for the parser inside the editor. The page's own renderer has the same rules in obsidian.ts. */

const DOLLAR = 36, EQUALS = 61, BRACKET = 91, BANG = 33, HASH = 35, PERCENT = 37;
const HighlightDelim = { resolve: "Highlight", mark: "HighlightMark" };

const Extra: MarkdownConfig = {
  defineNodes: [
    { name: "BlockMath", block: true }, { name: "InlineMath" }, { name: "WikiLink", style: t.link }, { name: "Tag", style: t.tagName }, { name: "Comment", style: t.comment },
    { name: "Highlight" }, { name: "HighlightMark", style: t.processingInstruction },
  ],
  parseBlock: [{
    name: "BlockMath", before: "FencedCode",
    parse(cx, line) {
      const text = line.text.slice(line.pos);
      if (!text.startsWith("$$")) return false;
      const from = cx.lineStart + line.pos;
      if (/^\$\$.*\S.*\$\$\s*$/.test(text)) cx.nextLine();
      else if (/^\$\$.*\$\$/.test(text)) return false;
      else while (cx.nextLine() && (line as unknown as { depth: number }).depth >= cx.depth) if (/\$\$\s*$/.test(line.text)) { cx.nextLine(); break; }
      cx.addElement(cx.elt("BlockMath", from, cx.prevLineEnd()));
      return true;
    },
    endLeaf: (_, line) => /^\$\$/.test(line.text.slice(line.pos)),
  }],
  parseInline: [
    { name: "InlineMath", before: "Escape", parse(cx, next, pos) {
      if (next !== DOLLAR) return -1;
      const m = /^\$\$[^$]+\$\$|^\$(?=[^\s$])(?:[^$\n]*[^\s$])?\$(?!\d)/.exec(cx.slice(pos, cx.end));
      return m ? cx.addElement(cx.elt("InlineMath", pos, pos + m[0].length)) : -1;
    } },
    { name: "WikiLink", before: "Link", parse(cx, next, pos) {
      if (next !== BRACKET && !(next === BANG && cx.char(pos + 1) === BRACKET)) return -1;
      const m = /^!?\[\[[^[\]\n]+\]\]/.exec(cx.slice(pos, cx.end));
      return m ? cx.addElement(cx.elt("WikiLink", pos, pos + m[0].length)) : -1;
    } },
    { name: "Tag", parse(cx, next, pos) {
      if (next !== HASH || !/^$|[\s(]/.test(cx.slice(Math.max(cx.offset, pos - 1), pos))) return -1;
      const m = /^#(?=[\p{L}\p{N}_/-]*[\p{L}_])[\p{L}\p{N}_/-]+/u.exec(cx.slice(pos, cx.end));
      return m ? cx.addElement(cx.elt("Tag", pos, pos + m[0].length)) : -1;
    } },
    { name: "Comment", parse(cx, next, pos) {
      if (next !== PERCENT || cx.char(pos + 1) !== PERCENT) return -1;
      const m = /^%%[\s\S]+?%%/.exec(cx.slice(pos, cx.end));
      return m ? cx.addElement(cx.elt("Comment", pos, pos + m[0].length)) : -1;
    } },
    { name: "Highlight", after: "Emphasis", parse(cx, next, pos) {
      if (next !== EQUALS || cx.char(pos + 1) !== EQUALS || cx.char(pos + 2) === EQUALS) return -1;
      const before = cx.slice(Math.max(cx.offset, pos - 1), pos), after = cx.slice(pos + 2, Math.min(cx.end, pos + 3));
      return cx.addDelimiter(HighlightDelim, pos, pos + 2, /\S/.test(after) && !/[\p{L}\p{N}]/u.test(before), /\S/.test(before));
    } },
  ],
};
export const OBSIDIAN = [GFM, Extra];
