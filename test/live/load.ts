// How the app holds up in a project of years: a plan of 560 skills and thousands of answers, without any account.
//   node test/live/load.ts [answers]
import "../helpers.ts";
const { App } = await import("../../server/app.ts");
const { Db } = await import("../../server/db.ts");
const { Tutor } = await import("../../server/tutor/tutor.ts");
const { Planner } = await import("../../server/tutor/planner.ts");
const { topicRow, topicView } = await import("../../server/view.ts");
const { saveOutline, saveUnit } = await import("../../server/tutor/plan.ts");
const { brief, dueLines } = await import("../../server/tutor/brief.ts");

const answers = Number(process.argv[2] ?? 6000), db = new Db(":memory:"), app = new App(db), tutor = new Tutor(app), planner = new Planner(app, tutor);
const id = tutor.create({ title: "A long project", goal: "to master it", plan: true, hoursWeek: 10 }), topic = () => db.get("SELECT * FROM topics WHERE id=?", id)!;
const words = (n: number, k: number) => Array.from({ length: n }, (_, i) => ["reason", "limit", "field", "phase", "source", "proof", "because", "energy", "vector", "chance"][(i * 7 + k) % 10]).join(" ");
saveOutline(db, id, Array.from({ length: 14 }, (_, s) => ({ title: `Stage ${s}`, outcome: words(25, s), units: Array.from({ length: 6 }, (_, u) => ({ title: `Unit ${s}.${u} ${words(3, u)}`, aim: words(15, u) })) })), "learner");
for (const u of db.all("SELECT id FROM units WHERE topic_id=?", id)) saveUnit(db, id, u.id, { skills: Array.from({ length: 7 }, (_, i) => ({ title: `Derive ${u.id}.${i} ${words(4, i)}`, description: words(25, i), steps: Array.from({ length: 5 }, (_, k) => `Step ${u.id}.${i}.${k} ${words(9, k)}`) })) }, "learner");
const skills = db.all("SELECT id FROM skills WHERE topic_id=? ORDER BY id", id).map((s) => s.id as number);
const kinds = ["apply", "why", "predict", "recall", "edge_case", "teach_back"];
db.tx(() => {
  let session = 0;
  for (let i = 0; i < answers; i++) {
    const at = new Date(Date.now() - (answers - i) * 3 * 3600_000).toISOString(), skill = skills[Math.floor((i / answers) * skills.length * 0.8)];
    if (i % 20 === 0) session = db.insert("sessions", { topic_id: id, mode: "learn", state: "closed", started_at: at, ended_at: at, handoff: words(120, i) });
    const q = db.insert("questions", { topic_id: id, session_id: session, skills: `[${skill}]`, purpose: "learn", kind: kinds[i % 6], prompt: words(30, i), format: "text", state: "graded", created_at: at });
    db.insert("messages", { topic_id: id, session_id: session, role: "tutor", kind: "say", text: words(40, i), data: JSON.stringify({ questionId: q }), created_at: at });
    const m = db.insert("messages", { topic_id: id, session_id: session, role: "learner", kind: "answer", text: words(50, i), data: "{}", created_at: at });
    db.insert("checks", { topic_id: id, session_id: session, question_id: q, answer_id: m, skill_id: skill, verdict: i % 5 ? "correct" : "partial", kind: kinds[i % 6], purpose: "learn", quote: "because", aided: 0, open_book: 0, level_before: 3, level_after: 3, created_at: at });
    if (i % 3 === 0) db.update("skills", skill, { level: 4, held: 1, step: 3, due_at: new Date(Date.now() + ((i % 90) - 5) * 86400_000).toISOString() });
  }
  db.insert("sessions", { topic_id: id, mode: "learn", state: "open", started_at: new Date().toISOString() });
  db.update("topics", id, { plan_ok: 1, plan_state: "ready", focus_skill: skills[Math.floor(skills.length * 0.8)] });
});
const time = <T>(what: string, f: () => T, size: (r: T) => string) => { f(); const t = performance.now(); let r!: T; for (let i = 0; i < 5; i++) r = f(); console.log(`${what.padEnd(28)} ${((performance.now() - t) / 5).toFixed(1).padStart(7)} ms   ${size(r)}`); };
const chars = (s: string) => `${Math.round(s.length / 1000)}k characters`;
console.log(`${skills.length} skills, ${answers} answers`);
time("brief for a tutor", () => brief(db, topic(), db.get("SELECT * FROM sessions WHERE state='open' ORDER BY id DESC")!), chars);
time("due list", () => dueLines(db, topic()), chars);
time("topic for the page", () => JSON.stringify(topicView(app, tutor, planner, id)), chars);
time("line in the topic list", () => JSON.stringify(topicRow(app, tutor, planner, topic())), chars);
time("search in conversations", () => JSON.stringify(tutor.tools.search_conversations({} as never, { words: "energy proof" }, topic())), chars);
