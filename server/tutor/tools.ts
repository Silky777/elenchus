import { z } from "zod";
import type { App } from "../app.ts";
import { now, type Row } from "../db.ts";
import { Refused, ok, type Tool, type ToolResult } from "../tools.ts";
import {
  afterCheck, ANSWERS_AFTER_TELLING, CREDIT_DEPTH, credited, dueIn, isDue, justRead, KINDS, LADDER, LEVELS, MISSES_BEFORE_TELLING, placementCap, quoted, type Purpose, type Verdict,
} from "../../shared/rules.ts";
import { addMark, marksOf, wantsOf } from "../sources/books.ts";
import { load, searchPassages, sectionText, store } from "../sources/library.ts";
import type { Section } from "../../shared/book.ts";
import { locate } from "../../shared/anchor.ts";
import { searchArxiv, searchWikipedia } from "../sources/search.ts";
import { assessmentStep, coverage, diagnosticLimits, diagnosticStep, dueLines, inert } from "./brief.ts";
import { concrete, factsOf, MOST_SKILLS, nextSkill, planText, saveMap, saveUnit, setFacts, showSteps, unitNow, unitText } from "./plan.ts";
import { below, checksOf, dropOpen, missesOf, needsOf, openSession, setFocus, skillsOf, skillView, stageReadiness, stagesOf, stateOf, stepsLeft, stepsOf, toCheck, topicIn, unitsOf } from "./state.ts";
import { DOES, propose, type Op } from "./review.ts";
import { noteTitle } from "../../shared/markup.ts";

