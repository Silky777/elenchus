import { now, type Db, type Row } from "../db.ts";
import { Refused } from "../tools.ts";
import { learnerLines } from "../about.ts";
import { booksText } from "../sources/books.ts";
import { outlineOf } from "../sources/library.ts";
import { chaptersOf, missingChapters, titleOf, type Covers } from "../../shared/book.ts";
import { hoursOf, UNIT_HOURS } from "../../shared/plan.ts";
import { LEVELS } from "../../shared/rules.ts";
import { inert } from "./brief.ts";
import { factsOf, sizeOf, unitNow, worked, type Covered, type NewStage, type NewUnit, type PlanFacts } from "./plan.ts";
import { openQuestions, skillsOf, stagesOf, unitsOf } from "./state.ts";

/**
 * Talking the whole plan over. Whoever answers here can read all of it and change none of it. What should be different
 * is proposed as a few named changes. The learner decides on each proposal, and then the code makes exactly that.
 */

export const DOES = ["add_unit", "change_unit", "move_unit", "remove_unit", "rework_unit", "change_stage", "move_stage"] as const;
export interface Op { do: (typeof DOES)[number]; unit?: number; stage?: number; after?: number; title?: string; aim?: string; outcome?: string; how?: string; covers?: Covers[] }
/** What a proposal says to the learner, one line for each change. */
export interface Line { what: string; more: string }
export interface Drafted { stages: NewStage[]; rework: { unit: number; how: string }[]; lines: Line[]; notes: string[]; leftOut: NonNullable<PlanFacts["leftOut"]> }

/** So many proposals can wait at once. */
const MOST_OPEN = 5;

const unitNeeds = (db: Db, topicId: number) =>
  db.all("SELECT DISTINCT s.unit_id a, b.unit_id b FROM skill_needs n JOIN skills s ON s.id=n.skill_id JOIN skills b ON b.id=n.needs_id WHERE s.topic_id=? AND s.retired=0 AND b.retired=0 AND s.unit_id<>b.unit_id", topicId) as { a: number; b: number }[];

