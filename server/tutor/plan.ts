import { now, type Db, type Row } from "../db.ts";
import { Refused } from "../tools.ts";
import { ASKING, hoursInAll, hoursOf, questionsFor, questionsLeft, sample, vague, weeksLeft, type Asking } from "../../shared/plan.ts";
import { LEVELS } from "../../shared/rules.ts";
import { checksOf, skillsOf, skillView, stagesOf, stepsOf, unitsOf } from "./state.ts";

/** The learning plan: stages hold units, units hold skills, skills hold steps. Small topics have units only. */

export interface NewSkill { id?: number; title: string; description?: string; steps?: (string | { id?: number; title: string })[]; /** Ids or titles of skills that come before it. */ needs?: (number | string)[] }
export interface NewUnit { id?: number; title: string; aim?: string; /** What it teaches of a book that the plan follows. */ covers?: Covered[] }
export interface Covered { source: number; section: string; title: string }
/** Reading that goes with a unit. Without a source it is something the learner doesn't have yet. */
export interface PlannedReading { source?: number; section?: string; what: string; why: string }
/** A question before the plan. Without options the learner writes. */
export interface PlanQuestion { question: string; why?: string; kind?: "one" | "many" | "text" | "scale"; options: string[]; low?: string; high?: string }
export interface NewStage { id?: number; title: string; outcome?: string; units: NewUnit[] }
/** What the planner knows besides the plan itself. */
export interface PlanFacts {
  summary?: string; hours?: number; basis?: string; language?: string; checked?: boolean; coarse?: number;
  /** How much the learner wants to be asked, the rounds so far, and whether they have asked for more or said that it's enough. */
  asking?: Asking; rounds?: number; extra?: number; enough?: boolean; more?: boolean;
  questions?: PlanQuestion[]; answers?: { question: string; answer: string }[];
  /** The books that the plan follows chapter by chapter, and the chapters it leaves out. */
  books?: number[]; leftOut?: (Covered & { why: string })[];
  /** Units to be written or worked over by themselves, after the learner agreed to a change. */
  only?: { unit: number; how: string; /** What it may take, by what the learner was told. */ hours?: number }[];
  wish?: string; notes?: string[]; problem?: string; choice?: { accountId: string; model: string; effort: string } | null;
}
export const factsOf = (topic: Row): PlanFacts => JSON.parse(topic.plan || "{}");
export function setFacts(db: Db, topicId: number, more: PlanFacts) {
  const t = db.get("SELECT plan FROM topics WHERE id=?", topicId);
  if (t) db.update("topics", topicId, { plan: JSON.stringify({ ...factsOf(t), ...more }) });
}

export const askingOf = (v: unknown): Asking => (typeof v === "string" && v in ASKING ? v as Asking : "needed");
/** What is left of the questions before the plan. */
export function roundsLeft(f: PlanFacts) { const a = ASKING[f.asking ?? "needed"]; return { left: f.enough ? 0 : Math.max(0, a.rounds + (f.extra ?? 0) - (f.rounds ?? 0)), most: a.most }; }

export const MOST_SKILLS = 12;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// ── Writing ───────────────────────────────────────────────────────────────

/** Steps keep what was shown for them as long as their id or their wording stays. */
function saveSteps(db: Db, topicId: number, skillId: number, steps: NonNullable<NewSkill["steps"]>) {
  const old = stepsOf(db, skillId), kept = new Set<number>();
  steps.map((s) => (typeof s === "string" ? { title: s, id: undefined } : s)).filter((s) => s.title.trim()).forEach((s, i) => {
    const was = old.find((o) => o.id === s.id && !kept.has(o.id)) ?? old.find((o) => !kept.has(o.id) && same(o.title, s.title));
    if (was) { db.update("steps", was.id, { title: s.title.trim(), position: i }); kept.add(was.id); }
    else kept.add(db.insert("steps", { topic_id: topicId, skill_id: skillId, title: s.title.trim(), position: i }));
  });
  for (const o of old) if (!kept.has(o.id)) db.run("DELETE FROM steps WHERE id=?", o.id);
}

