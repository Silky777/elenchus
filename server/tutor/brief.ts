import type { Db, Row } from "../db.ts";
import { isDue, LEVELS } from "../../shared/rules.ts";
import { prefsOf } from "../prefs.ts";
import { linksIn, noteTitle } from "../../shared/markup.ts";
import { SLIPS } from "../../shared/cards.ts";
import { learnerLines } from "../about.ts";
import { booksText } from "../sources/books.ts";
import { factsOf, planText, unitNow, unitText } from "./plan.ts";
import { below, chatsOf, needsOf, openQuestion, openQuestions, readiness, skillsOf, stagesOf, unitsOf } from "./state.ts";

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
/** Our own tags must not be opened or closed by someone's text. */
export const inert = (s: string) => s.replace(/<(\/?)(app|learner|source|instructions)\b/gi, "‹$1$2");
const day = (iso: string) => iso.slice(0, 10);

/** Above this many skills an agent gets the overview and the unit it is in, and looks up the rest. */
const WHOLE = 14;

/** The map as an agent reads it: a small one in full, a large one as the plan plus the unit being worked on. */
export function skillLines(db: Db, topic: Row, now: Date): string {
  const units = unitsOf(db, topic.id), skills = skillsOf(db, topic.id);
  if (!units.length) return "There is no skill map yet.";
  if (skills.length <= WHOLE && stagesOf(db, topic.id).length < 2) return units.map((u) => unitText(db, topic, u, now)).join("\n");
  const here = unitNow(db, topic)!, at = here.position as number;
  const before = units.filter((u) => u.position < at).map((u) => ({ u, open: skills.filter((s) => s.unit_id === u.id && s.level < topic.target).length })).filter((x) => x.open);
  const past = units.filter((u) => u.journal && u.id !== here.id).sort((a, b) => b.position - a.position).slice(0, 4).reverse();
  return `${planText(db, topic)}

You are here, in full:
${unitText(db, topic, here, now)}${
    before.length ? `\n\nPassed over and not shown yet: ${before.slice(-8).map((x) => `unit ${x.u.id} (${x.open} skills)`).join(", ")}. Weave these in with questions that need several skills at once.` : ""}${
    past.length ? `\n\nJournals of earlier units:\n${past.map((u) => `- unit ${u.id} "${u.title}": ${clip(u.journal, 500)}`).join("\n")}` : ""}

look_at_plan shows any other unit, skill_history what was asked about a skill, search_conversations what was said months ago.`;
}

/** Titles and numbers only. The diagnostic can ask about anything in the plan. */
function everySkill(db: Db, topic: Row): string {
  const skills = skillsOf(db, topic.id);
  if (skills.length <= WHOLE && stagesOf(db, topic.id).length < 2) return "";
  return unitsOf(db, topic.id).map((u) => ({ u, mine: skills.filter((s) => s.unit_id === u.id) })).filter((x) => x.mine.length)
    .map(({ u, mine }) => `unit ${u.id} "${u.title}": ${mine.map((s) => `skill ${s.id} "${s.title}"`).join(", ")}`).join("\n");
}

