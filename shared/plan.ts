/** How big a plan is and how long it takes. Rough on purpose, and corrected by the learner's own pace. */

export interface Size { steps: number; stepsLeft: number; level: number; held: boolean }

/** Answers that show the level itself, on top of one for each step. */
const EVIDENCE = 4;
/** Reviews until a skill can be left alone for months. */
const REVIEWS = 3;
export const MINUTES_PER_QUESTION = 4;

export const questionsFor = (steps: number, target: number) => steps + (target >= 5 ? EVIDENCE + 2 : EVIDENCE) + REVIEWS;

export function questionsLeft(s: Size, target: number): number {
  if (s.level >= target) return s.held ? 0 : REVIEWS;
  const evidence = questionsFor(0, target) - REVIEWS;
  return s.stepsLeft + Math.ceil(evidence * (1 - s.level / target)) + REVIEWS;
}
export const hoursFor = (questions: number) => (questions * MINUTES_PER_QUESTION) / 60;

/** The part of the learning time that goes into questions. The rest is reading, practice and work away from the screen. */
export const SHARE = 0.6;
export const hoursInAll = (questions: number) => hoursFor(questions) / SHARE;
/** A plan is too coarse when its skills stand for less than a third of the time its author says the goal takes. Exercises and reading can fill the rest. */
export const tooCoarse = (questions: number, hours: number) => hoursInAll(questions) < hours / 3;
/** What a unit can hold: less than three hours isn't a unit of its own, more than forty hides several. */
export const UNIT_HOURS = { least: 3, most: 40 };
/** How many units an outline of so many hours may have. */
export const unitsFor = (hours: number) => ({ least: Math.max(1, Math.ceil(hours / UNIT_HOURS.most)), most: Math.max(1, Math.floor(hours / UNIT_HOURS.least)) });
/** The other way round: the skills would take far longer than the goal is worth. */
export const tooLarge = (questions: number, hours: number) => hoursInAll(questions) > hours * 2;

/** Weeks until the end. The real pace counts as soon as there are two weeks of it; before that, the time the learner set aside. */
export function weeksLeft(o: { questions: number; hours: number; answers28: number; days: number; hoursWeek: number | null }): { weeks: number; by: "pace" | "hours" } | null {
  if (!o.questions) return null;
  if (o.days >= 14 && o.answers28 >= 10) return { weeks: o.questions / (o.answers28 / (Math.min(28, o.days) / 7)), by: "pace" };
  return o.hoursWeek ? { weeks: o.hours / o.hoursWeek, by: "hours" } : null;
}

/** Words that name a feeling of knowing and nothing anyone could see. */
export const vague = (title: string) => /^(understand|know|learn|be familiar|get familiar|familiari[sz]e|appreciate|grasp|introduction|intro|overview|basics?|fundamentals?|explore|study)\b/i.test(title.trim());

/** The skills a checkpoint asks about: every unit has its share, and within a unit those that were shown longest ago come first. */
export function sample<T extends { unitId: number; lastShown: string | null }>(skills: T[], most: number): T[] {
  if (skills.length <= most) return skills;
  const units = [...Map.groupBy(skills, (s) => s.unitId).values()].map((u) => [...u].sort((a, b) => (a.lastShown ?? "").localeCompare(b.lastShown ?? "")));
  const out = new Set<T>();
  for (let i = 0; out.size < most; i++) for (const u of units) if (u[i] && out.size < most) out.add(u[i]);
  return skills.filter((s) => out.has(s));
}
