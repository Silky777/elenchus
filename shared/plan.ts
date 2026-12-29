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
/** What skills with so many steps each take, with the reading and practice around them. */
export const hoursOf = (steps: number[], target: number) => hoursInAll(steps.reduce((n, s) => n + questionsFor(s, target), 0));
/** A usual skill has about five steps. */
export const skillsIn = (hours: number, target: number) => Math.max(1, Math.round(hours / hoursOf([5], target)));
/** Who agreed to so many hours doesn't get a plan that takes half as long again. */
export const overAgreed = (hours: number, agreed: number) => hours > agreed * 1.5;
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

/** What it takes to be done by a day, in hours a week. Null when the day has passed. */
export function paceOf(hoursLeft: number, until: string, at: Date): { hoursWeek: number; weeks: number } | null {
  const weeks = (Date.parse(until) + 86400_000 - at.getTime()) / (7 * 86400_000);
  return weeks <= 0 ? null : { weeks, hoursWeek: hoursLeft / Math.max(1 / 7, weeks) };
}

/** How much the planner may ask before it plans: rounds, and questions in each of them. */
export const ASKING = { little: { rounds: 1, most: 4 }, needed: { rounds: 2, most: 6 }, thorough: { rounds: 5, most: 8 } } as const;
export type Asking = keyof typeof ASKING;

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

/** Puts skills below what they build on: each layer needs only what stands above it. Inside a layer, neighbours of the same skills stay close. */
export function layers(skills: { id: number; builds: number[] }[]): number[][] {
  const by = new Map(skills.map((s) => [s.id, s])), depth = new Map<number, number>(), out: number[][] = [], place = new Map<number, number>();
  const deep = (id: number, path: number[]): number => {
    if (depth.has(id)) return depth.get(id)!;
    const d = Math.max(-1, ...by.get(id)!.builds.filter((b) => by.has(b) && !path.includes(b)).map((b) => deep(b, [...path, id]))) + 1;
    depth.set(id, d);
    return d;
  };
  for (const s of skills) (out[deep(s.id, [])] ??= []).push(s.id);
  for (const layer of out) {
    const mean = (id: number) => { const b = by.get(id)!.builds.filter((x) => place.has(x)); return b.length ? b.reduce((n, x) => n + place.get(x)!, 0) / b.length : 0.5; };
    const sorted = layer.map((id, i) => ({ id, i, m: mean(id) })).sort((x, y) => x.m - y.m || x.i - y.i);
    sorted.forEach((x, i) => { layer[i] = x.id; place.set(x.id, (i + 0.5) / layer.length); });
  }
  return out;
}
