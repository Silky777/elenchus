import type { Db } from "./db.ts";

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
};
export type Prefs = typeof DEFAULTS;

const CHOICES: { [K in keyof Prefs]?: readonly Prefs[K][] } = { enter: ["line", "send"], theme: ["dark", "light", "system"], accent: ["purple", "blue", "green", "amber", "rose"], reading: ["sans", "serif"] };
const RANGE: { [K in keyof Prefs]?: [number, number] } = { size: [12, 20], width: [560, 1200], newCards: [0, 200], retention: [75, 97] };

export function prefsOf(db: Db): Prefs { return { ...DEFAULTS, ...JSON.parse(db.setting("prefs") ?? "{}") }; }
/** Takes over what makes sense and leaves out the rest. */
export function setPrefs(db: Db, more: Record<string, unknown>): Prefs {
  const next = prefsOf(db) as Record<string, unknown>;
  for (const key of Object.keys(DEFAULTS) as (keyof Prefs)[]) {
    const v = more[key];
    if (v === undefined || typeof v !== typeof DEFAULTS[key]) continue;
    const list = CHOICES[key] as readonly unknown[] | undefined, range = RANGE[key];
    if (list && !list.includes(v)) continue;
    next[key] = range ? Math.min(range[1], Math.max(range[0], Math.round(v as number))) : typeof v === "string" ? v.slice(0, 4000) : v;
  }
  db.setSetting("prefs", JSON.stringify(next));
  return next as Prefs;
}
