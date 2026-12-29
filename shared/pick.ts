/**
 * Which model does which job. First a job says how much it demands, then the models are weighed against it:
 * what they can do, how much of their plan is left, and how they have done so far. No model is asked about it.
 */

/** In place of an account: the app chooses for every job. */
export const AUTO = "auto";

export type Power = 1 | 2 | 3 | 4;
/** What a model is for. The order is that of the providers' own families. */
export const POWERS: Record<Power, string> = { 1: "Light work", 2: "Everyday work", 3: "Hard work", 4: "The hardest work" };
export const LEANS = ["best", "balanced", "save"] as const;
export type Lean = (typeof LEANS)[number];

// ── What a model is ───────────────────────────────────────────────────────

export interface ModelFacts { id: string; name: string; efforts: string[]; isDefault?: boolean; /** The provider's own words. */ about?: string }

const FAMILIES: [RegExp, Power][] = [
  [/fable|mythos/, 4], [/opus/, 3], [/sonnet/, 2], [/haiku/, 1],
  [/astra/, 4], [/\bsol\b/, 3], [/terra/, 2], [/luna/, 1],
  [/carbon/, 4], [/neon/, 3], [/hydrogen/, 2], [/helium/, 1],
];
/** For families nobody has heard of yet: how their maker describes them. Asked in this order. */
const WORDS: [RegExp, Power][] = [
  [/fastest|affordable|cheapest|easier|quick|lightweight|high-volume/, 1], [/most capable|toughest|hardest|most powerful|most intelligent|frontier/, 4],
  [/complex|go-to|flagship|demanding/, 3], [/efficient|simpler|balance|everyday/, 2],
];
/** These hand the work on to other models, or do one special thing. */
const OTHER = /orchestrat|review|guard|image|audio|embed/;

/** 0 stands for a model that isn't used without being asked for. */
export function powerOf(m: ModelFacts): Power | 0 {
  const name = `${m.id} ${m.name}`.toLowerCase().replaceAll("-", " ");
  if (OTHER.test(name)) return 0;
  return FAMILIES.find(([is]) => is.test(name))?.[1] ?? WORDS.find(([is]) => is.test((m.about ?? "").toLowerCase()))?.[1] ?? (m.isDefault ? 3 : 0);
}
/** The name without its version: "claude-opus-5-5" and "claude-opus-6" are one family. */
export const familyOf = (id: string) => id.toLowerCase().replace(/[\d.]+/g, " ").replace(/[\s-]+/g, " ").trim();
export function versionOf(id: string): number {
  const m = /(?<!\d)(\d{1,2})(?:[.-](\d{1,2}))?(?!\d)/.exec(id);
  return m ? Number(m[1]) + Number(m[2] ?? 0) / 100 : 0;
}
const PAST = /previous generation|legacy|deprecated|older/i;
/** The newest model of each family. Older ones stay for those who choose them by hand. */
export function current<T extends ModelFacts>(models: T[]): T[] {
  const best = new Map<string, T>();
  for (const m of models) { const f = familyOf(m.id), was = best.get(f); if (!was || versionOf(m.id) > versionOf(was.id)) best.set(f, m); }
  const all = [...best.values()], fresh = all.filter((m) => !PAST.test(m.about ?? ""));
  return fresh.length ? fresh : all;
}

// ── What is left of a plan ────────────────────────────────────────────────

/** `part`: it only counts for models with this in their name. */
export interface Window { label: string; usedPercent: number; resetsAt: string | null; part?: string }

const HOUR = 3600_000;
const spanOf = (label: string) => { const h = /(\d+) ?h/i.exec(label); return /week/i.test(label) ? 168 * HOUR : h ? Number(h[1]) * HOUR : null; };
/** Used up this far, a window would end in the middle of the work. */
const FULL = 97;

/**
 * 0: what is left lasts until the window starts again. 1: nothing is left. In between, the part of the remaining time that isn't covered.
 * Half used is plenty an hour before the end and tight on the first day.
 */
export function strainOf(windows: Window[], model: string, now: Date): number {
  let most = 0;
  for (const w of windows) {
    if (w.part && !model.toLowerCase().includes(w.part)) continue;
    const ends = w.resetsAt ? Date.parse(w.resetsAt) : NaN, span = spanOf(w.label);
    if (ends <= now.getTime()) continue; // It has started again since this was read.
    if (w.usedPercent >= FULL) return 1;
    const left = Number.isNaN(ends) || !span ? 1 : Math.min(1, (ends - now.getTime()) / span);
    most = Math.max(most, 1 - (1 - w.usedPercent / 100) / left);
  }
  return Math.max(0, Math.min(0.99, most));
}

// ── What a job demands ────────────────────────────────────────────────────

/** How hard it is to judge an answer in a unit. The planner says so when it makes the plan. */
export type Demand = 1 | 2 | 3;
/** `care` is how long the model should think. `counts`: a mistake would stay, so nothing is saved here. `why` is said to the learner. */
export interface Need { power: Power; care: 1 | 2 | 3; why: string; counts?: boolean; quick?: boolean }

export interface Moment {
  mode: "diagnostic" | "learn" | "review" | "assessment"; act: string; demand: Demand;
  /** There is a map or a plan already. */
  mapped: boolean;
  /** Misses in a row on what was asked, with this answer not judged yet. */
  misses: number;
  length: number; images: number;
}
const LONG = 2500;

