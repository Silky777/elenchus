/**
 * What counts as knowing something. The tutor judges single answers; these rules decide
 * what the answers add up to. No model can raise a level by saying so.
 */

export const LEVELS = ["Unaware", "Heard of it", "Can follow along", "Can do with help", "Can do independently", "Can teach it"] as const;

export const KINDS = ["recall", "predict", "why", "find_flaw", "apply", "connect", "practice", "edge_case", "teach_back"] as const;
export type Kind = (typeof KINDS)[number];
export type Verdict = "correct" | "partial" | "incorrect" | "stuck";
export type Purpose = "diagnostic" | "learn" | "review" | "assessment";

/** Kinds that make the learner use an idea and not only state it. */
const USES = new Set<string>(["predict", "find_flaw", "apply", "practice", "edge_case"]);

export interface Check {
  answerId: number;
  verdict: Verdict;
  kind: string;
  /** A hint, a miss just before, or a recent explanation came first. */
  aided: boolean;
  /** The learner looked at a source while the question was open. */
  openBook: boolean;
}

/** The checks since the last wrong answer. Only these count. */
export function windowOf(checks: Check[]): Check[] {
  const miss = checks.findLastIndex((c) => c.verdict === "incorrect");
  return checks.slice(miss + 1);
}

/**
 * The highest level that the answers since the last miss support. A skill made of steps
 * stays below "can do independently" until every step has been shown.
 */
export function supported(checks: Check[], stepsLeft = 0): number {
  const level = fromAnswers(checks);
  return stepsLeft > 0 ? Math.min(3, level) : level;
}
function fromAnswers(checks: Check[]): number {
  if (!checks.length) return 0;
  const right = distinct(windowOf(checks).filter((c) => c.verdict === "correct"));
  const alone = right.filter((c) => !c.aided);
  if (right.length < 2 || !alone.length) return 1;
  if (!right.some((c) => USES.has(c.kind))) return 2;
  const memory = alone.filter((c) => !c.openBook);
  if (alone.length < 3 || !memory.length || !alone.some((c) => USES.has(c.kind)) || new Set(alone.map((c) => c.kind)).size < 2) return 3;
  if (!memory.some((c) => c.kind === "edge_case") || !memory.some((c) => c.kind === "teach_back")) return 4;
  return 5;
}

/** One answer is one piece of evidence, however often it is graded. */
function distinct(checks: Check[]): Check[] {
  const seen = new Set<number>();
  return checks.filter((c) => !seen.has(c.answerId) && !!seen.add(c.answerId));
}

/** What is still missing for the next level, in the learner's terms. */
export function missing(level: number, checks: Check[], stepsLeft = 0): string[] {
  if (level >= 5) return [];
  const right = distinct(windowOf(checks).filter((c) => c.verdict === "correct"));
  const alone = right.filter((c) => !c.aided);
  const memory = alone.filter((c) => !c.openBook);
  const out: string[] = [];
  const more = (n: number, what: string) => { if (n > 0) out.push(`${n} more ${what}${n > 1 ? "s" : ""}`); };
  if (level < 1) return ["a first answer"];
  if (level < 3) {
    more(2 - right.length, "correct answer");
    if (!alone.length) out.push("one of them without a hint");
    if (level === 2 && !right.some((c) => USES.has(c.kind))) out.push("one where you use the idea (predict, apply or find a flaw)");
    return out;
  }
  if (level === 3) {
    more(3 - alone.length, "correct answer without a hint");
    if (!memory.length) out.push("one from memory, with the sources closed");
    if (!alone.some((c) => USES.has(c.kind))) out.push("one where you use the idea without help");
    if (alone.length && new Set(alone.map((c) => c.kind)).size < 2) out.push("a different kind of question");
    if (stepsLeft > 0) out.push(`${stepsLeft} step${stepsLeft > 1 ? "s" : ""} not shown yet`);
    return out;
  }
  if (supported(checks) < 4) out.push("the evidence for level 4 again, after your last miss");
  if (!memory.some((c) => c.kind === "edge_case")) out.push("an edge case, from memory");
  if (!memory.some((c) => c.kind === "teach_back")) out.push("explaining it as if you were teaching it, from memory");
  return out;
}

/** Days between reviews. Every review that holds moves one step along. */
export const LADDER = [1, 3, 7, 16, 35, 75, 150];

