/**
 * Where a marked passage stands in a text. The mark keeps its words and roughly its place, so it is found again
 * when the text is laid out anew. Spaces and line ends are ignored: a PDF breaks them anywhere.
 */

const SKIP = /[\s\u00ad\u200b-\u200d\ufeff]/;
const SAME: Record<string, string> = { "“": '"', "”": '"', "„": '"', "’": "'", "‘": "'", "–": "-", "—": "-", "‐": "-", "‑": "-", "ﬁ": "fi", "ﬂ": "fl", "ﬀ": "ff", "ﬃ": "ffi", "ﬄ": "ffl" };

/** The text without what is ignored, and for each of its characters the place it had. */
function dense(text: string): { text: string; at: number[] } {
  const at: number[] = [];
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (SKIP.test(text[i])) continue;
    const c = (SAME[text[i]] ?? text[i]).toLowerCase();
    for (let k = 0; k < c.length; k++) at.push(i);
    out += c;
  }
  return { text: out, at };
}

/** From where to where the quote stands, the nearest one to `near` if it stands there more than once. Null when it doesn't. */
export function locate(text: string, quote: string, near = -1): { from: number; to: number } | null {
  const all = dense(text), q = dense(quote).text;
  if (!q) return null;
  let best = -1, least = Infinity;
  for (let i = all.text.indexOf(q); i >= 0; i = all.text.indexOf(q, i + 1)) {
    const away = near < 0 ? 0 : Math.abs(all.at[i] - near);
    if (away < least) { best = i; least = away; }
    if (near < 0) break;
  }
  return best < 0 ? null : { from: all.at[best], to: all.at[best + q.length - 1] + 1 };
}

export const COLOURS = ["yellow", "green", "blue", "red"] as const;
export type Colour = (typeof COLOURS)[number];