export function tutorNeed(m: Moment): Need {
  const base: Need = { quick: true, ...({
    1: { power: 2, care: 1, why: "Answers here are plainly right or wrong" },
    2: { power: 3, care: 1, why: "A usual lesson" },
    3: { power: 3, care: 2, why: "Here a wrong answer can look right" },
  } as const)[m.demand] };
  if (m.act === "contest") return { power: 4, care: 3, why: "You contested a grade, so another model judges it", counts: true };
  if (!m.mapped) return { power: 3, care: 2, why: "It draws the map of this topic", counts: true };
  if (m.mode === "assessment") return { power: m.demand === 3 ? 4 : 3, care: 2, why: "A test has to be judged strictly", counts: true };
  if (m.mode === "diagnostic") return { ...base, power: 3, care: m.demand === 3 ? 2 : 1, why: "It finds the place where you begin" };
  if (m.misses >= 2) return { power: Math.min(4, base.power + 1) as Power, care: 2, why: "This has been hard for a while, so a stronger model helps" };
  if (m.images) return { ...base, power: 3, care: 2, why: "There is a picture to read" };
  if (m.length > LONG) return { ...base, power: 3, care: 2, why: "There is a long answer to follow" };
  return base;
}

/** `review`: someone asks about the plan and waits for the answer. */
export type Phase = "outline" | "write" | "check" | "revise" | "review";
/** A plan with more units than this is worth handing over between its phases. */
export const LARGE_PLAN = 6;
export function plannerNeed(phase: Phase, o: { units: number; demand: Demand }): Need {
  if (phase === "write") return o.demand === 1 ? { power: 2, care: 2, why: "Writes the units" } : { power: 3, care: 2, why: "Writes the units" };
  if (phase === "review") return { power: o.units > LARGE_PLAN ? 4 : 3, care: 2, why: "It answers for the whole plan", quick: true };
  if (phase === "check") return o.units > LARGE_PLAN ? { power: 4, care: 3, why: "Checks the whole plan", counts: true } : { power: 3, care: 2, why: "Checks the plan" };
  return { power: 4, care: 3, why: phase === "outline" ? "The outline decides everything after it" : "Changes the plan", counts: true };
}

export type Role = "tutor" | "planner" | "librarian" | "builder";
export const ROLE_NEEDS = {
  librarian: { power: 2, care: 2, why: "Looks for material" }, maker: { power: 3, care: 2, why: "Makes your addition" },
  builder: { power: 4, care: 3, why: "Changes the app itself", counts: true }, scout: { power: 3, care: 2, why: "Looks for improvements" },
} satisfies Record<string, Need>;

/** What the learner prefers moves a need by one rung, but never below what a lasting judgement takes. */
export function leaning(n: Need, lean: Lean): Need {
  if (lean === "best") return { ...n, power: Math.min(4, n.power + 1) as Power, care: Math.min(3, n.care + 1) as Need["care"] };
  if (lean === "save") return { ...n, power: Math.max(n.counts ? Math.min(3, n.power) : 1, n.power - 1) as Power, care: Math.max(n.counts ? 2 : 1, n.care - 1) as Need["care"] };
  return n;
}

// ── The choice ────────────────────────────────────────────────────────────

export interface Candidate {
  accountId: string; provider: string; model: string; name: string; efforts: string[]; power: Power;
  /** See strainOf. */
  strain: number;
  /** How often it failed or was corrected lately, from 0 to 1. */
  trouble: number;
  /** How long the learner waits for an answer, in seconds. Null as long as nobody knows. */
  seconds: number | null;
}
export interface Known { accountId: string; provider: string; model: string }

/** Lower is better. A rung too low weighs most; one too high only wastes. */
export function weigh(c: Candidate, n: Need, o: { last?: Known | null; not?: Known | null } = {}): number {
  const over = c.power - n.power;
  let w = over < 0 ? -over * 3 : over * 1.2 * (1 + 2 * c.strain);
  w += c.strain >= 1 ? 50 : c.strain * 4;
  w += c.trouble * 4;
  if (n.quick && c.seconds !== null) w += Math.min(1, Math.max(0, (c.seconds - 25) / 60)) * 0.9;
  // A topic keeps its voice, unless there is a reason to change.
  if (o.last?.accountId === c.accountId) w -= o.last.model === c.model ? 1 : 0.6;
  // A second opinion comes from someone else.
  if (o.not) w += familyOf(o.not.model) === familyOf(c.model) ? 4 : o.not.provider === c.provider ? 0.8 : 0;
  return w;
}
/** The best one for the job. The candidates come in the learner's order of accounts, which decides between equals. */
export function choose(all: Candidate[], n: Need, o: { last?: Known | null; not?: Known | null } = {}): Candidate | null {
  let best: Candidate | null = null, least = Infinity;
  for (const c of all) { const w = weigh(c, n, o); if (w < least - 0.01) { best = c; least = w; } }
  return best;
}

const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
/** A model below the job thinks longer, one above it doesn't have to. */
export function effortFor(c: { efforts: string[]; power: Power }, n: Need): string {
  const known = c.efforts.filter((e) => EFFORTS.includes(e));
  if (!known.length) return "";
  const care = Math.min(4, Math.max(1, n.care + (c.power < n.power ? 1 : c.power > n.power && n.care > 1 ? -1 : 0))), want = care + EFFORTS.indexOf("minimal");
  return known.toSorted((a, b) => Math.abs(EFFORTS.indexOf(a) - want) - Math.abs(EFFORTS.indexOf(b) - want) || EFFORTS.indexOf(a) - EFFORTS.indexOf(b))[0];
}

/** Turns in a row that needed less, before a running conversation is handed down again. Every handover begins with a new brief. */
export const CALM = 6;
