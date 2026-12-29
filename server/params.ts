import type { Db, Row } from "./db.ts";
import { openQuestions, openSession } from "./tutor/state.ts";
import { Refused } from "./tools.ts";

/** Checks for what comes in with a request. */
export const idOf = (v: unknown) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw new Refused("That address isn't right."); return n; };
export const textOf = (v: unknown, max = 200_000) => { if (typeof v !== "string") throw new Refused("Text is missing."); if (v.length > max) throw new Refused("This text is too long."); return v; };
/** Which chat of a topic is meant. 0 stands for the lessons. */
export function chatBy(db: Db, topicId: number, v: unknown): number {
  const n = Number(v) || 0;
  if (n && !db.get("SELECT 1 FROM chats WHERE id=? AND topic_id=?", n, topicId)) throw new Refused("This chat doesn't exist any more.");
  return n;
}
export const topicBy = (db: Db, v: unknown): Row => { const t = db.get("SELECT * FROM topics WHERE id=?", idOf(v)); if (!t) throw new Refused("This topic doesn't exist."); return t; };

/**
 * While a question waits, what could answer it is covered: notes, cards and what was said before.
 * The learner can uncover it, and that is recorded with the question. In an assessment it stays closed.
 */
export function covered(db: Db, topicId: number): "" | "question" | "assessment" {
  if (openSession(db, topicId)?.mode === "assessment") return "assessment";
  return openQuestions(db, topicId).some((q) => !q.opened_book) ? "question" : "";
}
/** All topics that are covered now. Used by everything that looks across topics. */
export const coveredTopics = (db: Db): Set<number> =>
  new Set(db.all("SELECT topic_id FROM sessions WHERE state='open' AND mode='assessment' UNION SELECT topic_id FROM questions WHERE state='open' AND opened_book=0").map((r) => r.topic_id as number));
export function uncovered(db: Db, topicId: number, what: string) {
  const c = covered(db, topicId);
  if (c === "assessment") throw new Refused(`${what} stays closed during the assessment.`);
  if (c) throw new Refused(`${what} is covered while a question is waiting in its topic.`);
}