/** The plan as it would be with these changes. Nothing is written. */
export function drafted(db: Db, topic: Row, ops: Op[], why: string): Drafted {
  const units = unitsOf(db, topic.id), skills = skillsOf(db, topic.id), facts = factsOf(topic);
  const stages = stagesOf(db, topic.id).map((s) => ({ id: s.id as number, title: s.title as string, outcome: s.outcome as string, units: units.filter((u) => u.stage_id === s.id).map((u): NewUnit => ({ id: u.id, title: u.title, aim: u.aim })) }));
  if (units.some((u) => !stages.some((s) => s.id === u.stage_id))) throw new Refused("Some units stand outside of the stages. The learner has to sort them in first, with “Edit stages and units” on the plan.");
  const lines: Line[] = [], notes: string[] = [], rework: Drafted["rework"] = [], fresh = new Set<NewUnit>();
  const text = (s: string | undefined, least: number, what: string) => { const t = (s ?? "").trim(); if (t.length < least) throw new Refused(`${what} is missing or too short.`); return t; };
  const stageBy = (id?: number) => { const s = stages.find((x) => x.id === id); if (!s) throw new Refused(`There is no stage ${id ?? "without an id"} in the plan.`); return s; };
  const unitBy = (id?: number) => { const s = stages.find((x) => id && x.units.some((u) => u.id === id)); if (!s) throw new Refused(`There is no unit ${id ?? "without an id"} in the plan.`); const at = s.units.findIndex((u) => u.id === id); return { s, at, u: s.units[at] }; };
  /** Puts a unit behind another one, or at the beginning of a stage. Several new ones in the same place keep their order. */
  const place = (u: NewUnit, op: Op) => {
    if (!op.after && !op.stage) throw new Refused("Say where the unit goes: after which unit, or at the beginning of which stage.");
    const to = op.after ? unitBy(op.after) : { s: stageBy(op.stage), at: -1 };
    if (op.after && op.stage && op.stage !== to.s.id) throw new Refused(`Unit ${op.after} isn't in stage ${op.stage}.`);
    let i = to.at + 1;
    while (fresh.has(u) && to.s.units[i] && fresh.has(to.s.units[i])) i++;
    to.s.units.splice(i, 0, u);
    return op.after ? `after “${unitBy(op.after).u.title}”` : `at the beginning of “${to.s.title}”`;
  };

  for (const op of ops) switch (op.do) {
    case "add_unit": {
      const u: NewUnit = { title: text(op.title, 2, "The title of the new unit"), aim: text(op.aim, 10, "The aim of the new unit"), covers: op.covers?.length ? coversFrom(db, topic, op.covers) : undefined };
      fresh.add(u);
      lines.push({ what: `New unit “${u.title}”, ${place(u, op)}`, more: u.aim! });
      break;
    }
    case "change_unit": {
      const { u } = unitBy(op.unit), title = op.title?.trim(), aim = op.aim?.trim(), was = u.title;
      if (!title && !aim) throw new Refused("Say what changes about the unit: its title or its aim. For its skills use rework_unit.");
      if (title) u.title = title;
      if (aim) u.aim = aim;
      lines.push({ what: title && title !== was ? `“${was}” becomes “${title}”` : `“${was}” gets another aim`, more: aim ?? "" });
      break;
    }
    case "move_unit": {
      if (op.after && op.after === op.unit) throw new Refused("A unit can't come after itself.");
      const { s, at, u } = unitBy(op.unit);
      s.units.splice(at, 1);
      lines.push({ what: `“${u.title}” moves, now ${place(u, op)}`, more: "" });
      break;
    }
    case "remove_unit": {
      const { s, at, u } = unitBy(op.unit), n = skills.filter((x) => x.unit_id === u.id).length;
      if (worked(db, u.id!)) throw new Refused(`The learner has already worked on “${u.title}”, so it can't be proposed for removal. They can remove it by hand on the plan.`);
      s.units.splice(at, 1);
      lines.push({ what: `“${u.title}” goes`, more: n ? `With its ${n === 1 ? "one skill, which" : `${n} skills, which`} you haven't worked on.` : "" });
      break;
    }
    case "rework_unit": {
      const { u } = unitBy(op.unit), how = text(op.how, 10, "What is to be different in the unit");
      if (units.find((x) => x.id === u.id)?.state === "later") throw new Refused(`“${u.title}” isn't written out yet, so there is nothing to work over. Change its aim with change_unit; the planner writes it by that.`);
      rework.push({ unit: u.id!, how });
      lines.push({ what: `“${u.title}” is worked over`, more: how });
      break;
    }
    case "change_stage": {
      const s = stageBy(op.stage), title = op.title?.trim(), outcome = op.outcome?.trim(), was = s.title;
      if (!title && !outcome) throw new Refused("Say what changes about the stage: its title or its outcome.");
      if (title) s.title = title;
      if (outcome) s.outcome = outcome;
      lines.push({ what: title && title !== was ? `Stage “${was}” becomes “${title}”` : `Stage “${was}” gets another outcome`, more: outcome ?? "" });
      break;
    }
    case "move_stage": {
      const s = stageBy(op.stage);
      if (op.after === s.id) throw new Refused("A stage can't come after itself.");
      const before = op.after ? stageBy(op.after) : null;
      stages.splice(stages.indexOf(s), 1);
      stages.splice(before ? stages.indexOf(before) + 1 : 0, 0, s);
      lines.push({ what: `Stage “${s.title}” moves, now ${before ? `after “${before.title}”` : "at the beginning"}`, more: "" });
    }
  }
  const all = stages.flatMap((s) => s.units), empty = stages.find((s) => !s.units.length), names = new Set<string>();
  if (empty) throw new Refused(`That would leave stage “${empty.title}” without a unit. A change of that size is one for the planner: leave it a note with note_for_planner.`);
  for (const u of all) { const t = u.title.trim().toLowerCase(); if (names.has(t)) throw new Refused(`Two units would be called “${u.title}”. Say what makes them different.`); names.add(t); }
  if (rework.some((r) => !all.some((u) => u.id === r.unit))) throw new Refused("A unit can't be removed and worked over at once.");

  // What the learner should know before they agree. The code sees it, so nobody has to remember to say it.
  const was = new Map(units.map((u, i) => [u.id as number, i])), will = new Map(all.map((u, i) => [u.id, i])), title = (id: number) => units.find((u) => u.id === id)?.title as string;
  for (const { a, b } of unitNeeds(db, topic.id)) {
    if (!will.has(a) || was.get(b)! > was.get(a)!) continue;
    if (!will.has(b)) notes.push(`“${title(a)}” builds on “${title(b)}”, which would then be missing.`);
    else if (will.get(b)! > will.get(a)!) notes.push(`“${title(a)}” builds on “${title(b)}”, which would then come later.`);
  }
  // A plan that follows a book has every chapter, or says why not. With a unit that goes, its chapters are left out for the same reason.
  const placed = all.flatMap((u) => u.covers ?? (JSON.parse(units.find((x) => x.id === u.id)?.covers ?? "[]") as Covered[]));
  const leftOut = (facts.leftOut ?? []).filter((c) => !placed.some((p) => p.source === c.source && p.section === c.section));
  for (const id of facts.books ?? []) {
    const s = db.get("SELECT * FROM sources WHERE id=? AND topic_id=?", id, topic.id);
    if (!s) continue;
    const outline = outlineOf(s), missing = missingChapters(outline, chaptersOf(outline), [...placed, ...leftOut].filter((c) => c.source === id).map((c) => c.section));
    if (missing.length) notes.push(`The plan then leaves out ${missing.map((c) => `“${c.title}”`).join(", ")} of “${s.title}”.`);
    leftOut.push(...missing.map((c) => ({ source: id, section: c.anchor, title: c.title, why })));
  }
  return { stages, rework, lines, notes: notes.slice(0, 6), leftOut };
}
function coversFrom(db: Db, topic: Row, list: Covers[]): Covered[] {
  return list.flatMap((c) => {
    const s = db.get("SELECT * FROM sources WHERE id=? AND topic_id=? AND state='ready'", c.source, topic.id);
    if (!s) throw new Refused(`There is no source ${c.source} in the library.`);
    const outline = outlineOf(s);
    return c.sections.map((x) => { const o = outline.find((y) => y.anchor === x); if (!o) throw new Refused(`Source ${c.source} has no section ${x}. read_source shows its sections.`); return { source: c.source, section: x, title: titleOf(o) || o.heading }; });
  });
}