/** Everything a tutor needs to pick up a topic it has never seen, whichever model it is. */
export function brief(db: Db, topic: Row, session: Row, now = new Date()): string {
  const part = (title: string, body: string) => (body ? `\n## ${title}\n${body}\n` : "");
  const list = (rows: string[]) => rows.map((r) => `- ${r}`).join("\n");

  const profile = learnerLines(db).map(inert), facts = factsOf(topic), marks = db.all("SELECT m.quote, m.note, s.id source, s.title FROM marks m JOIN sources s ON s.id=m.source_id WHERE m.topic_id=? AND m.by='learner' ORDER BY m.id DESC LIMIT 6", topic.id).reverse();
  const slipping = db.all("SELECT front, lapses FROM cards WHERE topic_id=? AND state='active' AND lapses>=? ORDER BY lapses DESC LIMIT 5", topic.id, SLIPS);
  const wrong = db.all("SELECT m.*, s.title skill FROM misconceptions m LEFT JOIN skills s ON s.id=m.skill_id WHERE m.topic_id=? AND m.state='open' ORDER BY m.id DESC LIMIT 15", topic.id).reverse();
  const past = db.all("SELECT mode, handoff, started_at FROM sessions WHERE topic_id=? AND state='closed' AND handoff<>'' ORDER BY id DESC LIMIT 3", topic.id).reverse();
  const sources = db.all("SELECT id, kind, title, words, outline FROM sources WHERE topic_id=? AND state='ready' ORDER BY id LIMIT 30", topic.id);
  const books = (facts.books ?? []).flatMap((id) => { const s = sources.find((x) => x.id === id); return s ? [`source ${id} "${inert(s.title)}"`] : []; });
  const notes = db.all("SELECT title, text, quote FROM notes WHERE topic_id=? AND text<>'' ORDER BY updated_at DESC LIMIT 6", topic.id).reverse();

  // A new conversation in a running session, or the first one after a break, starts from the words themselves.
  const chat = (session.chat_id ?? 0) as number;
  const talk = db.all("SELECT role, text, data FROM messages WHERE topic_id=? AND session_id IN (SELECT id FROM sessions WHERE topic_id=? AND chat_id IS ?) AND role IN ('learner','tutor') ORDER BY id DESC LIMIT 16", topic.id, topic.id, chat || null).reverse();
  const lines = talk.map((m) => {
    const data = JSON.parse(m.data);
    const asked = m.role === "tutor" && data.questionId ? db.get("SELECT prompt FROM questions WHERE id=?", data.questionId)?.prompt : "";
    return `${m.role === "learner" ? "Learner" : "Tutor"}: ${clip(inert([m.text, asked && `[question] ${asked}`].filter(Boolean).join("\n")), 1500)}`;
  });
  const library = sources.map((s) => {
    const outline = (JSON.parse(s.outline) as { anchor: string; heading: string; depth: number }[]).filter((x) => x.depth <= 2 || s.kind === "pdf");
    const sections = outline.length > 1 ? `. Sections: ${clip(outline.slice(0, 25).map((x) => `${x.anchor} ${x.heading}`).join("; "), 700)}` : "";
    return `source ${s.id} [${s.kind}] "${inert(s.title)}", ${s.words} words${inert(sections)}`;
  });

  return `<app>
# Topic: ${topic.title}
${chatText(db, topic, chat)}${topic.goal ? `Goal in the learner's words: ${topic.goal}\n` : ""}${topic.background ? `What they bring: ${topic.background}\n` : ""}Target level: ${topic.target} (${LEVELS[topic.target]})
Today: ${day(now.toISOString())}. Stage: ${session.mode}.${session.minutes ? ` The learner has ${session.minutes} minutes for this session.` : ""}
${books.length ? `The plan follows ${books.join(" and ")}: they want to learn it as a whole. See "Following a book" in your instructions.\n` : ""}${part(topic.plan_state === "none" ? "Skill map" : "Learning plan", skillLines(db, topic, now))}${session.mode === "diagnostic" ? part("Every skill that is written out, to place your questions", everySkill(db, topic)) : ""}${readiness(db, topic).ready ? "\nEverything is at target and held. The learner can start the final assessment in the app.\n" : ""}${
    part("Open misconceptions", list(wrong.map((m) => `#${m.id}${m.skill ? ` (${m.skill})` : ""}: ${m.belief}`)))}${
    part("About this learner", list(profile))}${
    part("What they said before the plan was made", list((facts.answers ?? []).filter((a) => a.answer !== "(no answer)").slice(0, 24).map((a) => `${inert(clip(a.question, 160))} ${inert(clip(a.answer, 300))}`)))}${
    part("How they want to be taught (follow it as far as your rules allow)", [prefsOf(db).manner, topic.manner && `In this topic: ${topic.manner}`].filter(Boolean).map((m) => inert(m as string)).join("\n\n"))}${
    part("Library", list(library))}${part("Books you or the planner asked for", booksText(db, topic.id))}${
    part("What they marked lately while reading", list(marks.map((m) => `source ${m.source} "${inert(m.title)}": "${clip(inert(m.quote.replace(/\s+/g, " ")), 200)}"${m.note ? `, with the note: ${clip(inert(m.note), 200)}` : ""}`)))}${
    part("Memory cards that keep slipping (help them find a reason, a picture or a story for these)", list(slipping.map((c) => `${clip(inert(c.front), 120)} (forgotten ${c.lapses} times)`)))}${
    part("The learner's own notes", list(notes.map((n) => { const title = noteTitle({ title: n.title, text: n.text, quote: n.quote }); return `${n.title ? `[[${inert(title)}]] ` : ""}${clip(inert(n.text.replace(/\s+/g, " ")), 260)}`; })))}${
    part("Handoffs from earlier sessions", past.map((h) => `${day(h.started_at)} (${h.mode}): ${h.handoff}`).join("\n\n"))}${
    part("The conversation so far (latest part)", lines.join("\n\n"))}
</app>`;
}

/** Which chat this is, and what goes on in the others. */
function chatText(db: Db, topic: Row, chat: number): string {
  const all = chatsOf(db, topic.id), here = all.find((c) => c.id === chat), others = all.filter((c) => c.id !== chat && c.title).sort((a, b) => b.touched_at.localeCompare(a.touched_at)).slice(0, 5);
  const waiting = openQuestions(db, topic.id).filter((q) => q.chat !== chat);
  const title = (c: number) => (c ? `the chat "${inert(all.find((x) => x.id === c)?.title || "without a name")}"` : "the lessons");
  return [
    here?.kind === "teach" ? `This chat is a teaching chat${here.title ? `, "${inert(here.title)}"` : ""}: the learner teaches and you are the pupil. See "Teaching chat" in your instructions.` : here ? `This is a side chat${here.title ? `, "${inert(here.title)}"` : ""}, next to the lessons. The learner leads here. See "Side chat" in your instructions.` : "",
    waiting.length ? `Questions still open elsewhere. Don't answer or give them away here: ${waiting.map((q) => `in ${title(q.chat)}: "${clip(inert(q.prompt.replace(/\s+/g, " ")), 300)}"`).join("; ")}` : "",
    others.length ? `Other chats of this topic: ${others.map((c) => `"${inert(c.title)}" (${day(c.touched_at)})`).join(", ")}. search_conversations finds what was said in them.` : "",
  ].filter(Boolean).map((l) => `${l}\n`).join("");
}

