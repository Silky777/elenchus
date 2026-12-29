import type { App } from "./app.ts";
import type { Db } from "./db.ts";
import type { Router } from "./http.ts";
import { coveredTopics, topicBy } from "./params.ts";
import { sizeOf } from "./tutor/plan.ts";
import { skillsOf } from "./tutor/state.ts";
import { dayOf } from "../shared/cards.ts";

/** What happened over weeks and months. It shows where time goes and what stays, and counts nothing for its own sake. */

const DAY = 86400_000;
/** The learner's day, which ends at four in the morning. */
export const dayKey = (at: Date) => { const d = new Date(dayOf(at)); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export function spend(db: Db, topicId: number, seconds: number, at = new Date()) {
  db.run("INSERT INTO activity(day, topic_id, seconds) VALUES (?,?,?) ON CONFLICT(day, topic_id) DO UPDATE SET seconds=seconds+excluded.seconds", dayKey(at), topicId, Math.round(Math.min(120, Math.max(0, seconds))));
}

export function progress(db: Db, at = new Date(), topicId: number | null = null) {
  const hidden = coveredTopics(db), today = dayOf(at), key = (back: number) => { const d = new Date(today); d.setDate(d.getDate() - back); return dayKey(d); };
  const SPAN = 26 * 7, from = new Date(today); from.setDate(from.getDate() - SPAN);
  const since = from.toISOString(), mine = "(?2 IS NULL OR topic_id=?2)";
  const count = (rows: { at: string }[]) => { const n = new Map<string, number>(); for (const r of rows) { const k = dayKey(new Date(r.at)); n.set(k, (n.get(k) ?? 0) + 1); } return n; };
  const time = new Map(db.all(`SELECT day, sum(seconds) s FROM activity WHERE day>=?1 AND ${mine} GROUP BY day`, dayKey(from), topicId).map((r) => [r.day as string, r.s as number]));
  const answers = count(db.all(`SELECT created_at at FROM messages WHERE created_at>=?1 AND kind='answer' AND ${mine}`, since, topicId) as { at: string }[]);
  const cards = count(db.all("SELECT r.created_at at FROM card_reviews r JOIN cards c ON c.id=r.card_id WHERE r.created_at>=?1 AND (?2 IS NULL OR c.topic_id=?2)", since, topicId) as { at: string }[]);
  const days = Array.from({ length: SPAN + 1 }, (_, i) => key(SPAN - i)).map((day) => ({ day, minutes: Math.round((time.get(day) ?? 0) / 60), answers: answers.get(day) ?? 0, cards: cards.get(day) ?? 0 }));

  // What comes back over the next four weeks. What is overdue counts for today.
  const ahead = Array.from({ length: 28 }, () => ({ skills: 0, cards: 0 })), slot = (due: string) => Math.max(0, Math.round((dayOf(new Date(due)) - today) / DAY));
  const topics = db.all("SELECT * FROM topics WHERE state<>'archived' ORDER BY touched_at DESC").filter((t) => !topicId || t.id === topicId);
  for (const t of topics) for (const s of skillsOf(db, t.id)) if (s.due_at && slot(s.due_at) < 28) ahead[slot(s.due_at)].skills++;
  for (const c of db.all("SELECT c.due_at FROM cards c JOIN topics t ON t.id=c.topic_id WHERE c.state='active' AND c.reps>0 AND t.state<>'archived' AND (?1 IS NULL OR c.topic_id=?1)", topicId)) if (slot(c.due_at) < 28) ahead[slot(c.due_at)].cards++;

  // Did it hold? Reviews without help, and cards that had been learned before.
  const quarter = new Date(at.getTime() - 90 * DAY).toISOString();
  const reviews = db.get(`SELECT count(*) n, sum(verdict='correct') held FROM checks WHERE created_at>=?1 AND purpose IN ('review','assessment') AND aided=0 AND open_book=0 AND ${mine}`, quarter, topicId)!;
  const recalled = db.get("SELECT count(*) n, sum(r.rating>1) held FROM card_reviews r JOIN cards c ON c.id=r.card_id WHERE r.created_at>=?1 AND json_extract(r.before,'$.reps')>0 AND (?2 IS NULL OR c.topic_id=?2)", quarter, topicId)!;

  // How sure they were, and how often they were right then.
  const sure = db.all(`SELECT confidence, count(*) n, sum(verdict='correct') held FROM checks WHERE created_at>=?1 AND confidence IS NOT NULL AND purpose<>'diagnostic' AND ${mine} GROUP BY confidence`, quarter, topicId);
  const calibration = ["a guess", "fairly sure", "certain"].map((c) => { const r = sure.find((x) => x.confidence === c); return { confidence: c, n: (r?.n ?? 0) as number, right: (r?.held ?? 0) as number }; });
  // What went wrong last and hasn't been put right since.
  const wrong = db.all(`SELECT c.id, c.verdict, c.quote, c.note, c.confidence, c.created_at at, q.prompt, s.id skill_id, s.title skill, t.id topic_id, t.title topic FROM checks c JOIN skills s ON s.id=c.skill_id JOIN topics t ON t.id=c.topic_id JOIN questions q ON q.id=c.question_id
    WHERE c.id IN (SELECT max(id) FROM checks WHERE purpose<>'diagnostic' GROUP BY skill_id) AND c.verdict<>'correct' AND s.retired=0 AND t.state<>'archived' AND (?1 IS NULL OR t.id=?1) ORDER BY c.confidence='certain' DESC, c.id DESC LIMIT 60`, topicId);
  // What went wrong could answer a question that is waiting, so it stays covered until then.
  const covered = [...new Set(wrong.filter((m) => hidden.has(m.topic_id)).map((m) => m.topic as string))], mistakes = wrong.filter((m) => !hidden.has(m.topic_id)).map((m) => ({ id: m.id as number, verdict: m.verdict as string, quote: m.quote as string, note: m.note as string, certain: m.confidence === "certain", at: m.at as string, prompt: m.prompt as string, skillId: m.skill_id as number, skill: m.skill as string, topicId: m.topic_id as number, topic: m.topic as string }));

  const month = new Date(at.getTime() - 30 * DAY).toISOString();
  const gained = db.all(`SELECT s.id, s.title, s.level, t.title topic, t.id topic_id, max(c.created_at) at FROM checks c JOIN skills s ON s.id=c.skill_id JOIN topics t ON t.id=c.topic_id
    WHERE c.created_at>=?1 AND c.level_after>=t.target AND c.level_before<t.target AND s.level>=t.target AND s.retired=0 AND (?2 IS NULL OR t.id=?2) GROUP BY s.id ORDER BY at DESC LIMIT 60`, month, topicId)
    .map((s) => ({ id: s.id as number, title: s.title as string, topic: s.topic as string, topicId: s.topic_id as number, at: s.at as string }));
  const week = key(6), four = key(27);
  return {
    days, ahead, gained, calibration, mistakes, covered, reviews: { n: reviews.n as number, held: (reviews.held ?? 0) as number }, cards: { n: recalled.n as number, held: (recalled.held ?? 0) as number },
    hoursWeek: topics.reduce((n, t) => n + (t.hours_week ?? 0), 0) as number,
    topics: topics.map((t) => {
      const skills = skillsOf(db, t.id), spent = (since: string) => Math.round((db.get("SELECT sum(seconds) s FROM activity WHERE topic_id=? AND day>=?", t.id, since)!.s ?? 0) / 60) as number;
      return { id: t.id as number, title: t.title as string, skills: skills.length, atTarget: skills.filter((s) => s.level >= t.target).length, held: skills.filter((s) => s.held).length, week: spent(week), month: spent(four), hoursWeek: t.hours_week as number | null, end: t.plan_state !== "none" && skills.length ? sizeOf(db, t, at).end : null };
    }),
  };
}
export type Progress = ReturnType<typeof progress>;

export function progressRoutes(r: Router, app: App) {
  r.on("GET", "/api/progress", ({ query }) => progress(app.db, new Date(), Number(query.get("topic")) || null));
  /** The page says every minute that someone is really at work in a topic. */
  r.on("POST", "/api/topics/:id/time", ({ params, body }) => { spend(app.db, topicBy(app.db, params[0]).id, Number(body.seconds) || 0); return {}; });
}