// ── Proposals ─────────────────────────────────────────────────────────────

export const changesOf = (db: Db, topicId: number) => db.all("SELECT id, chat_id chat, state FROM plan_changes WHERE topic_id=? ORDER BY id DESC LIMIT 200", topicId) as { id: number; chat: number; state: "open" | "made" | "declined" }[];

/** Keeps a proposal and gives back what the learner sees of it. */
export function propose(db: Db, topic: Row, chat: number, p: { title: string; why: string; hours: number; changes: Op[] }) {
  if (changesOf(db, topic.id).filter((c) => c.state === "open").length >= MOST_OPEN) throw new Refused(`${MOST_OPEN} proposals are waiting for the learner already. Let them decide on those first.`);
  const title = p.title.trim(), why = p.why.trim(), d = drafted(db, topic, p.changes, why);
  const fresh = p.changes.filter((c) => c.do === "add_unit").length, least = fresh * UNIT_HOURS.least;
  if (p.hours < least && !p.changes.some((c) => c.do === "remove_unit" || c.do === "rework_unit")) throw new Refused(`${fresh === 1 ? "A new unit takes" : `${fresh} new units take`} at least ${least} hours. Say what it really costs. The planner is held to it. If it is less than that, work it into a unit that is there.`);
  const id = db.insert("plan_changes", { topic_id: topic.id, chat_id: chat, title, why, hours: p.hours, ops: JSON.stringify(p.changes), created_at: now() });
  return { type: "change", id, title, why, hours: p.hours, lines: d.lines, notes: d.notes };
}

