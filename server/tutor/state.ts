import type { Db, Row } from "../db.ts";
import { isDue, LEVELS, missesInARow, missing, type Check, type SkillState } from "../../shared/rules.ts";

export const toCheck = (c: Row): Check => ({ answerId: c.answer_id, verdict: c.verdict, kind: c.kind, aided: !!c.aided, openBook: !!c.open_book });
export const checksOf = (db: Db, skillId: number): Check[] =>
  db.all("SELECT answer_id, verdict, kind, aided, open_book FROM checks WHERE skill_id=? ORDER BY id", skillId).map(toCheck);
/** Misses since the last right answer. The diagnostic doesn't count: nobody tried to lead the learner there. */
export const missesOf = (db: Db, skillId: number): number =>
  missesInARow(db.all("SELECT answer_id, verdict, kind, aided, open_book FROM checks WHERE skill_id=? AND purpose<>'diagnostic' ORDER BY id", skillId).map(toCheck));

export const stateOf = (s: Row): SkillState => ({ level: s.level, held: !!s.held, step: s.step, dueAt: s.due_at });

export const stagesOf = (db: Db, topicId: number) => db.all("SELECT * FROM stages WHERE topic_id=? ORDER BY position, id", topicId);
export const unitsOf = (db: Db, topicId: number) => db.all("SELECT * FROM units WHERE topic_id=? AND state<>'gone' ORDER BY position, id", topicId);
export const skillsOf = (db: Db, topicId: number) =>
  db.all("SELECT s.* FROM skills s JOIN units u ON u.id=s.unit_id WHERE s.topic_id=? AND s.retired=0 ORDER BY u.position, u.id, s.position, s.id", topicId);
export const stepsOf = (db: Db, skillId: number) => db.all("SELECT * FROM steps WHERE skill_id=? ORDER BY position, id", skillId);
export const stepsLeft = (db: Db, skillId: number) => db.get("SELECT count(*) n FROM steps WHERE skill_id=? AND shown_at IS NULL", skillId)!.n as number;
/** A topic can have several chats. 0 is the one with the lessons, which every topic has; the diagnostic and the assessments are only there. */
export const LESSONS = 0;
export const openSession = (db: Db, topicId: number, chat = LESSONS) => db.get("SELECT * FROM sessions WHERE topic_id=? AND state='open' AND chat_id IS ? ORDER BY id DESC LIMIT 1", topicId, chat || null);
export const openQuestion = (db: Db, topicId: number, chat = LESSONS) => db.get("SELECT q.* FROM questions q JOIN sessions s ON s.id=q.session_id WHERE q.topic_id=? AND q.state IN ('open','answered') AND s.chat_id IS ? ORDER BY q.id DESC LIMIT 1", topicId, chat || null);
/** Questions that wait in any chat of a topic. What is said or shown in one chat can answer a question in another. */
export const openQuestions = (db: Db, topicId: number) => db.all("SELECT q.*, coalesce(s.chat_id, 0) chat FROM questions q JOIN sessions s ON s.id=q.session_id WHERE q.topic_id=? AND q.state='open' ORDER BY q.id", topicId);
/** A chat drops only its own question when it moves on. */
export const dropOpen = (db: Db, topicId: number, chat: number) => db.run("UPDATE questions SET state='dropped' WHERE state='open' AND session_id IN (SELECT id FROM sessions WHERE topic_id=? AND chat_id IS ?)", topicId, chat || null);
export const chatsOf = (db: Db, topicId: number) => db.all("SELECT * FROM chats WHERE topic_id=? ORDER BY id", topicId);
/** A topic as one of its chats sees it: each chat can work on a skill of its own. */
export function topicIn(db: Db, topicId: number, chat = LESSONS): Row | undefined {
  const t = db.get("SELECT * FROM topics WHERE id=?", topicId);
  if (!t || !chat) return t;
  const c = db.get("SELECT focus_skill FROM chats WHERE id=? AND topic_id=?", chat, topicId);
  return c?.focus_skill ? { ...t, focus_skill: c.focus_skill } : t;
}
export function setFocus(db: Db, topicId: number, chat: number, skill: number) { if (chat) db.update("chats", chat, { focus_skill: skill }); else db.update("topics", topicId, { focus_skill: skill }); }
/** While a plan is being made and until the learner agrees to it, no lesson runs. */
export const planOpen = (topic: Row) => topic.plan_state !== "none" && !topic.plan_ok;

