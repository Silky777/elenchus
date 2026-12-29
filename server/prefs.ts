import type { Db } from "./db.ts";
import { LEANS, type Lean } from "../shared/pick.ts";

/** What the learner has set about the app itself. Kept with their data, so an update of the app doesn't touch it. */
const DEFAULTS = {
  /** What Enter does while writing to the tutor. Ctrl+Enter always sends. */
  enter: "line" as "line" | "send",
  theme: "dark" as "dark" | "light" | "system", accent: "purple" as "purple" | "blue" | "green" | "amber" | "rose",
  /** Size of the text in pixels, and how wide a line of it gets. */
  size: 14, width: 780, reading: "sans" as "sans" | "serif",
  /** Says so in the system's notifications when the tutor or the planner is done and the page isn't in view. */
  notify: false,
  newCards: 15, retention: 90,
  /** How the learner wants to be taught, in every topic. */
  manner: "",
  /** The automatic choice of a model: what it leans to, the accounts it leaves alone, and what the learner has said a family of models is for. */
  lean: "balanced" as Lean, notAuto: [] as string[], powers: {} as Record<string, number>,
  /** Small judgements by Jev, when OMP Pass is signed in. */
  jev: true,
  /** How many minutes of learning a day are planned for. 0 leaves it open. */
  minutes: 0,
};
export type Prefs = typeof DEFAULTS;

const CHOICES: { [K in keyof Prefs]?: readonly Prefs[K][] } = { enter: ["line", "send"], theme: ["dark", "light", "system"], accent: ["purple", "blue", "green", "amber", "rose"], reading: ["sans", "serif"], lean: LEANS };
const RANGE: { [K in keyof Prefs]?: [number, number] } = { size: [12, 20], width: [560, 1200], newCards: [0, 200], retention: [75, 97], minutes: [0, 720] };

export function prefsOf(db: Db): Prefs { return { ...DEFAULTS, ...JSON.parse(db.setting("prefs") ?? "{}") }; }
/** Takes over what makes sense and leaves out the rest. */
export function setPrefs(db: Db, more: Record<string, unknown>): Prefs {
  const next = prefsOf(db) as Record<string, unknown>;
  for (const key of Object.keys(DEFAULTS) as (keyof Prefs)[]) {
    const v = more[key];
    if (v === undefined || v === null || typeof v !== typeof DEFAULTS[key]) continue;
    if (key === "notAuto") { if (Array.isArray(v)) next.notAuto = v.map(String).slice(0, 50); continue; }
    if (key === "powers") { next.powers = Object.fromEntries(Object.entries(v as object).filter(([, n]) => [0, 1, 2, 3, 4].includes(n as number)).slice(0, 200)); continue; }
    const list = CHOICES[key] as readonly unknown[] | undefined, range = RANGE[key];
    if (list && !list.includes(v)) continue;
    next[key] = range ? Math.min(range[1], Math.max(range[0], Math.round(v as number))) : typeof v === "string" ? v.slice(0, 4000) : v;
  }
  db.setSetting("prefs", JSON.stringify(next));
  return next as Prefs;
}