/** Puts skills into a unit. A new skill with the title of an old one is that skill: its history must not get lost. */
function placeSkills(db: Db, topicId: number, unitId: number, skills: NewSkill[], old: Row[], kept: Set<number>): [number, NewSkill][] {
  const placed: [number, NewSkill][] = [];
  skills.forEach((s, k) => {
    const was = old.find((x) => x.id === s.id && !kept.has(x.id)) ?? old.find((x) => !kept.has(x.id) && same(x.title, s.title));
    let id = was?.id as number | undefined;
    if (id) db.update("skills", id, { unit_id: unitId, title: s.title, description: s.description || was!.description, position: k, retired: 0 });
    else id = db.insert("skills", { topic_id: topicId, unit_id: unitId, title: s.title, description: s.description ?? "", position: k });
    kept.add(id);
    if (s.steps) saveSteps(db, topicId, id, s.steps);
    placed.push([id, s]);
  });
  return placed;
}
/** What a skill builds on. Only what comes earlier in the plan counts, so nothing can depend on itself. */
function linkNeeds(db: Db, topicId: number, placed: [number, NewSkill][]) {
  if (!placed.some(([, s]) => s.needs)) return;
  const all = skillsOf(db, topicId), at = new Map(all.map((s, i) => [s.id as number, i]));
  for (const [id, s] of placed) {
    if (!s.needs) continue;
    db.run("DELETE FROM skill_needs WHERE skill_id=?", id);
    for (const n of s.needs) {
      const it = typeof n === "number" ? all.find((x) => x.id === n) : all.findLast((x) => same(x.title, n) && at.get(x.id)! < at.get(id)!);
      if (it && at.get(it.id)! < at.get(id)!) db.run("INSERT OR IGNORE INTO skill_needs(skill_id, needs_id) VALUES (?,?)", id, it.id);
    }
  }
}
function dropSkill(db: Db, s: Row) {
  if (checksOf(db, s.id).length) db.update("skills", s.id, { retired: 1 });
  else db.run("DELETE FROM skills WHERE id=?", s.id);
}
/** A unit that still holds retired skills stays in the database, out of sight. */
function dropUnit(db: Db, id: number) {
  if (db.get("SELECT 1 FROM skills WHERE unit_id=?", id)) db.update("units", id, { state: "gone" });
  else db.run("DELETE FROM units WHERE id=?", id);
}
const keepFocus = (db: Db, topicId: number) => {
  db.run("UPDATE topics SET focus_skill=NULL WHERE id=? AND focus_skill NOT IN (SELECT id FROM skills WHERE topic_id=? AND retired=0)", topicId, topicId);
  db.run("UPDATE chats SET focus_skill=NULL WHERE topic_id=? AND focus_skill NOT IN (SELECT id FROM skills WHERE topic_id=? AND retired=0)", topicId, topicId);
};

/** The whole map of a small topic at once. */
export function saveMap(db: Db, topicId: number, units: (NewUnit & { later?: boolean; skills: NewSkill[] })[]) {
  db.tx(() => {
    const oldUnits = db.all("SELECT * FROM units WHERE topic_id=?", topicId), oldSkills = db.all("SELECT * FROM skills WHERE topic_id=?", topicId);
    const keptUnits = new Set<number>(), kept = new Set<number>(), placed: [number, NewSkill][] = [];
    units.forEach((u, i) => {
      const state = u.later && !u.skills.length ? "later" : "open";
      let id = oldUnits.find((x) => x.id === u.id)?.id as number | undefined;
      if (id) db.update("units", id, { title: u.title, position: i, state });
      else id = db.insert("units", { topic_id: topicId, title: u.title, position: i, state });
      keptUnits.add(id);
      placed.push(...placeSkills(db, topicId, id, u.skills, oldSkills, kept));
    });
    for (const s of oldSkills) if (!kept.has(s.id)) dropSkill(db, s);
    for (const u of oldUnits) if (!keptUnits.has(u.id)) dropUnit(db, u.id);
    linkNeeds(db, topicId, placed);
    keepFocus(db, topicId);
  });
}

/** What a unit takes from beginning to end, as it is written now. */
export const unitHours = (db: Db, topic: Row, unitId: number) => hoursOf(db.all("SELECT count(x.id) n FROM skills s LEFT JOIN steps x ON x.skill_id=s.id WHERE s.unit_id=? AND s.retired=0 GROUP BY s.id", unitId).map((r) => r.n as number), topic.target);
/** Something in it was answered already. */
export const worked = (db: Db, unitId: number) => !!db.get("SELECT 1 FROM checks c JOIN skills s ON s.id=c.skill_id WHERE s.unit_id=? AND s.retired=0 LIMIT 1", unitId);

/** The unit that stands already for one in a new outline: the same id, or else the same title. */
export const unitBefore = (old: Row[], u: NewUnit) => old.find((o) => o.id === u.id) ?? old.find((o) => same(o.title, u.title));

