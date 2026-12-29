/**
 * When a memory card comes back. This is FSRS-6, the schedule Anki uses, with its published default
 * weights: https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm
 * The learner judges a card alone, so cards never count as evidence for a skill.
 */
const W = [0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542];
const DECAY = -W[20], FACTOR = 0.9 ** (1 / DECAY) - 1;
const DAY = 86400_000;
/** Cards come back when nine in ten would still be known. */
export const RETENTION = 0.9;
const LONGEST = 3650;

/** Forgotten this often, a card needs another wording and not another repetition. */
export const SLIPS = 6;

/** 1 forgotten, 2 hard, 3 good, 4 easy. */
export type Rating = 1 | 2 | 3 | 4;
export interface Memory { stability: number; difficulty: number }

const clamp = (n: number, from: number, to: number) => Math.min(to, Math.max(from, n));
const firstDifficulty = (g: number) => W[4] - Math.exp(W[5] * (g - 1)) + 1;

/** The chance that a card is still known after this many days. */
export const recallable = (days: number, stability: number) => (1 + (FACTOR * days) / stability) ** DECAY;
/** Days until the chance has fallen to the wanted retention. */
export const interval = (stability: number, retention = RETENTION) => clamp(Math.round((stability / FACTOR) * (retention ** (1 / DECAY) - 1)), 1, LONGEST);

export function remember(m: Memory | null, rating: Rating, days: number): Memory {
  if (!m) return { stability: W[rating - 1], difficulty: clamp(firstDifficulty(rating), 1, 10) };
  const { stability: s, difficulty: d } = m, r = recallable(days, s);
  const moved = d - W[6] * (rating - 3) * ((10 - d) / 9), difficulty = clamp(W[7] * firstDifficulty(4) + (1 - W[7]) * moved, 1, 10);
  let next: number;
  if (days < 1) { const grow = Math.exp(W[17] * (rating - 3 + W[18])) * s ** -W[19]; next = s * (rating >= 3 ? Math.max(1, grow) : grow); }
  else if (rating === 1) next = Math.min(s, W[11] * d ** -W[12] * ((s + 1) ** W[13] - 1) * Math.exp(W[14] * (1 - r)));
  else next = s * (1 + Math.exp(W[8]) * (11 - d) * s ** -W[9] * (Math.exp(W[10] * (1 - r)) - 1) * (rating === 2 ? W[15] : rating === 4 ? W[16] : 1));
  return { stability: clamp(next, 0.01, 36500), difficulty };
}

export interface CardState { stability: number | null; difficulty: number | null; lastAt: string | null }
export interface Planned extends Memory { dueAt: string; days: number }
/** A forgotten card stays in today's round. Days are counted from four in the morning, like the reviews of skills. */
export function plan(c: CardState, rating: Rating, now: Date, retention = RETENTION): Planned {
  const days = c.lastAt ? Math.max(0, Math.round((dayOf(now) - dayOf(new Date(c.lastAt))) / DAY)) : 0;
  const m = remember(c.stability && c.difficulty ? { stability: c.stability, difficulty: c.difficulty } : null, rating, days);
  if (rating === 1) return { ...m, days: 0, dueAt: now.toISOString() };
  // A better answer never comes back sooner.
  const wait = Math.max(interval(m.stability, retention), rating > 2 ? plan(c, (rating - 1) as Rating, now, retention).days + 1 : 1), due = new Date(dayOf(now));
  due.setDate(due.getDate() + wait);
  due.setHours(4, 0, 0, 0);
  return { ...m, days: wait, dueAt: due.toISOString() };
}
/** Four in the morning of the day that a moment belongs to. */
export function dayOf(at: Date): number {
  const d = new Date(at);
  if (d.getHours() < 4) d.setDate(d.getDate() - 1);
  return d.setHours(4, 0, 0, 0);
}
/** The four buttons, each with how long it sends the card away. */
export const choices = (c: CardState, now: Date, retention = RETENTION): { rating: Rating; days: number }[] =>
  ([1, 2, 3, 4] as const).map((rating) => ({ rating, days: plan(c, rating, now, retention).days }));

/** A typed answer that says the same as the back apart from capitals, accents, punctuation and an article. */
export function sameAnswer(answer: string, back: string): boolean {
  const flat = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/^(the|a|an|to|der|die|das|ein|eine|le|la|les|el|los|las|un|une|una) /, "");
  // Formulas and code live from their signs.
  if (/[$`\\=^]/.test(back)) return answer.replace(/[\s$`]+/g, "") === back.replace(/[\s$`]+/g, "");
  return !!flat(answer) && flat(answer) === flat(back);
}
