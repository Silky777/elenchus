/** How the time of a day is shared out. */

export const REVIEW_MINUTES = 3;
/** A session takes only so many reviews, and nobody does well after more. */
const MOST_REVIEWS = 12;
/** Shorter than this, a lesson hardly begins. */
export const LEAST_LESSON = 15;
/** More subjects than this on one day get in each other's way. */
const MOST_LESSONS = 3;

export interface DayTopic { id: number; title: string; due: number; unit: string; next: string; hoursWeek: number | null; until: string | null; spent: number; testing: boolean; starting: boolean; reading: { id: number; heading: string; source: number; title: string } | null }
export type DayItem =
  | { kind: "cards"; minutes: number; due: number; fresh: number }
  | { kind: "review" | "lesson" | "test" | "start"; minutes: number; topicId: number; title: string; what: string; due: number }
  | { kind: "reading"; minutes: number; topicId: number; title: string; what: string; source: number };

/** The topics come with the one that was used last first. `minutes` 0 stands for a day without a set time. */
export function share(o: { minutes: number; spent: number; cards: { due: number; fresh: number }; topics: DayTopic[] }): { items: DayItem[]; later: DayItem[] } {
  const items: DayItem[] = [], later: DayItem[] = [];
  let left = o.minutes ? o.minutes - o.spent : Infinity;
  const put = (i: DayItem) => { items.push(i); left -= i.minutes; };
  if (o.cards.due + o.cards.fresh) put({ kind: "cards", minutes: Math.max(1, Math.round(o.cards.due * 0.15 + o.cards.fresh * 0.5)), ...o.cards });
  for (const t of o.topics) {
    if (t.testing) put({ kind: "test", minutes: 30, topicId: t.id, title: t.title, what: "", due: 0 });
    else if (t.due) put({ kind: "review", minutes: Math.min(t.due, MOST_REVIEWS) * REVIEW_MINUTES, topicId: t.id, title: t.title, what: "", due: t.due });
  }
  for (const t of o.topics) if (t.reading && !t.testing) put({ kind: "reading", minutes: 20, topicId: t.id, title: t.title, what: [t.reading.title, t.reading.heading].filter(Boolean).join(", "), source: t.reading.source });
  // The lessons: whoever has the most of the week still open goes first.
  const open = o.topics.filter((t) => !t.testing && (t.next || t.starting)), weight = (t: DayTopic, i: number) => (t.hoursWeek ? (t.hoursWeek * 60) / 7 : 30 / (i + 1));
  const ranked = open.map((t, i) => ({ t, wants: weight(t, i), rest: weight(t, i) - t.spent })).sort((a, b) => b.rest - a.rest);
  const fit = Number.isFinite(left) ? Math.max(0, Math.min(MOST_LESSONS, Math.floor(left / LEAST_LESSON))) : MOST_LESSONS, today = ranked.filter((x) => x.rest > 0).slice(0, fit), sum = today.reduce((n, x) => n + x.rest, 0), room = left;
  for (const x of ranked) {
    const minutes = today.includes(x) ? Math.max(LEAST_LESSON, Math.round((Number.isFinite(room) ? (room * x.rest) / sum : x.wants) / 5) * 5) : LEAST_LESSON * 2;
    const item: DayItem = { kind: x.t.starting ? "start" : "lesson", minutes, topicId: x.t.id, title: x.t.title, what: x.t.next || "", due: 0 };
    if (today.includes(x)) items.push(item); else later.push(item);
  }
  return { items, later: later.slice(0, 5) };
}