/** Stages and units, without their skills. An agent can't drop what the learner has worked on; the learner can. */
export function saveOutline(db: Db, topicId: number, stages: NewStage[], by: "agent" | "learner") {
  const oldStages = stagesOf(db, topicId), oldUnits = unitsOf(db, topicId);
  const wanted = stages.flatMap((s) => s.units), titles = new Set<string>();
  for (const u of wanted) {
    const t = u.title.trim().toLowerCase();
    if (titles.has(t)) throw new Refused(`Two units are called "${u.title}". Say what makes them different, or join them.`);
    titles.add(t);
  }
  const keep = new Map<NewUnit, Row>(), taken = new Set<number>();
  for (const u of wanted) { const was = oldUnits.find((o) => o.id === u.id && !taken.has(o.id)); if (was) { keep.set(u, was); taken.add(was.id); } }
  for (const u of wanted) if (!keep.has(u)) { const was = oldUnits.find((o) => !taken.has(o.id) && same(o.title, u.title)); if (was) { keep.set(u, was); taken.add(was.id); } }
  const gone = oldUnits.filter((o) => !taken.has(o.id)), lost = by === "agent" ? gone.filter((u) => worked(db, u.id)) : [];
  if (lost.length) throw new Refused(`The learner has already worked on ${lost.map((u) => `unit ${u.id} "${u.title}"`).join(", ")}. Keep ${lost.length > 1 ? "them, with their ids" : "it, with its id"}.`);
  db.tx(() => {
    const kept = new Set<number>();
    let at = 0;
    stages.forEach((s, i) => {
      let id = (oldStages.find((o) => o.id === s.id && !kept.has(o.id)) ?? oldStages.find((o) => !kept.has(o.id) && same(o.title, s.title)))?.id as number | undefined;
      if (id) db.update("stages", id, { title: s.title.trim(), outcome: s.outcome?.trim() ?? "", position: i });
      else id = db.insert("stages", { topic_id: topicId, title: s.title.trim(), outcome: s.outcome?.trim() ?? "", position: i });
      kept.add(id);
      for (const u of s.units) {
        const was = keep.get(u), row = { title: u.title.trim(), aim: u.aim?.trim() || was?.aim || "", position: at++, stage_id: id, ...(u.covers ? { covers: JSON.stringify(u.covers) } : {}) };
        if (was) db.update("units", was.id, row);
        else db.insert("units", { topic_id: topicId, state: "later", ...row });
      }
    });
    for (const u of gone) { for (const s of db.all("SELECT * FROM skills WHERE unit_id=? AND retired=0", u.id)) dropSkill(db, s); dropUnit(db, u.id); }
    for (const s of oldStages) if (!kept.has(s.id)) db.run("DELETE FROM stages WHERE id=?", s.id);
    keepFocus(db, topicId);
  });
}

/** The skills and steps of one unit. */
export function saveUnit(db: Db, topicId: number, unitId: number, u: { title?: string; aim?: string; skills: NewSkill[]; demand?: number; reading?: PlannedReading[] }, by: "agent" | "learner") {
  const unit = unitsOf(db, topicId).find((x) => x.id === unitId);
  if (!unit) throw new Refused(`There is no unit ${unitId}. The units are: ${unitsOf(db, topicId).map((x) => `${x.id} "${x.title}"`).join(", ").slice(0, 2500) || "none yet"}.`);
  const all = skillsOf(db, topicId), here = all.filter((s) => s.unit_id === unitId);
  const own = (s: NewSkill) => here.find((x) => x.id === s.id) ?? here.find((x) => same(x.title, s.title));
  if (by === "agent") {
    for (const s of u.skills) {
      const other = all.find((x) => x.unit_id !== unitId && same(x.title, s.title));
      if (other) throw new Refused(`"${s.title}" is already a skill in unit ${other.unit_id}. Say what is new about it here, or leave it out.`);
      if (s.id && !own(s)) throw new Refused(`Skill ${s.id} isn't in unit ${unitId}. Leave the id out for a new skill.`);
    }
    const lost = here.filter((x) => checksOf(db, x.id).length && !u.skills.some((s) => own(s)?.id === x.id));
    if (lost.length) throw new Refused(`The learner has already worked on ${lost.map((s) => `skill ${s.id} "${s.title}"`).join(", ")}. Keep ${lost.length > 1 ? "them" : "it"}.`);
  }
  db.tx(() => {
    const kept = new Set<number>(), placed = placeSkills(db, topicId, unitId, u.skills, here, kept);
    for (const s of here) if (!kept.has(s.id)) dropSkill(db, s);
    db.update("units", unitId, { state: u.skills.length ? "open" : "later", ...(u.title?.trim() ? { title: u.title.trim() } : {}), ...(u.aim?.trim() ? { aim: u.aim.trim() } : {}), ...(u.demand ? { demand: u.demand } : {}), ...(u.reading ? { reading: JSON.stringify(u.reading) } : {}) });
    linkNeeds(db, topicId, placed);
    keepFocus(db, topicId);
  });
}