const taught = (checks: Row[]) => missesInARow(checks.filter((c) => c.purpose !== "diagnostic").map(toCheck));
/** `all` holds the rows of a whole topic, so that a plan of hundreds of skills doesn't ask the database for each one. */
export function skillView(db: Db, s: Row, target: number, now: Date, all?: { checks: Map<number, Row[]>; steps: Map<number, Row[]>; builds: Map<number, number[]> }) {
  const rows = all ? all.checks.get(s.id) ?? [] : db.all("SELECT * FROM checks WHERE skill_id=? ORDER BY id", s.id), checks = rows.map(toCheck);
  const builds = (all ? all.builds : needsOf(db, s.topic_id)).get(s.id) ?? [];
  const steps = (all ? all.steps.get(s.id) ?? [] : stepsOf(db, s.id)).map((x) => ({ id: x.id as number, title: x.title as string, shown: !!x.shown_at }));
  return {
    id: s.id as number, unitId: s.unit_id as number, title: s.title as string, description: s.description as string,
    level: s.level as number, levelName: LEVELS[s.level] as string, held: !!s.held, dueAt: s.due_at as string | null, due: isDue({ dueAt: s.due_at }, now),
    /** The skills it builds on. */ builds,
    needs: missing(s.level, checks, steps.filter((x) => !x.shown).length), steps, misses: taught(rows), checks: checks.length, atTarget: s.level >= target,
  };
}
export type SkillView = ReturnType<typeof skillView>;
export function skillViews(db: Db, topicId: number, target: number, now: Date): SkillView[] {
  const by = (sql: string) => Map.groupBy(db.all(sql, topicId), (r) => r.skill_id as number);
  const all = { checks: by("SELECT id, skill_id, answer_id, verdict, kind, purpose, aided, open_book FROM checks WHERE topic_id=? ORDER BY id"), steps: by("SELECT * FROM steps WHERE topic_id=? ORDER BY position, id"), builds: needsOf(db, topicId) };
  return skillsOf(db, topicId).map((s) => skillView(db, s, target, now, all));
}

/** What each skill builds on. */
export const needsOf = (db: Db, topicId: number): Map<number, number[]> => {
  const out = new Map<number, number[]>();
  for (const r of db.all("SELECT n.skill_id, n.needs_id FROM skill_needs n JOIN skills s ON s.id=n.skill_id JOIN skills b ON b.id=n.needs_id WHERE s.topic_id=? AND s.retired=0 AND b.retired=0", topicId)) out.set(r.skill_id, [...(out.get(r.skill_id) ?? []), r.needs_id]);
  return out;
};
/** Everything below a skill, with how many steps down it is. */
export function below(needs: Map<number, number[]>, skill: number, depth: number): Map<number, number> {
  const out = new Map<number, number>();
  let row = [skill];
  for (let d = 1; d <= depth && row.length; d++) { row = row.flatMap((id) => needs.get(id) ?? []).filter((id) => id !== skill && !out.has(id)); for (const id of row) out.set(id, d); }
  return out;
}

const several = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The checkpoint of a stage opens when its skills are at the target and have held. A large stage may have a few that still have to hold. */
export function stageReadiness(db: Db, topic: Row, stageId: number, all = { units: unitsOf(db, topic.id), skills: skillsOf(db, topic.id) }) {
  const units = all.units.filter((u) => u.stage_id === stageId), ids = new Set(units.map((u) => u.id));
  const skills = all.skills.filter((s) => ids.has(s.unit_id)), later = units.filter((u) => u.state === "later").length;
  const below = skills.filter((s) => s.level < topic.target).length, unheld = skills.filter((s) => s.level >= topic.target && !s.held).length;
  const left: string[] = [];
  if (later) left.push(`${several(later, "unit")} not written out yet`);
  if (below) left.push(`${several(below, "skill")} below level ${topic.target}`);
  if (unheld > Math.floor(skills.length / 16)) left.push(`${unheld} not yet held through a review`);
  return { ready: !!skills.length && !left.length, left };
}

/** The final assessment opens when every skill is at its target and has held through a review, or every stage is passed. */
export function readiness(db: Db, topic: Row) {
  const stages = stagesOf(db, topic.id);
  if (stages.length > 1) {
    const open = stages.filter((s) => s.state !== "passed").length;
    return { ready: !open, left: open ? [`${several(open, "stage")} to pass first`] : [] };
  }
  const skills = skillsOf(db, topic.id), later = unitsOf(db, topic.id).filter((u) => u.state === "later").length;
  const below = skills.filter((s) => s.level < topic.target).length, unheld = skills.filter((s) => s.level >= topic.target && !s.held).length;
  const left: string[] = [];
  if (!skills.length) left.push("no skill map yet");
  if (later) left.push(`${several(later, "unit")} not started`);
  if (below) left.push(`${several(below, "skill")} below level ${topic.target}`);
  if (unheld) left.push(`${unheld} not yet held through a review`);
  return { ready: !left.length, left };
}