// ── What the agent reads ──────────────────────────────────────────────────

/** Longer than this, the overview leaves out the skills. Units can be looked up. */
const ROOM = 60_000;
const day = (iso: string) => iso.slice(0, 10), clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Every stage and unit with its aim, its skills and what it builds on. */
function whole(db: Db, topic: Row): string {
  const units = unitsOf(db, topic.id), skills = Map.groupBy(skillsOf(db, topic.id), (s) => s.unit_id as number), here = topic.plan_ok ? unitNow(db, topic)?.id : 0, needs = Map.groupBy(unitNeeds(db, topic.id), (n) => n.a);
  const steps = new Map(db.all("SELECT skill_id, count(*) n FROM steps WHERE topic_id=? GROUP BY skill_id", topic.id).map((r) => [r.skill_id, r.n]));
  const lay = (full: boolean) => stagesOf(db, topic.id).map((s, i) => `Stage ${i + 1} (id ${s.id}) "${s.title}"${s.state === "passed" ? " [passed]" : ""}: ${s.outcome}\n${units.filter((u) => u.stage_id === s.id).map((u) => {
    const mine = skills.get(u.id) ?? [], done = mine.filter((x) => x.level >= topic.target).length;
    return `  unit ${u.id} "${u.title}"${u.id === here ? " [the learner is here]" : ""}${worked(db, u.id) ? ` [worked on, ${done} of ${mine.length} at target]` : ""}: ${u.aim}${needs.has(u.id) ? ` Builds on unit ${needs.get(u.id)!.map((n) => n.b).join(", ")}.` : ""}\n    ${!mine.length ? "Outlined, its skills aren't written yet" : full ? `Skills (steps): ${mine.map((x) => `${x.title} (${steps.get(x.id) ?? 0})`).join("; ")}` : `${mine.length} skills`}`;
  }).join("\n")}`).join("\n");
  const full = lay(true);
  return full.length > ROOM ? lay(false) : full;
}

const STATES: Record<string, string> = { open: "waits for the learner", made: "the learner agreed and it was made", declined: "the learner declined it" };