/** What an agent hands in has to be concrete enough to be taught and checked. */
export function concrete(skills: NewSkill[]) {
  if (skills.length > MOST_SKILLS) throw new Refused(`${skills.length} skills are too many for one unit. Keep the ones that belong together, up to ${MOST_SKILLS}, and give the rest a unit of its own.`);
  for (const s of skills) {
    if (vague(s.title)) throw new Refused(`"${s.title}" can't be seen by anyone. Name what the learner does: derive, predict, translate, play, build, decide between, explain why.`);
    if ((s.description ?? "").trim().length < 25) throw new Refused(`"${s.title}" needs a description that says what counts as being able to do it.`);
    const n = s.steps?.length ?? 0;
    if (n < 2) throw new Refused(`"${s.title}" has ${n ? "one step" : "no steps"}. Break it down into what the learner works out on the way, one after the other. If there is nothing to break down, it is a step of another skill.`);
    if (n > 9) throw new Refused(`"${s.title}" has ${n} steps. That is more than one skill: split it.`);
  }
}

// ── Reading ───────────────────────────────────────────────────────────────

/** The unit being worked on: the one of the focus skill as long as it has something left, then the next one that has. */
export function unitNow(db: Db, topic: Row): Row | undefined {
  const units = unitsOf(db, topic.id), skills = skillsOf(db, topic.id), focus = skills.find((s) => s.id === topic.focus_skill);
  const open = new Set(skills.filter((s) => s.level < topic.target).map((s) => s.unit_id)), own = units.find((u) => u.id === focus?.unit_id);
  if (own && open.has(own.id)) return own;
  return units.find((u) => open.has(u.id) && u.position > (own?.position ?? -1)) ?? units.find((u) => open.has(u.id)) ?? own ?? units[0];
}
/** What to work on next, in the order of the plan: the rest of this unit, then what follows, then what was passed over. */
export function nextSkill(db: Db, topic: Row): Row | undefined {
  const open = skillsOf(db, topic.id).filter((s) => s.level < topic.target), at = unitNow(db, topic)?.position ?? 0;
  const place = new Map(unitsOf(db, topic.id).map((u) => [u.id, u.position as number]));
  return open.find((s) => place.get(s.unit_id) === at) ?? open.find((s) => place.get(s.unit_id)! > at) ?? open[0];
}

/** One unit in full, as an agent reads it. */
export function unitText(db: Db, topic: Row, unit: Row, at = new Date()): string {
  const skills = skillsOf(db, topic.id).filter((s) => s.unit_id === unit.id).map((s) => skillView(db, s, topic.target, at));
  const reading = (JSON.parse(unit.reading ?? "[]") as PlannedReading[]).map((r) => `\n    - ${r.source ? `source ${r.source}${r.section ? `, section ${r.section}` : ""}: ` : "not in the library: "}${r.what} (${r.why})`).join("");
  const covers = (JSON.parse(unit.covers ?? "[]") as Covered[]).map((c) => `source ${c.source} ${c.section} "${c.title}"`).join(", ");
  const head = `Unit ${unit.id} "${unit.title}"${unit.aim ? `: ${unit.aim}` : ""}${covers ? `\n  It teaches from the book: ${covers}` : ""}${reading ? `\n  Reading that belongs to it:${reading}` : ""}`;
  if (!skills.length) return `${head}\n  (no skills yet)`;
  const needs = Map.groupBy(db.all("SELECT n.skill_id, n.needs_id FROM skill_needs n JOIN skills s ON s.id=n.skill_id JOIN skills b ON b.id=n.needs_id WHERE s.unit_id=? AND b.retired=0", unit.id), (n) => n.skill_id as number);
  return [head, ...skills.map((s) => {
    const tags = [s.id === topic.focus_skill && "focus", s.due && "DUE for review", s.atTarget && (s.held ? "at target, held" : "at target")].filter(Boolean).map((t) => ` [${t}]`).join("");
    const steps = s.steps.map((x) => `\n    step ${x.id}${x.shown ? " [shown]" : ""} ${x.title}`).join("");
    return `  skill ${s.id} "${s.title}": level ${s.level} (${LEVELS[s.level]})${tags}${needs.has(s.id) ? `; builds on ${needs.get(s.id)!.map((n) => n.needs_id).join(", ")}` : ""}${s.needs.length ? `; next level needs ${s.needs.join(", ")}` : ""}${s.description ? `\n    ${s.description}` : ""}${steps}`;
  }), unit.journal && `  Journal: ${unit.journal}`].filter(Boolean).join("\n");
}