/** What one tutor turn has done so far. */
export interface Turn {
  topicId: number;
  sessionId: number;
  questionId: number | null;
  /** The turn is complete: a question is asked, a reading is set or the session is closed. */
  done: boolean;
  cards: Record<string, unknown>[];
  /** Which chat of the topic, 0 for the lessons. */
  chat: number;
  /** What has been written so far, and how to take it back. */
  said: () => string;
  unsay: () => void;
  /** An explanation was recorded in this turn, so the text may say what is so. */
  told: boolean;
  /** Its question was sent back once because the text gave the answer away. */
  warned: boolean;
  /** The skills whose numbers this conversation has been given. A number the tutor made up would file an answer under the wrong skill for good. */
  seen: Set<number>;
}
/** Every text an agent gets names skills in this form. */
export const namedSkills = (text: string) => [...text.matchAll(/\bskill (\d+) "/g)].map((m) => Number(m[1]));

const skillId = z.number().int().describe("Id of a skill on the map");
/** Shared with the planner, so that both write skills the same way. */
export const SKILL = z.object({
  id: z.number().int().optional().describe("Only for a skill that exists already"),
  title: z.string().min(2).describe("Short: what the learner can do. Starts with a verb that can be seen: derive, predict, build, translate, explain why"),
  description: z.string().default("").describe("What counts as being able to do it, concretely enough that two people would judge an answer alike"),
  needs: z.array(z.union([z.number().int(), z.string()])).max(6).optional().describe("The earlier skills that this one uses directly: ids, or exact titles for skills of the same unit. Only what a right answer here would really show as well"),
  steps: z.array(z.string().min(3)).default([]).describe("2 to 9 steps in order: what the learner works out on the way to this skill. Name the question, never the answer, because the learner reads it"),
});
export const WRITE_UNIT: Tool = {
  name: "write_unit",
  description: "Write or rewrite the skills of one unit, each with its steps. Send all skills of the unit: those you leave out are removed. Steps with unchanged wording keep what was shown for them.",
  input: z.object({ unit: z.number().int(), title: z.string().optional(), aim: z.string().optional().describe("What this unit is for, in one sentence"), skills: z.array(SKILL).min(1),
    demand: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe("How hard it is to judge answers in this unit. 1: plainly right or wrong (vocabulary, simple procedures). 2: usual. 3: a wrong answer can look right to a good student (proofs, subtle arguments, research)"),
    reading: z.array(z.object({
      source: z.number().int().optional().describe("Id in the library. Leave it out for something the learner doesn't have yet"), section: z.string().optional().describe("Section id from the outline of the source"),
      what: z.string().min(3).max(300).describe("What to read: chapter, section, pages"), why: z.string().min(8).max(300).describe("What it is for here, and whether it comes before or after they have tried by themselves"),
    })).max(5).optional().describe("The reading that belongs to this unit. The tutor assigns it when the time has come") }),
};
export const LOOK_AT_PLAN: Tool = {
  name: "look_at_plan",
  description: "Read the learning plan: without a unit the overview, with a unit its skills, steps, levels and journal.",
  input: z.object({ unit: z.number().int().optional() }),
};

export const TUTOR_TOOLS: Tool[] = [
  {
    name: "grade_answer",
    description: "Grade the learner's latest answer. Required before anything else when an answer is waiting. The app works out the levels from it.",
    input: z.object({
      grades: z.array(z.object({
        skill: skillId,
        verdict: z.enum(["correct", "partial", "incorrect", "not_an_answer"]),
        quote: z.string().default("").describe("The learner's exact words that show it. Needed for correct and partial."),
        note: z.string().default("").describe("One sentence for the record: what this shows about their understanding"),
        steps: z.array(z.number().int()).default([]).describe("Ids of all steps of this skill that the answer shows, also ones you didn't ask for"),
      })).min(1).describe("One entry for every skill the question was about"),
    }),
  },
  {
    name: "regrade",
    description: "Correct grades after the learner has contested them. Only when their answer, as it was written, deserves another grade. The app works out the level again from there.",
    input: z.object({ grades: z.array(z.object({ skill: skillId, verdict: z.enum(["correct", "partial", "incorrect"]), quote: z.string().default("").describe("Exact words from the contested answer"), note: z.string().min(5).describe("What the first grade got wrong") })).min(1) }),
  },
  {
    name: "ask_question",
    description: "Ask the learner exactly one question. This ends your turn: write nothing afterwards.",
    input: z.object({
      skills: z.array(skillId).min(1).describe("The skill it tests. Several only for a question that really needs them together."),
      kind: z.enum(KINDS).describe("What the answer will show. predict, find_flaw, apply, practice and edge_case use the idea; recall, why, connect and teach_back explain it."),
      question: z.string().min(3).describe("The question, complete in itself. Markdown and $TeX$ are fine."),
      format: z.enum(["text", "code", "math"]).default("text").describe("What the learner will mainly write"),
      step: z.number().int().optional().describe("Id of the step it goes for, if it goes for one"),
      hint_given: z.boolean().default(false).describe("True if your text or the question gives them part of the way"),
    }),
  },
  {
    name: "record_telling",
    description: "Record that you are about to explain something instead of asking. Call it before the explanation.",
    input: z.object({
      skill: skillId,
      reason: z.enum(["two_misses", "learner_asked", "cannot_be_derived"]),
      what: z.string().min(3).describe("What you will tell them, in a few words"),
    }),
  },
  {
    name: "misconception",
    description: "Keep a wrong idea that will cause more mistakes, or resolve one the learner has corrected in their own words.",
    input: z.object({
      action: z.enum(["add", "resolve"]),
      id: z.number().int().optional().describe("For resolve"),
      skill: skillId.optional(),
      text: z.string().min(3).describe("For add: the wrong idea as the learner holds it. For resolve: how they corrected it."),
    }),
  },
  {
    name: "set_skill_map",
    description: "For a topic without a learning plan: set or change the skill map. Send the whole map: skills and units you leave out are removed. Keep the ids of what stays.",
    input: z.object({
      units: z.array(z.object({
        id: z.number().int().optional(),
        title: z.string().min(2),
        later: z.boolean().default(false).describe("Not started: no skills yet"),
        skills: z.array(SKILL).default([]),
      })).min(1),
    }),
  },
  WRITE_UNIT,
  LOOK_AT_PLAN,
  {
    name: "unit_note",
    description: "Write the journal of a unit: how this learner came to understand it, which examples and pictures worked, what stayed shaky. Tutors read it months later.",
    input: z.object({ unit: z.number().int(), text: z.string().min(30).max(1500) }),
  },
  {
    name: "note_for_planner",
    description: "The plan itself is wrong somewhere beyond the unit you are in: something is missing, in the wrong order, or no longer needed. The planner reads it when the plan is revised.",
    input: z.object({ text: z.string().min(15).max(600) }),
  },
  {
    name: "skill_history",
    description: "What was asked and answered about one skill so far, with dates, explanations given and misconceptions. Use it before a review of something learned long ago, so that you ask something new and can go back to their own examples.",
    input: z.object({ skill: skillId }),
  },
  { name: "read_notes", description: "Read the learner's own notes. With words you get the notes that contain them, without words a list of titles. A [[title]] in what they write is a link to one.", input: z.object({ words: z.string().default("") }) },
  {
    name: "suggest_cards",
    description: "Offer memory cards for what has to be known by heart and can't be derived: words, names, notation, dates. Only what was already said in this conversation. The learner decides which to keep. Call it before ask_question.",
    input: z.object({ cards: z.array(z.object({ front: z.string().min(2).max(400), back: z.string().min(1).max(800) })).min(1).max(5) }),
  },
  { name: "search_conversations", description: "Search everything that was said in this topic, also months ago.", input: z.object({ words: z.string().min(2) }) },
  {
    name: "finish_diagnostic",
    description: "End the diagnostic: place the skills and choose where to start. Without a right answer in the diagnostic a skill can't be placed above 2, and never above 3. What you don't place is at 0.",
    input: z.object({
      placements: z.array(z.object({ skill: skillId, level: z.number().int().min(0).max(3), why: z.string().default("") })).default([]),
      units: z.array(z.object({ unit: z.number().int(), level: z.number().int().min(0).max(2) })).default([]).describe("For a large plan: whole units, for the skills you don't place one by one"),
      start_with: skillId,
    }),
  },
  { name: "set_focus", description: "Make another skill the one you are working on.", input: z.object({ skill: skillId }) },
  { name: "search_library", description: "Search the full text of the learner's library.", input: z.object({ query: z.string().min(2) }) },
  {
    name: "read_source",
    description: "Read a source from the library. Without a section you get its outline.",
    input: z.object({ source: z.number().int(), section: z.string().optional().describe("Section id from the outline, like s3 or p12") }),
  },
  {
    name: "find_sources",
    description: "Look for new material on Wikipedia or arXiv.",
    input: z.object({ query: z.string().min(2), where: z.enum(["wikipedia", "arxiv"]).default("wikipedia"), language: z.string().default("en").describe("Wikipedia language code") }),
  },
  {
    name: "add_source",
    description: "Put a page, PDF, arXiv paper or YouTube video into the learner's library.",
    input: z.object({ url: z.string(), why: z.string().default("").describe("One sentence to the learner: what it is good for") }),
  },
  {
    name: "annotate",
    description: "Write into the margin of a source the learner has, beside a passage: a question to answer there, a pointer to what it connects with, a warning about a common misreading. Never a summary and never the answer to something you want to ask. Best together with assign_reading.",
    input: z.object({ source: z.number().int(), section: z.string().describe("Section id where the passage stands"), quote: z.string().min(12).max(600).describe("The exact words of the passage, one sentence or part of one"), note: z.string().min(8).max(500) }),
  },
  {
    name: "request_book",
    description: "Ask the learner to get a textbook or another text that isn't free on the web, and that this goal really needs. They have said that they can get books. Name the one that serves best and not several alike. They see the request at once; go on without it until it is there.",
    input: z.object({ title: z.string().min(2).max(200), author: z.string().max(160).default(""), edition: z.string().max(80).default("").describe("Only if it matters"), why: z.string().min(10).max(400).describe("To the learner: what they will do with it, and which part of the plan it carries") }),
  },
  {
    name: "follow_book",
    description: "The learner wants to learn a whole book or text that is in the library, as in \"teach me this textbook\". They get the choice to put it into this plan or to make it a topic of its own, and a planner then works through all its chapters. For one chapter or passage you don't need this: teach it here.",
    input: z.object({ source: z.number().int() }),
  },
  {
    name: "assign_reading",
    description: "Send the learner to read a source with a purpose. It ends your turn; they come back when they have read it.",
    input: z.object({
      source: z.number().int(),
      section: z.string().optional(),
      purpose: z.string().min(8).describe("A question they should be able to answer afterwards"),
      skill: skillId.optional(),
    }),
  },
  {
    name: "remember_about_learner",
    description: "Keep a lasting fact about how this person learns: what helps, what background they have, what they care about. Not for progress; the app has that.",
    input: z.object({ text: z.string().min(5).max(300) }),
  },
  {
    name: "end_session",
    description: "Close the session. Only when the app says the learner is stopping.",
    input: z.object({ handoff: z.string().min(20), next_focus: skillId.optional() }),
  },
  {
    name: "finish_assessment",
    description: "Close the final assessment when every skill has been covered.",
    input: z.object({ summary: z.string().min(20).describe("To the learner: what they command, and what the assessment showed as weakest. Honest and specific.") }),
  },
  {
    name: "suggest_feature",
    description: "File an idea for improving the app itself, from a real problem in this session. At most one per session.",
    input: z.object({ title: z.string().min(5).max(90), problem: z.string().min(10), idea: z.string().min(10) }),
  },
];

/** For the chat in which the whole plan is talked over. Nothing here writes to the plan. */
export const REVIEW_TOOLS: Tool[] = [
  {
    name: "propose_change",
    description: "Put a change of the plan in front of the learner, who agrees to it or not. Nothing changes before that, and then exactly this. One matter for each proposal.",
    input: z.object({
      title: z.string().min(5).max(120).describe("What it is, in a few words"),
      why: z.string().min(15).max(500).describe("To the learner: what gets better by it, and what it costs"),
      hours: z.number().min(-2000).max(2000).describe("About how many hours of work it adds, or saves when negative. 0 if none"),
      changes: z.array(z.object({
        do: z.enum(DOES).describe("rework_unit: the planner writes the skills of one unit anew by what you say in `how`. The others are made as you write them"),
        unit: z.number().int().optional().describe("Id of the unit. Not for add_unit"),
        stage: z.number().int().optional().describe("Id of the stage: for change_stage and move_stage, or to put a unit at its beginning"),
        after: z.number().int().optional().describe("For add_unit, move_unit and move_stage: the id of what it comes after. Leave it out for the beginning"),
        title: z.string().max(140).optional(), aim: z.string().max(400).optional().describe("For a unit: what it is for and how far it goes. The learner reads it, so don't write about them as someone else"), outcome: z.string().max(500).optional().describe("For a stage"),
        how: z.string().max(1000).optional().describe("For rework_unit, and the learner reads it: what is to be different, concretely enough that someone else can do it"),
        covers: z.array(z.object({ source: z.number().int(), sections: z.array(z.string()).min(1).max(60) })).max(4).optional().describe("For add_unit when the plan follows a book: the sections it teaches"),
      })).min(1).max(6),
    }),
  },
  LOOK_AT_PLAN,
  ...TUTOR_TOOLS.filter((t) => ["note_for_planner", "skill_history", "search_conversations", "read_notes", "search_library", "read_source", "request_book", "remember_about_learner"].includes(t.name)),
];

type Args = Record<string, any>;
type Outline = Section;

export class TutorTools {
  app: App;
  constructor(app: App) { this.app = app; }

  async call(turn: Turn, tool: Tool, args: Args): Promise<ToolResult> {
    const { db } = this.app;
    const topic = topicIn(db, turn.topicId, turn.chat);
    const session = openSession(db, turn.topicId, turn.chat);
    if (turn.done) throw new Refused("Your turn is over. Stop here; the learner's reply comes as the next message.");
    if (!topic || !session) throw new Refused("This session is closed. End your turn.");
    const run = (this as any)[tool.name] as (t: Turn, a: Args, topic: Row, session: Row) => ToolResult | Promise<ToolResult>;
    const r = await run.call(this, turn, args, topic, session);
    this.app.topicChanged(turn.topicId);
    return r;
  }

  private skill(topic: Row, id: number): Row {
    const s = this.app.db.get("SELECT * FROM skills WHERE id=? AND topic_id=? AND retired=0", id, topic.id);
    if (!s) throw new Refused(`There is no skill ${id}. ${this.nearby(topic)}`);
    return s;
  }
  /** The skills a tutor most likely means. A large plan would not fit into an error message. */
  private nearby(topic: Row): string {
    const { db } = this.app, all = skillsOf(db, topic.id), here = all.length > 30 ? all.filter((s) => s.unit_id === unitNow(db, topic)?.id) : all;
    return `${here.length < all.length ? "The unit you are in has" : "The map has"}: ${here.map((x) => `${x.id} "${x.title}"`).join(", ") || "nothing yet"}.${here.length < all.length ? " look_at_plan shows the others." : ""}`;
  }
  private unit(topic: Row, id: number): Row {
    const u = unitsOf(this.app.db, topic.id).find((x) => x.id === id);
    if (!u) throw new Refused(`There is no unit ${id}. look_at_plan shows the units.`);
    return u;
  }
  source(topic: Row, id: number): Row {
    const s = this.app.db.get("SELECT * FROM sources WHERE id=? AND topic_id=? AND state='ready'", id, topic.id);
    if (!s) throw new Refused(`There is no source ${id} in the library.`);
    return s;
  }
  /** Planned reading that names a source has to be there. */
  readable(topic: Row, reading?: Args[]) {
    for (const r of reading ?? []) {
      if (!r.source) continue;
      const s = this.source(topic, r.source), outline = JSON.parse(s.outline) as Outline[];
      if (r.section && !outline.some((o) => o.anchor === r.section)) throw new Refused(`Source ${s.id} has no section ${r.section}. read_source shows its sections.`);
    }
  }
  private waiting(session: Row) {
    return this.app.db.get("SELECT * FROM questions WHERE session_id=? AND state='answered' ORDER BY id DESC LIMIT 1", session.id);
  }

  grade_answer(turn: Turn, a: Args, topic: Row, session: Row): ToolResult {
    const { db } = this.app;
    const q = this.waiting(session);
    if (!q) throw new Refused("No answer is waiting to be graded.");
    const grades = a.grades as Args[], asked = JSON.parse(q.skills) as number[];
    const answer = db.get("SELECT * FROM messages WHERE id=?", q.answer_id)!;
    if (grades.some((g) => g.verdict === "not_an_answer")) {
      db.run("UPDATE questions SET state='dropped' WHERE id=?", q.id);
      return ok("Noted: nothing was graded. Respond to what they said, then ask again with ask_question.");
    }
    const extra = grades.filter((g) => !asked.includes(g.skill)), left = asked.filter((id) => !grades.some((g) => g.skill === id));
    if (extra.length) throw new Refused(`Question ${q.id} was about skill ${asked.join(", ")}. Only that can be graded from it. To test skill ${extra[0].skill}, ask about it.`);
    if (left.length) throw new Refused(`Question ${q.id} was also about skill ${left.join(", ")}. Grade every skill it was about.`);
    const images = (JSON.parse(answer.data).images ?? []).length > 0;
    for (const g of grades) {
      if (g.verdict === "incorrect") continue;
      if (!quoted(g.quote, answer.text) && !(images && g.note.length > 10))
        throw new Refused(`The quote "${g.quote.slice(0, 80)}" isn't in the answer. Copy the learner's exact words. If no words show it, it isn't ${g.verdict}.`);
    }
    const lines = db.tx(() => {
      const at = new Date();
      const out = asked.map((id) => {
        const g = grades.find((x) => x.skill === id)!;
        // The step that was asked for counts with a right answer; others count because the tutor names them.
        const steps = g.verdict === "incorrect" ? [] : [...(g.steps as number[]), ...(g.verdict === "correct" && q.step_id ? [q.step_id as number] : [])];
        showSteps(db, id, steps, answer.id);
        return this.record(topic, session, q, answer.id, id, g.verdict, g.quote, g.note, at);
      });
      db.run("UPDATE questions SET state='graded' WHERE id=?", q.id);
      return out;
    });
    if (session.mode === "diagnostic") return ok(`Recorded. ${diagnosticStep(db, topic, session)} Don't tell them whether it was right.`);
    if (session.mode === "assessment") return ok(`Recorded. ${assessmentStep(db, topic, session)}`);
    const due = dueLines(db, topic);
    if (due) lines.push(`Due for review:\n${due}`);
    else if (session.mode === "review") lines.push("Nothing else is due. Say in one sentence how the review went, and go on with a question on the focus skill.");
    lines.push(...this.ahead(topic, asked, turn.chat));
    return ok(lines.join("\n"));
  }
  /** Where the plan goes from here, once something is done. */
  private ahead(topic: Row, asked: number[], chat: number): string[] {
    const { db } = this.app, out: string[] = [], skills = skillsOf(db, topic.id);
    const t = topicIn(db, topic.id, chat)!;
    if (!asked.some((id) => id === t.focus_skill) || skills.some((s) => s.id === t.focus_skill && s.level < t.target)) return out;
    const unit = unitsOf(db, t.id).find((u) => u.id === skills.find((s) => s.id === t.focus_skill)?.unit_id), rest = skills.filter((s) => s.unit_id === unit?.id && s.level < t.target), next = nextSkill(db, t);
    if (unit && !rest.length && !unit.journal) out.push(`Every skill of unit ${unit.id} "${unit.title}" is at the target now. Write its journal with unit_note before you go on.`);
    const stage = unit && stagesOf(db, t.id).find((s) => s.id === unit.stage_id);
    if (stage && stage.state !== "passed" && stageReadiness(db, t, stage.id).ready) out.push(`Stage "${stage.title}" is ready for its checkpoint. Tell the learner in one sentence that they can take it whenever they like; the button is on the plan.`);
    if (next) {
      const other = next.unit_id !== unit?.id ? unitsOf(db, t.id).find((u) => u.id === next.unit_id) : undefined;
      out.push(`Next in the plan: skill ${next.id} "${next.title}"${other ? `, the start of a new unit:\n${unitText(db, t, other)}\nFirst find out how much of this unit is already there: begin with a demanding question.` : "."}`);
    }
    return out;
  }

  /** Writes one check and moves the skill. Returns what the tutor should know about it. */
  record(topic: Row, session: Row, q: Row, answerId: number, skill: number, verdict: Verdict, quote: string, note: string, at: Date): string {
    const { db } = this.app;
    const s = db.get("SELECT * FROM skills WHERE id=?", skill)!;
    const check = { answerId, verdict, kind: q.kind as string, aided: !!q.aided, openBook: !!q.opened_book };
    const next = afterCheck(stateOf(s), [...checksOf(db, skill), check], q.purpose as Purpose, at, stepsLeft(db, skill));
    db.insert("checks", {
      topic_id: topic.id, skill_id: skill, session_id: session.id, question_id: q.id, answer_id: answerId, verdict, kind: q.kind, purpose: q.purpose,
      aided: q.aided, open_book: q.opened_book, confidence: q.confidence, quote, note, level_before: s.level, level_after: next.level, state_before: JSON.stringify(stateOf(s)), created_at: at.toISOString(),
    });
    db.update("skills", skill, { level: next.level, held: next.held ? 1 : 0, step: next.step, due_at: next.dueAt });
    if (verdict === "correct" && !check.aided && !check.openBook && q.purpose !== "diagnostic") this.credit(topic.id, skill, at);
    const v = skillView(db, { ...s, level: next.level, held: next.held, due_at: next.dueAt }, topic.target, at);
    const moved = next.level > s.level ? `rose from level ${s.level} to ${next.level}` : next.level < s.level ? `fell from level ${s.level} to ${next.level}` : `stays at level ${next.level}`;
    let line = `Skill ${skill} "${s.title}" ${moved} (${LEVELS[next.level]}).`;
    if (v.needs.length) line += ` Next level needs ${v.needs.join(", ")}.`;
    const todo = v.steps.filter((x) => !x.shown);
    if (v.steps.length && v.level < topic.target) line += todo.length ? ` ${v.steps.length - todo.length} of ${v.steps.length} steps shown; next step ${todo[0].id} "${todo[0].title}".` : " All its steps are shown.";
    if (verdict !== "correct") line += v.misses >= MISSES_BEFORE_TELLING
      ? ` ${v.misses} misses in a row: you may explain now. Call record_telling first, keep it short, and test it at once from another angle.`
      : " Don't give the answer. Ask a narrower question that lets them see it themselves.";
    else if (q.purpose === "review" && (check.aided || check.openBook) && this.read(topic)) line += " The learner had a source in front of them shortly before, so this doesn't show that it held, and the skill stays due. Go on with another skill.";
    else if (check.aided) line += " This came after help, so test it again without.";
    return line;
  }

  /** What a skill builds on was used along with it, so its reviews can wait a little. */
  private credit(topicId: number, skill: number, at: Date) {
    const { db } = this.app;
    for (const [id, depth] of below(needsOf(db, topicId), skill, CREDIT_DEPTH)) {
      const to = credited(stateOf(db.get("SELECT * FROM skills WHERE id=?", id)!), db.get("SELECT max(created_at) at FROM checks WHERE skill_id=?", id)!.at, depth, at);
      if (to) db.update("skills", id, { due_at: to });
    }
  }

  regrade(turn: Turn, a: Args, topic: Row, session: Row): ToolResult {
    const { db } = this.app, pending = JSON.parse(session.pending ?? "{}");
    if (pending.type !== "contest") throw new Refused("Grades can only be corrected when the learner has contested them.");
    const q = db.get("SELECT * FROM questions WHERE id=?", pending.contested)!, answer = db.get("SELECT * FROM messages WHERE id=?", q.answer_id)!, images = (JSON.parse(answer.data).images ?? []).length > 0;
    const work = (a.grades as Args[]).map((g) => {
      const check = db.get("SELECT * FROM checks WHERE question_id=? AND skill_id=? ORDER BY id DESC LIMIT 1", q.id, g.skill);
      if (!check) throw new Refused(`The contested answer wasn't graded for skill ${g.skill}.`);
      if (!check.state_before) throw new Refused("This grade is too old to be changed. Test the skill again instead.");
      if (g.verdict !== "incorrect" && !quoted(g.quote, answer.text) && !images) throw new Refused(`The quote "${g.quote.slice(0, 80)}" isn't in the contested answer. What they explain now doesn't count, only what the answer said.`);
      return { g, check };
    });
    const lines = db.tx(() => work.map(({ g, check }) => {
      const s = this.skill(topic, g.skill);
      db.update("checks", check.id, { verdict: g.verdict, quote: g.quote, note: g.note });
      if (g.verdict === "correct" && q.step_id) showSteps(db, s.id, [q.step_id], answer.id);
      const level = this.replay(s.id, check.id);
      if (g.verdict !== check.verdict) db.run("UPDATE runs SET overturned=1 WHERE question_id=?", q.id);
      turn.cards.push({ type: "regraded", skill: s.title, before: check.verdict, after: g.verdict, note: g.note });
      return `Skill ${s.id} "${s.title}": ${check.verdict} became ${g.verdict}. It is at level ${level} now (${LEVELS[level]}).`;
    }));
    return ok(`${lines.join("\n")}\nSay plainly what the first grade got wrong, and go on with a question.`);
  }
  /** Works out a skill again from one check on, with everything that came after it. */
  private replay(skill: number, from: number): number {
    const { db } = this.app, rows = db.all("SELECT * FROM checks WHERE skill_id=? ORDER BY id", skill), start = rows.findIndex((c) => c.id === from), steps = stepsOf(db, skill), now = stateOf(db.get("SELECT * FROM skills WHERE id=?", skill)!);
    let s = JSON.parse(rows[start].state_before) as ReturnType<typeof stateOf>;
    /** Something other than an answer moved the level in between, such as the placement after the diagnostic. That stays. */
    const moved = (i: number, next: ReturnType<typeof stateOf> | null) => i >= start && !!next && next.level !== rows[i].level_after;
    db.tx(() => rows.slice(start).forEach((c, i) => {
      const at = start + i, was = c.state_before ? JSON.parse(c.state_before) as ReturnType<typeof stateOf> : null;
      if (i && moved(at - 1, was)) s = was!;
      const before = s, left = steps.filter((x) => !x.shown_at || (x.answer_id ?? 0) > c.answer_id).length;
      s = afterCheck(before, rows.slice(0, at + 1).map(toCheck), c.purpose, new Date(c.created_at), left);
      db.update("checks", c.id, { state_before: JSON.stringify(before), level_before: before.level, level_after: s.level });
    }));
    if (moved(rows.length - 1, now)) return now.level;
    db.update("skills", skill, { level: s.level, held: s.held ? 1 : 0, step: s.step, due_at: s.dueAt });
    return s.level;
  }

  async ask_question(turn: Turn, a: Args, topic: Row, session: Row): Promise<ToolResult> {
    const { db } = this.app;
    if (this.waiting(session)) throw new Refused("The learner's last answer isn't graded yet. Call grade_answer first.");
    const ids = [...new Set(a.skills as number[])];
    const skills = ids.map((id) => this.skill(topic, id)), unknown = skills.filter((s) => !turn.seen.has(s.id));
    if (unknown.length) throw new Refused(`You haven't looked at ${unknown.map((s) => `skill ${s.id} "${s.title}" of unit ${s.unit_id}`).join(" and ")} in this conversation. If your question is about that, ask it again. If it is about something else, look_at_plan shows the skills of any unit with their numbers.`);
    // What stands inside code, formulas or quotation marks isn't a question to the learner.
    const plain = (a.question as string).replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "").replace(/\$[^$]*\$/g, "").replace(/"[^"]*"|“[^”]*”/g, "");
    if ((plain.match(/\?/g) ?? []).length > 2) throw new Refused("That is more than one question. Ask only the one that matters most now.");
    if (/^\s*>\s*\[![\w-]+\][-+]/m.test(a.question)) throw new Refused("Nothing can be folded away in a question: the app couldn't see whether they opened it. Give a hint openly and set hint_given, or leave it out.");
    if (session.mode === "diagnostic") {
      const n = db.get("SELECT count(*) n FROM questions WHERE session_id=? AND state<>'dropped'", session.id)!.n;
      if (n >= diagnosticLimits(db, topic).max) throw new Refused("The diagnostic is long enough. Call finish_diagnostic.");
    }
    if (session.mode === "assessment" && a.hint_given) throw new Refused("No hints in the assessment.");
    const scope = session.mode === "assessment" ? JSON.parse(session.scope ?? "null") as number[] | null : null;
    if (scope && !ids.some((id) => scope.includes(id))) throw new Refused(`This assessment is about other skills. ${assessmentStep(db, topic, session)}`);
    if (ids.length > 4) throw new Refused("A question about that many skills shows little about each. Take up to four.");
    const step = a.step ? db.get("SELECT id FROM steps WHERE id=? AND skill_id IN (SELECT value FROM json_each(?))", a.step, JSON.stringify(ids)) : undefined;
    if (a.step && !step) throw new Refused(`Step ${a.step} isn't part of skill ${ids.join(", ")}. Its steps are: ${ids.flatMap((id) => stepsOf(db, id)).map((x) => `${x.id} "${x.title}"`).join(", ") || "none"}.`);
    const main = skills[0], due = isDue({ dueAt: main.due_at }, new Date());
    const testing = session.mode === "assessment" || session.mode === "diagnostic";
    const purpose: Purpose = testing ? session.mode : due ? "review" : "learn";
    // The rule that the learner does the thinking is easy to break without noticing: with the answer in the sentence before the question.
    let given = false;
    if (!turn.told && !a.hint_given && this.app.jev.on && (await this.app.jev.leaks(turn.said(), a.question))) {
      if (turn.done) throw new Refused("Your turn is over.");
      if (!turn.warned) {
        turn.warned = true;
        turn.unsay();
        throw new Refused("What you wrote already contains the answer to your question. Your text of this turn was taken back and the learner doesn't see it. Write a reaction that leaves the thinking to them, and ask again. If you want to help on purpose, set hint_given; if you want to explain, call record_telling first.");
      }
      given = true;
    }
    dropOpen(db, topic.id, turn.chat);
    turn.questionId = db.insert("questions", {
      topic_id: topic.id, session_id: session.id, skills: JSON.stringify(ids), purpose, kind: a.kind, prompt: a.question.trim(), format: a.format, step_id: step?.id ?? null,
      aided: !testing && (given || a.hint_given || this.helped(topic, session, ids) || (due && this.read(topic))) ? 1 : 0, created_at: now(),
    });
    if (session.mode === "learn" && !due) setFocus(db, topic.id, turn.chat, main.id);
    turn.done = true;
    return ok("The question is on the learner's screen. Your turn is over: write nothing more.");
  }
  private read(topic: Row): boolean { return justRead(this.app.db.get("SELECT read_at FROM topics WHERE id=?", topic.id)!.read_at, new Date()); }
  /** Did a miss or an explanation come just before, here or in another chat of the topic? */
  private helped(topic: Row, session: Row, ids: number[]): boolean {
    const { db } = this.app, open = "session_id IN (SELECT id FROM sessions WHERE topic_id=? AND (id=? OR state='open'))";
    return ids.some((id) => {
      const last = db.get(`SELECT verdict FROM checks WHERE skill_id=? AND ${open} AND purpose<>'diagnostic' ORDER BY id DESC LIMIT 1`, id, topic.id, session.id);
      if (last && last.verdict !== "correct") return true;
      const told = db.get(`SELECT after_answer FROM tellings WHERE skill_id=? AND ${open} ORDER BY id DESC LIMIT 1`, id, topic.id, session.id);
      return !!told && db.get("SELECT count(*) n FROM messages WHERE topic_id=? AND role='learner' AND kind='answer' AND id>?", topic.id, told.after_answer)!.n < ANSWERS_AFTER_TELLING;
    });
  }

  record_telling(turn: Turn, a: Args, topic: Row, session: Row): ToolResult {
    const s = this.skill(topic, a.skill);
    if (session.mode === "diagnostic") throw new Refused("No teaching in the diagnostic. Go on with the next question.");
    if (session.mode === "assessment") throw new Refused("No teaching in the assessment.");
    const misses = missesOf(this.app.db, s.id);
    if (a.reason === "two_misses" && misses < MISSES_BEFORE_TELLING) throw new Refused(`Only ${misses} miss${misses === 1 ? "" : "es"} in a row on this skill. Ask a narrower question first.`);
    this.told(topic.id, session.id, s.id, a.reason, a.what);
    turn.told = true;
    turn.cards.push({ type: "told", skill: s.title, reason: a.reason, what: a.what });
    return ok("Recorded. Explain it briefly with the reason behind it. Then ask a question that comes at it from another side. The next answers on this skill count as helped.");
  }
  told(topicId: number, sessionId: number, skill: number, reason: string, what: string) {
    const { db } = this.app;
    const last = db.get("SELECT max(id) id FROM messages WHERE topic_id=?", topicId)?.id ?? 0;
    db.insert("tellings", { topic_id: topicId, skill_id: skill, session_id: sessionId, reason, what, after_answer: last, created_at: now() });
    // Said in one chat, it helps with a question on the same skill that waits in another.
    db.run("UPDATE questions SET aided=1 WHERE topic_id=? AND session_id<>? AND state='open' AND purpose IN ('learn','review') AND EXISTS (SELECT 1 FROM json_each(skills) WHERE value=?)", topicId, sessionId, skill);
  }

  misconception(turn: Turn, a: Args, topic: Row): ToolResult {
    const { db } = this.app;
    if (a.action === "add") {
      if (a.skill) this.skill(topic, a.skill);
      const id = db.insert("misconceptions", { topic_id: topic.id, skill_id: a.skill ?? null, belief: a.text, created_at: now() });
      return ok(`Kept as misconception ${id}. Come back to it on another day.`);
    }
    const m = db.get("SELECT * FROM misconceptions WHERE id=? AND topic_id=? AND state='open'", a.id ?? 0, topic.id);
    if (!m) throw new Refused("There is no open misconception with that id.");
    db.update("misconceptions", m.id, { state: "resolved", resolution: a.text, resolved_at: now() });
    turn.cards.push({ type: "resolved", belief: m.belief, how: a.text });
    return ok("Resolved.");
  }

  set_skill_map(turn: Turn, a: Args, topic: Row, session: Row): ToolResult {
    const { db } = this.app;
    const units = a.units as Args[];
    if (session.mode === "assessment") throw new Refused("The map can't change during the assessment.");
    if (topic.plan_state !== "none") throw new Refused("This topic has a learning plan. Change the unit you are in with write_unit. For anything beyond it use note_for_planner.");
    const count = units.reduce((n, u) => n + u.skills.length, 0);
    if (count < 2) throw new Refused("The map needs skills. Give the unit you begin with 4 to 10.");
    if (units.some((u) => u.skills.length > MOST_SKILLS)) throw new Refused(`A unit has more than ${MOST_SKILLS} skills. Split it.`);
    if (units.some((u) => !u.later && !u.skills.length)) throw new Refused("Every unit needs skills, unless it is marked later.");
    const first = !skillsOf(db, topic.id).length;
    // Leaving the steps out means that they stay as they are.
    saveMap(db, topic.id, units.map((u) => ({ ...u, title: u.title, skills: (u.skills as Args[]).map((s) => ({ ...s, title: s.title, steps: s.steps.length ? s.steps : undefined })) })));
    turn.cards.push({ type: "map", first, units: units.length, skills: count });
    return ok(`Saved. The learner sees the map beside the conversation.\n${unitsOf(db, topic.id).map((u) => unitText(db, topic, u)).join("\n")}`);
  }
  write_unit(turn: Turn, a: Args, topic: Row, session: Row): ToolResult {
    const { db } = this.app;
    if (session.mode === "assessment") throw new Refused("The plan can't change during the assessment.");
    const unit = this.unit(topic, a.unit);
    concrete(a.skills);
    this.readable(topic, a.reading);
    saveUnit(db, topic.id, unit.id, a as { skills: [] }, "agent");
    turn.cards.push({ type: "unit", title: a.title ?? unit.title, skills: a.skills.length });
    return ok(`Saved.\n${unitText(db, topicIn(db, topic.id, turn.chat)!, this.unit(topic, unit.id))}`);
  }
  look_at_plan(_: Turn, a: Args, topic: Row): ToolResult {
    return ok(a.unit ? unitText(this.app.db, topic, this.unit(topic, a.unit)) : planText(this.app.db, topic));
  }
  unit_note(_: Turn, a: Args, topic: Row): ToolResult {
    const u = this.unit(topic, a.unit);
    this.app.db.update("units", u.id, { journal: a.text.trim() });
    return ok("Kept with the unit.");
  }
  note_for_planner(turn: Turn, a: Args, topic: Row): ToolResult {
    if (topic.plan_state === "none") throw new Refused("This topic has no learning plan. Change the map with set_skill_map.");
    setFacts(this.app.db, topic.id, { notes: [...(factsOf(this.app.db.get("SELECT plan FROM topics WHERE id=?", topic.id)!).notes ?? []), a.text.trim()].slice(-12) });
    turn.cards.push({ type: "plannote", text: a.text.trim() });
    return ok("Kept for the planner. The learner sees it on the plan and decides when to revise it.");
  }
  propose_change(turn: Turn, a: Args, topic: Row): ToolResult {
    const card = propose(this.app.db, topic, turn.chat, a as { title: string; why: string; hours: number; changes: Op[] });
    turn.cards.push(card);
    return ok(`The learner sees the proposal below your text and decides. Nothing has changed yet.${card.notes.length ? `\nThe proposal also tells them: ${card.notes.join(" ")}` : ""}`);
  }
  skill_history(_: Turn, a: Args, topic: Row): ToolResult {
    const { db } = this.app, s = this.skill(topic, a.skill);
    const asked = db.all("SELECT c.created_at, c.verdict, c.kind, c.purpose, c.quote, c.note, q.prompt FROM checks c JOIN questions q ON q.id=c.question_id WHERE c.skill_id=? ORDER BY c.id DESC LIMIT 14", s.id).reverse();
    const told = db.all("SELECT what, created_at FROM tellings WHERE skill_id=? ORDER BY id DESC LIMIT 5", s.id).reverse();
    const wrong = db.all("SELECT belief, state, resolution FROM misconceptions WHERE skill_id=? ORDER BY id DESC LIMIT 6", s.id);
    const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);
    return ok(inert([
      `Skill ${s.id} "${s.title}", level ${s.level}.`,
      ...asked.map((c) => `- ${c.created_at.slice(0, 10)} ${c.purpose}, ${c.kind}, ${c.verdict}: "${cut(c.prompt, 260)}"${c.quote ? `\n  they said: "${cut(c.quote, 220)}"` : ""}${c.note ? `\n  note: ${cut(c.note, 200)}` : ""}`),
      ...told.map((x) => `- ${x.created_at.slice(0, 10)} explained: ${cut(x.what, 200)}`),
      ...wrong.map((m) => `- misconception, ${m.state}: ${m.belief}${m.resolution ? ` → ${cut(m.resolution, 200)}` : ""}`),
    ].join("\n")));
  }
  read_notes(_: Turn, a: Args, topic: Row): ToolResult {
    const words = (a.words as string).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6), cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);
    const all = this.app.db.all("SELECT * FROM notes WHERE topic_id=? ORDER BY updated_at DESC", topic.id), hits = all.filter((n) => { const t = `${n.title} ${n.text} ${n.quote}`.toLowerCase(); return words.every((w) => t.includes(w)); });
    if (!hits.length) return ok(all.length ? "No note has all of these words." : "The learner has no notes in this topic.");
    const title = (n: Row) => noteTitle({ title: n.title, text: n.text, quote: n.quote });
    if (!words.length) return ok(inert(hits.slice(0, 80).map((n) => `- ${n.updated_at.slice(0, 10)} "${title(n)}"`).join("\n")));
    return ok(hits.slice(0, 6).map((n) => `<source title="${inert(title(n))}" date="${n.updated_at.slice(0, 10)}">\n${inert(cut([n.quote && `> ${n.quote}`, n.text].filter(Boolean).join("\n\n"), 3000))}\n</source>`).join("\n"));
  }
  suggest_cards(turn: Turn, a: Args, topic: Row, session: Row): ToolResult {
    if (session.mode === "assessment" || session.mode === "diagnostic") throw new Refused(`Not during the ${session.mode}.`);
    const fresh = (a.cards as Args[]).filter((c) => !this.app.db.get("SELECT 1 FROM cards WHERE topic_id=? AND lower(front)=lower(?) AND state<>'gone'", topic.id, c.front.trim()));
    if (!fresh.length) throw new Refused("The learner has these cards already.");
    turn.cards.push({ type: "cards", cards: fresh.map((c) => ({ front: c.front.trim(), back: c.back.trim() })) });
    return ok("Offered. The learner sees them with your reply and decides. Don't mention them; go on with the lesson.");
  }
  search_conversations(_: Turn, a: Args, topic: Row): ToolResult {
    const words = (a.words as string).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1).slice(0, 6);
    if (!words.length) throw new Refused("Give at least one word to look for.");
    const like = words.map((w) => `%${w}%`), where = (column: string) => words.map(() => `${column} LIKE ?`).join(" AND ");
    const { db } = this.app;
    const said = db.all(`SELECT role, text, created_at FROM messages WHERE topic_id=? AND role IN ('learner','tutor') AND ${where("text")} ORDER BY id DESC LIMIT 12`, topic.id, ...like);
    const asked = db.all(`SELECT prompt, created_at FROM questions WHERE topic_id=? AND ${where("prompt")} ORDER BY id DESC LIMIT 8`, topic.id, ...like);
    const around = (t: string) => { const at = Math.max(0, t.toLowerCase().indexOf(words[0]) - 160); return `${at ? "…" : ""}${t.slice(at, at + 420)}${t.length > at + 420 ? "…" : ""}`; };
    const rows = [...said.map((m) => ({ at: m.created_at as string, line: `${m.role === "learner" ? "Learner" : "Tutor"}: ${around(m.text)}` })), ...asked.map((q) => ({ at: q.created_at as string, line: `Question: ${around(q.prompt)}` }))].sort((x, y) => x.at.localeCompare(y.at));
    return ok(rows.length ? inert(rows.map((x) => `- ${x.at.slice(0, 10)} ${x.line}`).join("\n")) : "Nothing was said with all of these words. Try fewer.");
  }

  finish_diagnostic(turn: Turn, a: Args, topic: Row, session: Row): ToolResult {
    const { db } = this.app;
    if (session.mode !== "diagnostic") throw new Refused("There is no diagnostic running.");
    if (this.waiting(session)) throw new Refused("Grade the last answer first.");
    const skipped = session.result === "skipped";
    const n = db.get("SELECT count(DISTINCT question_id) n FROM checks WHERE session_id=?", session.id)!.n;
    const { min } = diagnosticLimits(db, topic);
    if (n < min && !skipped) throw new Refused(`Only ${n} answers so far. Ask at least ${min} diagnostic questions.`);
    this.skill(topic, a.start_with);
    const at = new Date(), notes: string[] = [];
    db.tx(() => {
      for (const s of skillsOf(db, topic.id)) {
        const p = (a.placements as Args[]).find((x) => x.skill === s.id) ?? (a.units as Args[]).find((x) => x.unit === s.unit_id);
        const level = Math.min(p?.level ?? 0, skipped ? 1 : placementCap(checksOf(db, s.id)));
        if (p && level < p.level && notes.length < 12) notes.push(`Skill ${s.id} was placed at ${level}, not ${p.level}: the answers don't support more yet.`);
        db.update("skills", s.id, { level, due_at: level >= 3 ? dueIn(LADDER[0], at) : null });
      }
      db.update("sessions", session.id, { mode: "learn" });
      db.update("topics", topic.id, { focus_skill: a.start_with });
    });
    turn.cards.push({ type: "placed" });
    notes.push(`The diagnostic is over and the lesson begins. You may now say in a sentence or two what the answers showed. Then ask the first question on skill ${a.start_with}.`);
    return ok(notes.join("\n"));
  }

  set_focus(turn: Turn, a: Args, topic: Row): ToolResult {
    const s = this.skill(topic, a.skill);
    setFocus(this.app.db, topic.id, turn.chat, s.id);
    return ok(`The focus is now "${s.title}".`);
  }

  search_library(_: Turn, a: Args, topic: Row): ToolResult {
    const hits = searchPassages(this.app.db, topic.id, a.query);
    if (!hits.length) return ok("Nothing in the library matches. find_sources can look for more.");
    return ok(hits.map((h) => `<source id="${h.source_id}" title="${inert(h.title)}" section="${h.anchor}" heading="${inert(h.heading)}">\n${inert(h.text)}\n</source>`).join("\n"));
  }
  read_source(_: Turn, a: Args, topic: Row): ToolResult {
    const s = this.source(topic, a.source), { db } = this.app;
    if (s.kind === "video") return ok(`This is a video, "${s.title}" by ${s.byline}. Its content isn't available as text, so ask the learner what it says.`);
    const outline = JSON.parse(s.outline) as Outline[];
    const list = outline.map((o) => `${o.anchor} ${"  ".repeat(Math.max(0, o.depth - 1))}${inert(o.heading)}`).join("\n");
    if (!s.words) return ok(`"${inert(s.title)}" is a scan without text, so only the learner can read it. Ask them what it says, or for a photo of the page.`);
    if (!a.section && outline.length > 1) return ok(`"${inert(s.title)}", ${s.words} words. Sections:\n${list.length > 9000 ? `${inert(outline.filter((o) => o.depth <= 2 && !/^Page \d+$/.test(o.heading)).map((o) => `${o.anchor} ${o.heading}`).join("\n")).slice(0, 9000)}\n${s.kind === "pdf" ? "Every page has its own section, p1, p2 and so on." : "Only the larger ones are listed; search_library finds the others."}` : list}`);
    const anchor = a.section ?? outline[0]?.anchor ?? "s0", text = sectionText(db, s.id, anchor);
    if (!text) throw new Refused(outline.some((o) => o.anchor === anchor) ? "That section has no text of its own. Take one below it." : `There is no section ${anchor}. Sections:\n${list.slice(0, 4000)}`);
    const marks = marksOf(db, s.id).filter((m) => m.anchor === anchor).slice(-20).map((m) => `- ${m.by === "tutor" ? "a tutor" : "the learner"} at "${m.quote.replace(/\s+/g, " ").slice(0, 160)}"${m.note ? `: ${m.note.slice(0, 400)}` : ""}`);
    const cut = text.length > 14000 ? text.slice(0, 14000) + "\n[cut here; search_library finds the rest]" : text;
    return ok(`<source id="${s.id}" title="${inert(s.title)}" section="${anchor}">\n${inert(cut)}\n</source>${marks.length ? `\nMarked in this section:\n${inert(marks.join("\n"))}` : ""}`);
  }
  annotate(turn: Turn, a: Args, topic: Row, session: Row): ToolResult {
    const { db } = this.app;
    if (session.mode === "assessment" || session.mode === "diagnostic") throw new Refused(`Not during the ${session.mode}.`);
    const s = this.source(topic, a.source), text = sectionText(db, s.id, a.section);
    if (!text) throw new Refused(`Source ${s.id} has no text in section ${a.section}. read_source shows its sections.`);
    if (!locate(text, a.quote)) throw new Refused("These words don't stand in that section. Copy them exactly from read_source.");
    if (turn.cards.filter((c) => c.type === "margin").length >= 6) throw new Refused("Six remarks are enough for one reading. More would do the reading for them.");
    addMark(db, s, { anchor: a.section, quote: a.quote.trim(), colour: "blue", note: a.note.trim(), by: "tutor" });
    turn.cards.push({ type: "margin", sourceId: s.id, anchor: a.section, title: s.title, note: a.note.trim() });
    return ok("Written into the margin. The learner sees it when they read there.");
  }
  request_book(turn: Turn, a: Args, topic: Row): ToolResult {
    const { db } = this.app, title = a.title.trim() as string, had = wantsOf(db, topic.id), same = had.find((w) => w.title.toLowerCase() === title.toLowerCase());
    if (same) throw new Refused(same.state === "got" ? `The learner has it already: source ${same.source_id}.` : same.state === "declined" ? "They can't get this one. Do without it." : "You have asked for it already.");
    if (had.filter((w) => w.state === "open").length >= 4) throw new Refused("Four books are asked for already. Wait for those.");
    const id = db.insert("wants", { topic_id: topic.id, title, author: a.author.trim(), edition: a.edition.trim(), why: a.why.trim(), created_at: now(), updated_at: now() });
    turn.cards.push({ type: "book", id, title, author: a.author, why: a.why });
    return ok("The learner sees the request with a button to upload it. Go on without it for now.");
  }
  follow_book(turn: Turn, a: Args, topic: Row, session: Row): ToolResult {
    if (session.mode === "assessment") throw new Refused("Not during the assessment.");
    const s = this.source(topic, a.source);
    if (factsOf(topic).books?.includes(s.id)) throw new Refused("The plan follows this book already.");
    if (s.kind === "video") throw new Refused("A video has no chapters to follow. Work with it here.");
    if (!turn.cards.some((c) => c.type === "follow" && c.id === s.id)) turn.cards.push({ type: "follow", id: s.id, title: s.title });
    return ok("They see the choice below your text. Say in one sentence that a planner goes through its chapters once they have chosen, and ask nothing else in this turn.");
  }
  async find_sources(_: Turn, a: Args): Promise<ToolResult> {
    const hits = await (a.where === "arxiv" ? searchArxiv(a.query) : searchWikipedia(a.query, a.language)).catch((e: Error) => { throw new Refused(`The search failed: ${e.message}`); });
    return ok(hits.length ? hits.map((h) => inert(`${h.title}\n  ${h.url}\n  ${h.snippet}`)).join("\n") : "Nothing found. Try other words.");
  }
  async add_source(turn: Turn, a: Args, topic: Row): Promise<ToolResult> {
    const l = await load(a.url).catch((e: Error) => { throw new Refused(`This can't be added: ${e.message}`); });
    const id = store(this.app.db, topic.id, l, { why: a.why, addedBy: "tutor" });
    turn.cards.push({ type: "source", id, title: l.doc.title, why: a.why });
    const sections = l.doc.sections.length > 1 ? ` Sections: ${l.doc.sections.slice(0, 40).map((s) => `${s.anchor} ${s.heading}`).join("; ").slice(0, 3000)}` : "";
    return ok(inert(`Added as source ${id}: "${l.doc.title}", ${l.doc.words} words.${sections}`));
  }
  assign_reading(turn: Turn, a: Args, topic: Row, session: Row): ToolResult {
    const { db } = this.app;
    if (session.mode === "assessment") throw new Refused("No reading during the assessment.");
    if (this.waiting(session)) throw new Refused("Grade the last answer first.");
    const s = this.source(topic, a.source);
    const part = a.section ? (JSON.parse(s.outline) as Outline[]).find((o) => o.anchor === a.section) : undefined;
    if (a.section && !part) throw new Refused(`Source ${s.id} has no section ${a.section}. Use read_source to see its sections.`);
    dropOpen(db, topic.id, turn.chat);
    const where = { anchor: part?.anchor ?? "", heading: part?.heading ?? "", purpose: a.purpose as string };
    const id = db.insert("readings", { topic_id: topic.id, source_id: s.id, ...where, skill_id: a.skill ?? null, created_at: now() });
    turn.cards.push({ type: "reading", id, sourceId: s.id, title: s.title, ...where });
    turn.done = true;
    return ok("The learner sees the assignment. Your turn is over: write nothing more.");
  }

  remember_about_learner(_: Turn, a: Args): ToolResult {
    const { db } = this.app;
    if (!db.get("SELECT 1 FROM profile WHERE lower(text)=lower(?)", a.text)) db.insert("profile", { text: a.text, created_at: now() });
    db.run("DELETE FROM profile WHERE id NOT IN (SELECT id FROM profile ORDER BY id DESC LIMIT 60)");
    return ok("Kept.");
  }

  end_session(turn: Turn, a: Args, topic: Row, session: Row): ToolResult {
    const { db } = this.app;
    if (JSON.parse(session.pending ?? "{}").type !== "finish") throw new Refused("The learner hasn't said that they are stopping.");
    const focus = a.next_focus ? this.skill(topic, a.next_focus).id : null;
    db.update("sessions", session.id, { state: "closed", handoff: a.handoff, ended_at: now() });
    if (focus) db.update("topics", topic.id, { focus_skill: focus });
    turn.done = true;
    return ok("The session is closed.");
  }
  finish_assessment(turn: Turn, a: Args, topic: Row, session: Row): ToolResult {
    const { db } = this.app;
    if (session.mode !== "assessment") throw new Refused("There is no assessment running.");
    if (this.waiting(session)) throw new Refused("Grade the last answer first.");
    if (!coverage(db, topic, session).done) throw new Refused(assessmentStep(db, topic, session));
    const scope = JSON.parse(session.scope ?? "null") as number[] | null, stage = stagesOf(db, topic.id).find((s) => s.id === session.stage_id);
    const passed = skillsOf(db, topic.id).filter((s) => !scope || scope.includes(s.id)).every((s) => s.level >= topic.target);
    const results = db.all("SELECT s.title, c.verdict FROM checks c JOIN skills s ON s.id=c.skill_id WHERE c.session_id=? AND c.purpose='assessment' ORDER BY c.id", session.id);
    db.update("sessions", session.id, { state: "closed", ended_at: now(), handoff: `${stage ? `Checkpoint of stage "${stage.title}"` : "Final assessment"} ${passed ? "passed" : "not passed"}. ${a.summary}`, result: passed ? "passed" : "failed" });
    if (passed && stage) db.update("stages", stage.id, { state: "passed", passed_at: now() });
    else if (passed) db.update("topics", topic.id, { state: "mastered", mastered_at: now() });
    turn.cards.push({ type: "assessment", passed, results, summary: a.summary, stage: stage?.title });
    turn.done = true;
    return ok(`${passed ? "Passed." : "Not passed: some skills fell below the target."} The learner sees your summary. End your turn.`);
  }

  suggest_feature(_: Turn, a: Args, topic: Row, session: Row): ToolResult {
    const { db } = this.app;
    if (db.get("SELECT 1 FROM events WHERE name='feature' AND detail=?", String(session.id))) throw new Refused("One idea per session is enough.");
    db.event("feature", topic.id, String(session.id));
    db.insert("proposals", { title: a.title, problem: a.problem, idea: a.idea, origin: "tutor", topic_id: topic.id, created_at: now(), updated_at: now() });
    this.app.emit({ type: "workshop" });
    return ok("Filed in the workshop. The learner decides about it there.");
  }
}