/** What happened just now, as the tutor should read it. Built from the database, so it stays true when a turn is repeated. */
export function turnText(db: Db, topic: Row, session: Row, act: Row): string {
  const chat = (session.chat_id ?? 0) as number, teaching = chat ? db.get("SELECT kind FROM chats WHERE id=?", chat)?.kind === "teach" : false;
  const q = act.questionId ? db.get("SELECT * FROM questions WHERE id=?", act.questionId) : openQuestion(db, topic.id, chat);
  const said = act.messageId ? db.get("SELECT text, data FROM messages WHERE id=?", act.messageId) : undefined;
  const words = said?.text ? `\n<learner>\n${inert(said.text)}\n</learner>` : "";
  const pictures = said ? (JSON.parse(said.data).images?.length ?? 0) : 0;
  const files = said ? ((JSON.parse(said.data).files ?? []) as { id: number; title: string }[]) : [];
  const images = (pictures ? `\n${pictures} image${pictures > 1 ? "s" : ""} attached to it.` : "") + (files.length ? `\nThey attached ${files.map((f) => `source ${f.id} "${inert(f.title)}"`).join(", ")}. Read what you need of it with read_source.` : "");
  const linked = said ? linksIn(said.text).map((l) => l.target) : [];
  const sources = linked.length ? db.all("SELECT id, title FROM sources WHERE topic_id=? AND state='ready'", topic.id).filter((s) => linked.some((l) => l.toLowerCase() === s.title.trim().toLowerCase()) && !files.some((f) => f.id === s.id)) : [];
  const links = sources.length ? `\nIn their words, ${sources.map((s) => `[[${inert(s.title)}]] is source ${s.id}`).join(", ")}.` : "";
  const named = (ids: number[]) => ids.map((id) => `skill ${id} "${db.get("SELECT title FROM skills WHERE id=?", id)?.title}"`).join(", ");
  const about = q ? `question ${q.id} (${named(JSON.parse(q.skills))}; ${q.kind})` : "";
  const About = cap(about);
  const source = (id: number) => `source ${id} "${inert(db.get("SELECT title FROM sources WHERE id=?", id)?.title ?? "")}"`;
  const app = (text: string) => `<app>\n${text}\n</app>`;
  const next = session.mode === "diagnostic" ? diagnosticStep(db, topic, session) : session.mode === "assessment" ? assessmentStep(db, topic, session) : "";
  const tail = [next, clock(session)].filter(Boolean).map((x) => `\n${x}`).join("");

  switch (act.type) {
    case "answer":
      if (q?.state === "answered") return app(`Answer to ${about}.${images}${links}
It counts as ${q.purpose}. ${q.aided ? "It came after help." : "No help before it."} ${q.opened_book ? "A source was open meanwhile." : "From memory."}${q.confidence ? ` The learner says: ${q.confidence}.` : ""}
Grade it, react, ${teaching ? "and ask on as the pupil" : chat ? "and go on where the learner wants to" : "ask the next question"}.${tail}`) + words;
      if (q?.state === "graded") return app(`You already graded this answer to ${about}, but your reply was lost. React to it and ask the next question.${tail}`) + words;
      if (teaching) return app(`The learner teaches you.${images}${links} Answer as the pupil you play, with ask_question, so that what they explain next can count. Its kind is teach_back, or edge_case when you bring a case that doesn't seem to fit.${tail}`) + words;
      if (chat) return app(`The learner writes in their side chat.${images}${links} Respond to what they want. Ask a question with ask_question where thinking about it would serve them better than your answer; you don't have to end with one.${tail}`) + words;
      return app(`The learner writes without an open question.${images}${links} Respond, then ask your next question.${tail}`) + words;
    case "stuck":
      if (session.mode === "assessment") return app(`The learner doesn't know the answer to ${about}. It is recorded. Go on without a comment.${tail}`);
      return app(`The learner is stuck on ${about}, and it was recorded as a miss. Don't give the answer. Ask a smaller question that gets them moving.${tail}`);
    case "harder": return app(`The learner finds this too easy. ${About} is withdrawn. Ask something clearly harder.${tail}`);
    case "easier": return app(`The learner finds this too hard. ${About} is withdrawn. Step down: a simpler case or a part of it.${tail}`);
    case "tell": return app(`The learner asked to be told the answer to ${about}: "${inert(q?.prompt ?? "")}"\nIt is recorded, so you don't need record_telling. Explain it in a few sentences, with the reason why it is so. Then test it from another angle.`);
    case "skip_diagnostic":
      if (session.mode !== "diagnostic") return app("The learner is new to this and skipped the diagnostic. Begin with the focus skill.");
      return app(`The learner skips the diagnostic: they are new to this. ${skillsOf(db, topic.id).length ? "" : "Set the skill map. "}Call finish_diagnostic with every skill at 0 or 1, and begin with the first skill.`);
    case "read": {
      const r = db.get("SELECT * FROM readings WHERE id=?", act.readingId)!;
      const marked = db.all("SELECT quote, note FROM marks WHERE source_id=? AND by='learner' AND updated_at>=? ORDER BY id LIMIT 12", r.source_id, r.created_at).map((m) => `\n- "${clip(inert(m.quote.replace(/\s+/g, " ")), 240)}"${m.note ? `: ${clip(inert(m.note), 300)}` : ""}`).join("");
      return app(`The learner has finished the reading you assigned: ${source(r.source_id)}${r.anchor ? `, section ${r.anchor} "${inert(r.heading)}"` : ""}. Its purpose was: ${r.purpose}${marked ? `\nWhile reading they marked:${marked}` : ""}\nAsk about it. The source is closed now.${tail}`);
    }
    case "quiz": return app(`The learner wants to be questioned about ${source(act.sourceId)}${act.anchor ? `, section ${act.anchor}` : ""}. ${about ? `${About} is withdrawn. ` : ""}Read it with read_source, then ask one question that shows whether they understood its reasoning.${tail}`);
    case "discuss": return app(`The learner marked this passage in ${source(act.sourceId)} and wants to talk about it. Don't just explain it. Ask what they make of it, starting where it is hard.${tail}`) + `\n<source>\n${inert(clip(act.quote ?? "", 3000))}\n</source>` + words;
    case "unit": {
      const u = unitsOf(db, topic.id).find((x) => x.id === act.unitId);
      if (!u) return app(`The learner wanted to go to a unit that is gone. Go on with the plan.${tail}`);
      return app(`The learner wants to ${act.test ? "show that they already know" : "work on"} this unit now:\n${unitText(db, topic, u)}\n${about ? `${About} is withdrawn. ` : ""}${act.test
        ? "Test it hard and fast: demanding questions that need several of its skills at once, without hints. When you grade, name every step that their words show. Teach only where something is missing."
        : "Begin with a question that shows how much of it is already there."}${tail}`);
    }
    case "command": return app(`The learner ${act.name ? `uses a command of their own, "${inert(act.name)}"` : "asks for something"}. ${about ? `${About} is withdrawn: "${inert(clip(q?.prompt ?? "", 600))}" ` : ""}Do what it asks as far as your rules allow; it doesn't lift them. If it asks for help with the question, that is a hint or a telling, so record it. Then ask a question, the same one again if it still fits.${tail}`) + `\n<learner>\n${inert([act.command, said?.text].filter(Boolean).join("\n\n"))}\n</learner>`;
    case "contest": {
      const c = db.get("SELECT * FROM questions WHERE id=?", act.contested)!, answer = db.get("SELECT text FROM messages WHERE id=?", c.answer_id);
      const grades = db.all("SELECT * FROM checks WHERE question_id=? ORDER BY id", c.id).map((g) => `skill ${g.skill_id} "${db.get("SELECT title FROM skills WHERE id=?", g.skill_id)?.title}": ${g.verdict}${g.note ? ` (${g.note})` : ""}`).join("; ");
      return app(`The learner contests a grade. The question was: "${inert(c.prompt)}"
The grade: ${inert(grades)}.
Their answer is in the first block, their objection in the second. Judge the answer again as if you saw it for the first time: by what it said, not by what they explain now, and without giving in to please them. If the grade was wrong, call regrade. If it holds, say in one or two sentences which part of the answer decides it. ${about ? `${About} was open and is withdrawn; ask it again if it still fits. ` : ""}Then go on with a question.${tail}`) + `\n<learner>\n${inert(answer?.text ?? "")}\n</learner>` + words;
    }
    case "map": return app(`The learner changed the skill map. It is now:\n${skillLines(db, topic, new Date())}\n${q?.state === "open" ? `${About} is still open: ask it again if it still fits. ` : ""}Go on from there.${tail}`);
    case "finish": return app(`The learner is stopping for today.${words ? " Below is what they wrote down from memory." : " They didn't write a summary."} Close the session.`) + words;
    default: // begin or go on
      if (chat && q?.state !== "open") {
        const s = skillsOf(db, topic.id).find((x) => x.id === topic.focus_skill);
        return app(teaching ? `The learner opened a teaching chat${s ? ` about skill ${s.id} "${s.title}"` : ""}. Greet them in one sentence as the pupil you play, someone with a definite background and one typical wrong idea about this, and ask for an explanation with ask_question (kind teach_back).` : `The learner opened a side chat${s ? `; the skill they were at is ${s.id} "${s.title}"` : ""}. Ask in one sentence what they would like to look at.`);
      }
      if (session.mode === "diagnostic" && topic.plan_state !== "none" && !db.get("SELECT 1 FROM questions WHERE session_id=?", session.id))
        return app(`The learner has agreed to the learning plan, and now the diagnostic begins. Find out where in the plan to start. Ask your first question somewhere in the first third, then jump forwards after a good answer and backwards after a weak one. Questions that need several skills tell you more. Don't describe the plan: they have just read it.${tail}`);
      if (!skillsOf(db, topic.id).length) return app("This is a new topic. Set the skill map, say in a sentence or two what you plan, and ask your first diagnostic question.");
      if (q?.state === "open") return app(`The learner is back. ${About} was still open: "${inert(q.prompt)}"\nPick it up again, or ask a better one.${tail}`);
      if (session.mode === "review") return app(`A review begins. Due now:\n${dueLines(db, topic) || "nothing"}\nAsk about the first one.`);
      if (session.mode === "assessment") {
        const stage = stagesOf(db, topic.id).find((s) => s.id === session.stage_id);
        return app(`${stage ? `The checkpoint of stage "${stage.title}" begins. The stage was for this: ${stage.outcome || stage.title}. At least one question asks for that itself, or for a real piece of it.` : "The final assessment begins."} Tell the learner in one sentence how it works, then ask the first question.${tail}`);
      }
      if (session.mode === "diagnostic") return app(`Go on with the diagnostic.${tail}`);
      return app("A new session begins. Pick up where things stand in one sentence, and ask a question that makes the learner recall something from last time.");
  }
}
/** What is left of the time the learner has set aside. */
function clock(session: Row, now = new Date()): string {
  if (!session.minutes) return "";
  const left = session.minutes - Math.round((now.getTime() - Date.parse(session.started_at)) / 60_000);
  if (left > 6 || left < -90) return "";
  return left > 0 ? `About ${left} minute${left === 1 ? " is" : "s are"} left of the time the learner set aside. Don't open anything new; bring this to a point.` : "The time the learner set aside is over. Say so in half a sentence, and ask one last question that gathers what today was about. They end the session themselves.";
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Due skills. Those that need other due ones come first, because one answer then does for several; then the longest overdue. A long project can have many, and one session takes only so many. */
export function dueLines(db: Db, topic: Row, now = new Date()): string {
  const all = skillsOf(db, topic.id).filter((s) => isDue({ dueAt: s.due_at }, now)), needs = all.length ? needsOf(db, topic.id) : new Map<number, number[]>(), ids = new Set(all.map((s) => s.id as number));
  const covers = new Map(all.map((s) => [s.id as number, [...below(needs, s.id, 3).keys()].filter((id) => ids.has(id))]));
  const due = all.sort((a, b) => covers.get(b.id)!.length - covers.get(a.id)!.length || a.due_at.localeCompare(b.due_at));
  const lines = due.slice(0, 10).map((s) => {
    const last = db.get("SELECT q.prompt, c.created_at FROM checks c JOIN questions q ON q.id=c.question_id WHERE c.skill_id=? ORDER BY c.id DESC LIMIT 1", s.id);
    return `- skill ${s.id} "${s.title}", level ${s.level}${covers.get(s.id)!.length ? `, builds on ${covers.get(s.id)!.slice(0, 4).join(", ")}, also due` : ""}${last ? `; last asked ${day(last.created_at)}: "${clip(inert(last.prompt.replace(/\s+/g, " ")), 140)}"` : ""}`;
  });
  if (due.length > 10) lines.push(`- and ${due.length - 10} more after these. A question that needs two or three due skills together saves time: list them all in it.`);
  return lines.join("\n");
}

/** A large plan needs more questions to find the place to start. */
export function diagnosticLimits(db: Db, topic: Row): { min: number; max: number } {
  const n = skillsOf(db, topic.id).length;
  return n > 60 ? { min: 5, max: 12 } : n > WHOLE ? { min: 4, max: 9 } : { min: 3, max: 6 };
}
export function diagnosticStep(db: Db, topic: Row, session: Row): string {
  const n = db.get("SELECT count(DISTINCT question_id) n FROM checks WHERE session_id=? AND purpose='diagnostic'", session.id)!.n as number, { min, max } = diagnosticLimits(db, topic);
  if (n >= max - 1) return `${n} diagnostic answers so far. That is enough: call finish_diagnostic.`;
  if (n >= min) return `${n} diagnostic answers so far. Call finish_diagnostic as soon as you know where they stand.`;
  return `This is the diagnostic, ${n} answer${n === 1 ? "" : "s"} so far. No teaching, no verdicts.${probed(db, topic, session)}`;
}

/** Where in a long plan the diagnostic has looked, so that it doesn't stay in one corner. */
function probed(db: Db, topic: Row, session: Row): string {
  const units = unitsOf(db, topic.id);
  if (units.length < 4 || skillsOf(db, topic.id).length <= WHOLE) return "";
  const seen = Map.groupBy(db.all("SELECT s.unit_id, c.verdict FROM checks c JOIN skills s ON s.id=c.skill_id WHERE c.session_id=?", session.id), (c) => c.unit_id as number);
  if (!seen.size) return "";
  const lines = units.filter((u) => seen.has(u.id)).map((u) => `unit ${u.id} (${seen.get(u.id)!.filter((c) => c.verdict === "correct").length} of ${seen.get(u.id)!.length} right)`);
  return ` Asked so far: ${lines.join(", ")}. Ask about a unit that isn't in this list: further on after a right answer, further back after a weak one. If there is nothing further back, stay with what comes first and go on.`;
}

export function coverage(db: Db, topic: Row, session: Row) {
  const asked = new Set(db.all("SELECT DISTINCT skill_id FROM checks WHERE session_id=? AND purpose='assessment'", session.id).map((r) => r.skill_id));
  const scope = JSON.parse(session.scope ?? "null") as number[] | null;
  const skills = skillsOf(db, topic.id).filter((s) => !scope || scope.includes(s.id)), left = skills.filter((s) => !asked.has(s.id));
  const joined = db.all("SELECT skills FROM questions WHERE session_id=? AND purpose='assessment' AND state='graded'", session.id).some((q) => JSON.parse(q.skills).length > 1);
  return { left, joined, done: !left.length && (joined || skills.length < 2) };
}
export function assessmentStep(db: Db, topic: Row, session: Row): string {
  const c = coverage(db, topic, session);
  if (c.done) return "Every skill has been covered. Call finish_assessment.";
  return `Assessment: no feedback now. Still to cover: ${c.left.map((s) => `skill ${s.id} "${s.title}"`).join(", ") || "no single skill"}${c.joined ? "" : "; and one question that joins several skills"}.`;
}