/** The whole plan on one page: a line for each unit. */
export function planText(db: Db, topic: Row): string {
  const stages = stagesOf(db, topic.id), units = unitsOf(db, topic.id), skills = skillsOf(db, topic.id), here = unitNow(db, topic)?.id;
  const line = (u: Row) => {
    const mine = skills.filter((s) => s.unit_id === u.id), done = mine.filter((s) => s.level >= topic.target).length;
    return `  unit ${u.id} "${u.title}": ${mine.length ? `${done} of ${mine.length} skills at target` : "no skills yet"}${u.id === here ? " [here]" : ""}`;
  };
  const loose = units.filter((u) => !stages.some((s) => s.id === u.stage_id));
  return [...stages.map((s, i) => `Stage ${i + 1} (id ${s.id}) "${s.title}"${s.state === "passed" ? " [passed]" : ""}: ${s.outcome}\n${units.filter((u) => u.stage_id === s.id).map(line).join("\n")}`), ...loose.map(line)].join("\n") || "There is no plan yet.";
}

/** How much is planned, how much is left and until when. */
export function sizeOf(db: Db, topic: Row, at = new Date()) {
  const skills = skillsOf(db, topic.id), steps = db.all("SELECT skill_id, shown_at FROM steps WHERE topic_id=?", topic.id);
  const count = new Map<number, { all: number; left: number }>();
  for (const s of steps) { const c = count.get(s.skill_id) ?? { all: 0, left: 0 }; c.all++; if (!s.shown_at) c.left++; count.set(s.skill_id, c); }
  let all = 0, left = 0, stepCount = 0;
  for (const s of skills) {
    const c = count.get(s.id) ?? { all: 0, left: 0 };
    stepCount += c.all;
    all += questionsFor(c.all, topic.target);
    left += questionsLeft({ steps: c.all, stepsLeft: c.left, level: s.level, held: !!s.held }, topic.target);
  }
  const first = db.get("SELECT min(created_at) at FROM checks WHERE topic_id=?", topic.id)?.at as string | null;
  const answers28 = db.get("SELECT count(DISTINCT answer_id) n FROM checks WHERE topic_id=? AND created_at>?", topic.id, new Date(at.getTime() - 28 * 86400_000).toISOString())!.n as number;
  const days = first ? (at.getTime() - Date.parse(first)) / 86400_000 : 0;
  // Units that aren't written yet count like the average of the others, and the planner's researched estimate goes before the one from the numbers.
  const units = unitsOf(db, topic.id), written = units.filter((u) => u.state !== "later").length;
  const questions = written ? Math.round((all / written) * units.length) : 0, toGo = left + questions - all;
  const hours = factsOf(topic).hours || hoursInAll(questions), hoursLeft = questions ? (hours * toGo) / questions : hours;
  return { skills: skills.length, steps: stepCount, questions, left: toGo, hours, hoursLeft, end: weeksLeft({ questions: toGo, hours: hoursLeft, answers28, days, hoursWeek: topic.hours_week ?? null }) };
}

/** A checkpoint asks about every skill of a small stage and about a fair sample of a large one. */
export const MOST_IN_CHECKPOINT = 16;
export function scopeFor(db: Db, topicId: number, stageId: number | null): number[] {
  const inStage = new Set(unitsOf(db, topicId).filter((u) => !stageId || u.stage_id === stageId).map((u) => u.id));
  const skills = skillsOf(db, topicId).filter((s) => inStage.has(s.unit_id)).map((s) => ({
    id: s.id as number, unitId: s.unit_id as number, lastShown: (db.get("SELECT max(created_at) at FROM checks WHERE skill_id=? AND verdict='correct'", s.id)?.at ?? null) as string | null,
  }));
  return sample(skills, stageId ? MOST_IN_CHECKPOINT : MOST_IN_CHECKPOINT + 8).map((s) => s.id);
}

/** Which steps an answer showed. Only steps of the skill that was graded. */
export function showSteps(db: Db, skillId: number, ids: number[], answerId: number) {
  for (const id of ids) db.run("UPDATE steps SET shown_at=?, answer_id=? WHERE id=? AND skill_id=? AND shown_at IS NULL", now(), answerId, id, skillId);
}