export interface SkillState { level: number; held: boolean; step: number; dueAt: string | null }

/** Reviews fall due at 4 in the morning, so "tomorrow" is ready whenever the learner gets up. */
export function dueIn(days: number, now: Date): string {
  const d = new Date(now);
  if (d.getHours() < 4) d.setDate(d.getDate() - 1);
  d.setDate(d.getDate() + days);
  d.setHours(4, 0, 0, 0);
  return d.toISOString();
}

export const isDue = (s: { dueAt: string | null }, now: Date) => !!s.dueAt && new Date(s.dueAt) <= now;

/** The state of a skill after one more check. `checks` includes the new one, last. */
export function afterCheck(s: SkillState, checks: Check[], purpose: Purpose, now: Date, stepsLeft = 0): SkillState {
  const last = checks[checks.length - 1];
  const due = isDue(s, now);
  const next = { ...s };
  if (purpose === "diagnostic") return next; // Levels come from the placement at its end.
  const testing = purpose === "review" || purpose === "assessment";
  if (last.verdict === "incorrect") {
    next.level = Math.max(1, testing ? s.level - 1 : s.level);
    if (testing) { next.held = false; next.step = 0; next.dueAt = next.level >= 3 ? dueIn(LADDER[0], now) : null; }
    return next;
  }
  if (last.verdict !== "correct") {
    next.level = Math.max(1, s.level);
    // Not wrong, but not held either: it comes back tomorrow.
    if (testing && due) { next.step = Math.max(0, s.step - 1); next.dueAt = dueIn(LADDER[0], now); }
    return next;
  }
  next.level = Math.max(s.level, supported(checks, stepsLeft));
  if (next.level >= 3 && !s.dueAt) { next.step = 0; next.dueAt = dueIn(LADDER[0], now); }
  // Only an answer without help shows that it held over the days since the last one.
  else if (due && !last.aided && !last.openBook) {
    next.held = true;
    next.step = Math.min(s.step + 1, LADDER.length - 1);
    next.dueAt = dueIn(LADDER[next.step], now);
  }
  return next;
}

/** How far down a right answer reaches along what a skill builds on. */
export const CREDIT_DEPTH = 3;
/**
 * A right answer without help on a harder skill also used what that skill builds on. It proves nothing about it,
 * but its review can wait: half its present interval one step down, a quarter two steps down, and never more than
 * twice the interval after the last time it was asked about itself. Returns the new date, or null if nothing changes.
 */
export function credited(s: SkillState, lastAt: string | null, depth: number, now: Date): string | null {
  if (s.level < 3 || !s.dueAt || !lastAt) return null;
  const wait = Math.floor(LADDER[s.step] * 0.5 ** depth);
  if (wait < 1) return null;
  const to = [dueIn(wait, now), dueIn(LADDER[s.step] * 2, new Date(lastAt))].sort()[0];
  return to > s.dueAt ? to : null;
}

/** A diagnostic can place, but not prove: independence has to be shown in lessons. */
export function placementCap(checks: Check[]): number {
  if (!checks.length) return 2;
  if (checks.some((c) => c.verdict === "correct")) return 3;
  return checks.some((c) => c.verdict === "partial") ? 2 : 1;
}

/** How many answers in a row missed on a skill, counted back from the last one. */
export function missesInARow(checks: Check[]): number {
  let n = 0;
  for (let i = checks.length - 1; i >= 0 && checks[i].verdict !== "correct"; i--) n++;
  return n;
}

export const MISSES_BEFORE_TELLING = 2;
/** After an explanation, this many answers on the skill's topic count as aided. */
export const ANSWERS_AFTER_TELLING = 3;
/** This soon after reading in a source, a review shows the reading and not what has stayed. */
export const READING_FADES = 15 * 60_000;
export const justRead = (readAt: string | null | undefined, now: Date) => !!readAt && now.getTime() - Date.parse(readAt) < READING_FADES;

/** Does the quoted text really stand in the answer? Spacing, case and quote marks may differ. */
export function quoted(quote: string, answer: string): boolean {
  const flat = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[“”„"'‘’`]/g, "").replace(/[‐-―−]/g, "-").replace(/\s+/g, " ").trim();
  const q = flat(quote).replace(/^(\.\.\.|…)|(\.\.\.|…)$/g, "").trim();
  return q.length > 0 && flat(answer).includes(q);
}