export function reviewBrief(db: Db, topic: Row, session: Row): string {
  const facts = factsOf(topic), size = sizeOf(db, topic), units = unitsOf(db, topic.id), later = units.filter((u) => u.state === "later").length;
  const part = (title: string, body: string) => (body ? `\n## ${title}\n${body}\n` : ""), list = (rows: string[]) => rows.map((r) => `- ${inert(r)}`).join("\n");
  const sources = db.all("SELECT id, kind, title, words FROM sources WHERE topic_id=? AND state='ready' ORDER BY id LIMIT 40", topic.id).map((s) => `source ${s.id} [${s.kind}] "${s.title}", ${s.words} words${facts.books?.includes(s.id) ? ". The plan follows it chapter by chapter" : ""}`);
  const talk = db.all("SELECT role, text FROM messages WHERE session_id IN (SELECT id FROM sessions WHERE topic_id=? AND chat_id=?) AND role IN ('learner','tutor') ORDER BY id DESC LIMIT 20", topic.id, session.chat_id).reverse().map((m) => `${m.role === "learner" ? "Learner" : "You"}: ${clip(m.text, 1500)}`);
  return `<app>
# The learning plan for: ${inert(topic.title)}
${topic.goal ? `Goal in the learner's words: ${inert(topic.goal)}\n` : ""}${topic.background ? `What they bring: ${inert(topic.background)}\n` : ""}Depth: every skill to level ${topic.target} (${LEVELS[topic.target]}).
${topic.hours_week ? `Time: about ${topic.hours_week} hours a week.\n` : ""}${topic.until ? `They want to be there by ${topic.until}.\n` : ""}Today: ${day(now())}. ${topic.plan_ok ? "The learner is learning by this plan." : "The learner hasn't agreed to the plan yet and is looking it over."}
Its size: ${stagesOf(db, topic.id).length} stages, ${units.length} units${later ? `, ${later} of them outlined and not written yet` : ""}, ${size.skills} skills, ${size.steps} steps. About ${Math.round(size.hours)} hours in all, ${Math.round(size.hoursLeft)} still to go.${size.end ? ` At their pace that is about ${Math.max(1, Math.round(size.end.weeks))} weeks.` : ""}
A measure for the hours of a proposal: one skill of five steps takes about ${hoursOf([5], topic.target).toFixed(1)} hours with reading and practice. When a unit is written for it, it is held to what you said.
${facts.summary ? `The planner's summary: ${inert(facts.summary)}\n` : ""}${facts.basis ? `What the planner's estimate rests on: ${inert(facts.basis)}\n` : ""}${
    part("The whole plan", inert(whole(db, topic)))}${
    part("Chapters it leaves out", list((facts.leftOut ?? []).map((c) => `${c.title} (source ${c.source} ${c.section}): ${c.why}`)))}${
    part("What the learner told the planner before", list((facts.answers ?? []).filter((a) => a.answer !== "(no answer)").slice(0, 40).map((a) => `${clip(a.question, 300)} ${clip(a.answer, 800)}`)))}${
    part("Notes a tutor left for the planner", list(facts.notes ?? []))}${
    part("Journals of the units they finished last", list(units.filter((u) => u.journal).slice(-8).map((u) => `unit ${u.id}: ${clip(u.journal, 400)}`)))}${
    part("About this learner", list(learnerLines(db)))}${part("Library", list(sources))}${part("Books that were asked for", booksText(db, topic.id))}${
    part("Questions that wait for an answer in another chat. Don't answer them or lead there", list(openQuestions(db, topic.id).map((q) => clip(q.prompt.replace(/\s+/g, " "), 300))))}${
    part("What was proposed so far", list(db.all("SELECT title, state FROM plan_changes WHERE topic_id=? ORDER BY id DESC LIMIT 20", topic.id).reverse().map((c) => `"${c.title}": ${STATES[c.state]}`)))}${
    part("The conversation so far (latest part)", inert(talk.join("\n\n")))}
</app>`;
}

/** What the learner did in this chat, with what they decided meanwhile. */
export function reviewTurn(db: Db, topic: Row, session: Row, act: Row): string {
  const m = act.messageId ? db.get("SELECT text, data FROM messages WHERE id=?", act.messageId) : undefined, data = JSON.parse(m?.data ?? "{}");
  const last = db.get("SELECT max(created_at) at FROM messages WHERE session_id=? AND role='tutor'", session.id)?.at as string | null;
  const decided = last ? db.all("SELECT title, state FROM plan_changes WHERE topic_id=? AND decided_at>? ORDER BY decided_at", topic.id, last).map((c) => `"${inert(c.title)}": ${STATES[c.state]}`) : [];
  const came = [...(data.images?.length ? [`${data.images.length} picture${data.images.length > 1 ? "s" : ""}`] : []), ...((data.files ?? []) as { id: number; title: string }[]).map((f) => `source ${f.id} "${inert(f.title)}"`)];
  const news = `${decided.length ? `\nDecided since your last reply: ${decided.join("; ")}.` : ""}${came.length ? `\nAttached: ${came.join(", ")}.` : ""}`;
  if (m) return `<app>\nThe learner writes in the talk about the plan. Answer them.${news}\n</app>\n<learner>\n${inert(m.text)}\n</learner>`;
  if (last) return `<app>\nThe learner wants you to go on with the talk about the plan.${news}\n</app>`;
  return "<app>\nThe learner wants to go over the plan and lets you begin. Give them the view from above, in at most 300 words: the idea behind its order, what it rests on, where it is thinnest or most likely to be wrong for this learner, and what it leaves out on purpose. End with the two or three decisions in it that are most worth questioning. Propose nothing yet.\n</app>";
}
