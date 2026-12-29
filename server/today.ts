import type { App } from "./app.ts";
import { cardCounts } from "./cards.ts";
import type { Db } from "./db.ts";
import type { Router } from "./http.ts";
import { prefsOf } from "./prefs.ts";
import { dayKey } from "./progress.ts";
import { nextSkill, sizeOf, unitNow } from "./tutor/plan.ts";
import { openSession, planOpen, skillsOf } from "./tutor/state.ts";
import { share } from "../shared/day.ts";
import { paceOf } from "../shared/plan.ts";
import { isDue } from "../shared/rules.ts";

/** What a day holds across all topics: what would be forgotten comes first, then the lessons share what is left of the time. */
export function today(db: Db, at = new Date()) {
  const prefs = prefsOf(db), day = dayKey(at), spent = new Map(db.all("SELECT topic_id, seconds FROM activity WHERE day=?", day).map((r) => [r.topic_id as number, r.seconds / 60]));
  const cards = cardCounts(db, at), topics = db.all("SELECT * FROM topics WHERE state<>'archived' ORDER BY touched_at DESC").map((t) => {
    const skills = skillsOf(db, t.id), open = !planOpen(t) && skills.length > 0, size = open && t.plan_state !== "none" ? sizeOf(db, t, at) : null;
    const next = open ? nextSkill(db, t) : undefined, pace = size && t.until ? paceOf(size.hoursLeft, t.until, at) : null;
    return {
      id: t.id as number, title: t.title as string, due: skills.filter((s) => isDue({ dueAt: s.due_at }, at)).length, unit: (open ? unitNow(db, t)?.title ?? "" : "") as string, next: (next?.title ?? "") as string,
      hoursWeek: (pace ? Math.max(pace.hoursWeek, t.hours_week ?? 0) : t.hours_week) as number | null, until: t.until as string | null, spent: Math.round(spent.get(t.id) ?? 0),
      testing: openSession(db, t.id)?.mode === "assessment", starting: !open || openSession(db, t.id)?.mode === "diagnostic",
      reading: db.get("SELECT r.id, r.heading, s.id source, s.title FROM readings r JOIN sources s ON s.id=r.source_id WHERE r.topic_id=? AND r.state='assigned' ORDER BY r.id DESC LIMIT 1", t.id) as { id: number; heading: string; source: number; title: string } | undefined ?? null,
    };
  });
  const week = topics.reduce((n, t) => n + (t.hoursWeek ?? 0), 0), minutes = prefs.minutes || Math.round((week * 60) / 7), used = [...spent.values()].reduce((n, m) => n + m, 0);
  return { ...share({ minutes, spent: used, cards: { due: cards.due, fresh: cards.fresh }, topics }), minutes, spent: Math.round(used), own: prefs.minutes > 0 };
}
export type Today = ReturnType<typeof today>;

export const todayRoutes = (r: Router, app: App) => { r.on("GET", "/api/today", () => today(app.db)); };
