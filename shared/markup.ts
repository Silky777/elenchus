/**
 * What notes can say beyond plain Markdown, in the way Obsidian writes it: [[links]], #tags,
 * cards and callouts. Pure functions, used by the server (backlinks, cards) and by the page.
 */

/** Code, comments and formulas are left alone: what looks like a link or a card in them is none. */
const CLOSED = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|%%[\s\S]*?%%|\$\$[\s\S]*?\$\$)/;
/** Blanks out what is closed and keeps every position. */
export const openText = (text: string) => text.split(CLOSED).map((part, i) => (i % 2 ? part.replace(/[^\n]/g, " ") : part)).join("");

export interface WikiLink { target: string; heading: string; label: string; embed: boolean; from: number; to: number }
/** [[Title]], [[Title#Heading]], [[Title|shown text]], and ![[…]] for showing it in place. */
export const WIKI = /(!?)\[\[([^\[\]|#\n]*)(?:#([^\[\]|\n]*))?(?:\\?\|([^\[\]\n]*))?\]\]/g;
export function linksIn(text: string): WikiLink[] {
  return [...openText(text).matchAll(WIKI)].filter((m) => m[2].trim() || m[3]?.trim())
    .map((m) => ({ embed: !!m[1], target: m[2].trim(), heading: (m[3] ?? "").trim(), label: (m[4] ?? "").trim(), from: m.index, to: m.index + m[0].length }));
}
export const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A tag needs something other than digits, so that "#5" stays what it is. */
export const TAG = /(?<![\p{L}\p{N}_#/&[(])#((?=[\p{L}\p{N}_/-]*[\p{L}_])[\p{L}\p{N}_/-]+)/gu;
export function tagsIn(text: string): string[] {
  const seen = new Map<string, string>();
  for (const m of openText(text).replace(WIKI, "").matchAll(TAG)) if (!seen.has(m[1].toLowerCase())) seen.set(m[1].toLowerCase(), m[1]);
  return [...seen.values()];
}

/** Other notes keep pointing at a note when its title changes. */
export function renameLinks(text: string, from: string, to: string): string {
  let out = "", at = 0;
  for (const l of linksIn(text)) {
    if (!sameTitle(l.target, from)) continue;
    const whole = text.slice(l.from, l.to), start = l.from + (l.embed ? 3 : 2);
    out += text.slice(at, start) + to + whole.slice(start - l.from + /^[^\[\]|#\n]*/.exec(whole.slice(start - l.from))![0].length);
    at = l.to;
  }
  return out + text.slice(at);
}

const PLAIN: [RegExp, string][] = [
  [/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1"], [/!?\[([^\]]*)\]\([^)]*\)/g, "$1"], [/^\s*(?:>\s*)*(?:\[![\w-]+\][+-]?\s*)?/, ""], [/^\s*(?:#{1,6}|[-*+]|\d+[.)])\s+(?:\[.\]\s+)?/, ""], [/(\*\*|__|==|~~|`)/g, ""], [/(?<!\w)[*_](\S.*?\S|\S)[*_](?!\w)/g, "$1"],
];
export const plainLine = (s: string) => PLAIN.reduce((t, [a, b]) => t.replace(a, b), s).trim();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, "")}…` : s);
/** What a note is called: its title, or else its first line. */
export function noteTitle(n: { title?: string | null; text: string; quote?: string }): string {
  if (n.title?.trim()) return n.title.trim();
  const first = n.text.split("\n").map(plainLine).find((l) => /[\p{L}\p{N}]/u.test(l)) || plainLine((n.quote ?? "").split("\n")[0]);
  return cut(first.replace(/[[\]|#]/g, "").trim(), 70) || "Untitled";
}
/** The beginning of a note in one plain line, without the line that names it already. */
export function excerptOf(n: { title?: string | null; text: string; quote?: string }): string {
  const lines = (n.text.trim() || n.quote || "").slice(0, 1200).split("\n").filter((l) => !/^\s*(```|\$\$|\|?[\s:|-]+\|?\s*$)/.test(l)).map((l) => plainLine(/^\s*\|/.test(l) ? l.replace(/\s*\|\s*/g, " ") : l)).filter((l) => /[\p{L}\p{N}]/u.test(l));
  if (!n.title?.trim() && n.text.trim() && lines.length && noteTitle(n).replace(/…$/, "") === lines[0].replace(/[[\]|#]/g, "").trim()) lines.shift();
  return lines.join(" ").slice(0, 160);
}

/** {{gap}}, {{c1::gap}} or {{c1::gap::hint}} */
const GAP = /\{\{(?:c(\d+)::)?((?:(?!\}\}|::).)+)(?:::((?:(?!\}\}).)*))?\}\}/g;
export interface CardText { front: string; back: string }
/**
 * Cards written inside a note, as Obsidian's spaced repetition plugin reads them:
 *   front :: back      one line
 *   front ::: back     one line, asked in both directions
 *   front, a line with only "?", back      each side may take several lines
 *   text with {{a gap}} in it     one card for each gap; {{c1::gap::hint}} as in Anki, where equal numbers go together
 */
export function cardsIn(text: string): CardText[] {
  const open = openText(text).split("\n"), lines = text.split("\n"), out: CardText[] = [], seen = new Set<string>();
  const add = (front: string, back: string) => {
    const f = front.trim(), b = back.trim();
    if (f && b && !seen.has(f.toLowerCase())) { seen.add(f.toLowerCase()); out.push({ front: f, back: b }); }
  };
  const bare = (s: string) => s.replace(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+/, "").replace(/^\s*(?:>\s*)+/, "");
  open.forEach((line, i) => {
    const mark = /\s(:::?)\s/.exec(line);
    // A formula has braces of its own, but a gap can hold a formula.
    const clear = line.replace(/\$[^$]+\$/g, (m) => " ".repeat(m.length)), gaps = [...clear.matchAll(GAP)].map((m, n) => {
      const from = m.index + (m[1] ? m[1].length + 5 : 2);
      return { key: m[1] ?? `#${n}`, from: m.index, to: m.index + m[0].length, inside: lines[i].slice(from, from + m[2].length).trim(), hint: m[3]?.trim() };
    });
    if (gaps.length) {
      for (const key of new Set(gaps.map((g) => g.key))) {
        let front = "", at = 0;
        for (const g of gaps) { front += lines[i].slice(at, g.from) + (g.key === key ? `**[${g.hint || "…"}]**` : g.inside); at = g.to; }
        add(bare(front + lines[i].slice(at)), gaps.filter((g) => g.key === key).map((g) => g.inside).join(", "));
      }
    } else if (mark) {
      const front = bare(lines[i].slice(0, mark.index)), back = lines[i].slice(mark.index + mark[0].length);
      add(front, back);
      if (mark[1] === ":::") add(back, front);
    } else if (/^\s*(\?\??)\s*$/.test(line)) {
      let a = i, b = i;
      while (a > 0 && lines[a - 1].trim()) a--;
      while (b < lines.length - 1 && lines[b + 1].trim()) b++;
      const front = lines.slice(a, i).join("\n"), back = lines.slice(i + 1, b + 1).join("\n");
      add(front, back);
      if (line.trim() === "??") add(back, front);
    }
  });
  return out;
}

/** Callouts: > [!note] Title. A minus folds it, a plus lets it be folded. */
export const CALLOUT = /^\[!([\w-]+)\]([+-]?)[ \t]*/;
const KINDS: Record<string, string[]> = {
  note: [], info: ["todo"], tip: ["hint", "important"], abstract: ["summary", "tldr"], success: ["check", "done"], question: ["help", "faq"],
  warning: ["caution", "attention"], failure: ["fail", "missing"], danger: ["error", "bug"], example: [], quote: ["cite"],
};
/** The kind that a callout is drawn as. Unknown names look like a note, as in Obsidian. */
export const calloutKind = (name: string) => { const n = name.toLowerCase(); return Object.keys(KINDS).find((k) => k === n || KINDS[k].includes(n)) ?? "note"; };
