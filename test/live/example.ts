// Fills an empty data folder with an example, to look at the pages without an account.
//   ELENCHUS_DATA=<empty folder> node test/live/example.ts
//   ELENCHUS_DATA=<same folder> ELENCHUS_PORT=4399 node server/main.ts
if (!process.env.ELENCHUS_DATA) throw new Error("Set ELENCHUS_DATA to an empty folder, so the example doesn't end up in your own data.");
const { App } = await import("../../server/app.ts");
const { openDb } = await import("../../server/db.ts");
const { Tutor } = await import("../../server/tutor/tutor.ts");
const { saveMap, saveOutline, saveUnit, setFacts } = await import("../../server/tutor/plan.ts");
const { addNote } = await import("../../server/notes.ts");
const { addCard, rate } = await import("../../server/cards.ts");
const { addAddition } = await import("../../server/additions/additions.ts");
const { spend } = await import("../../server/progress.ts");
const { copySource, fromFile, pasted, store } = await import("../../server/sources/library.ts");
const { addMark } = await import("../../server/sources/books.ts");
const { book, makePdf } = await import("../zip.ts");
const { propose } = await import("../../server/tutor/review.ts");

const db = openDb(), tutor = new Tutor(new App(db));
if (db.get("SELECT 1 FROM topics")) throw new Error("There is something in this folder already.");
const day = 86_400_000, ago = (days: number, minutes = 0) => new Date(Date.now() - days * day + minutes * 60_000).toISOString();

const id = tutor.create({ title: "Bayesian statistics", goal: "Build and criticise my own models\n\n- read a paper and say what its prior does\n- know when *not* to trust a posterior", plan: true, hoursWeek: 6, until: new Date(Date.now() + 90 * day).toISOString().slice(0, 10) });
saveOutline(db, id, [
  { title: "Uncertainty as probability", outcome: "Turn a story into a model with one unknown", units: [{ title: "Counting and conditioning", aim: "From outcomes to odds" }, { title: "Priors and evidence", aim: "What data can and can't change" }] },
  { title: "Models with several unknowns", outcome: "Build a hierarchical model and defend it", units: [{ title: "Joint distributions", aim: "Marginals, slices and shape" }, { title: "Partial pooling", aim: "Groups that inform each other" }] },
  { title: "Computation and criticism", outcome: "Sample, check and compare models", units: [{ title: "Markov chains", aim: "Why wandering finds the posterior" }, { title: "Posterior checks", aim: "Finding out where a model lies" }] },
], "agent");
const units = db.all("SELECT id FROM units WHERE topic_id=? ORDER BY id", id).map((u) => u.id as number);
const SKILLS = [
  ["Count outcomes without listing them", "Turn a story into a sample space", "Update odds with a likelihood ratio", "Judge independence from a story"],
  ["Explain what a prior does", "Find where a prior stops mattering", "Derive the Beta-Binomial update"],
  ["Read a joint density", "Marginalise a nuisance parameter"], ["Say when to pool", "Derive the shrinkage factor"], ["Show why detailed balance is enough"], ["Design a posterior predictive check"],
];
const NEEDS: Record<string, string[]> = { "Turn a story into a sample space": [SKILLS[0][0]], "Update odds with a likelihood ratio": [SKILLS[0][1]], "Judge independence from a story": [SKILLS[0][1]], "Explain what a prior does": [SKILLS[0][2]], "Find where a prior stops mattering": [SKILLS[1][0]], "Derive the Beta-Binomial update": [SKILLS[0][2], SKILLS[1][0]], "Read a joint density": [SKILLS[0][3]], "Marginalise a nuisance parameter": [SKILLS[2][0]], "Say when to pool": [SKILLS[2][1], SKILLS[1][1]], "Derive the shrinkage factor": [SKILLS[3][0]] };
SKILLS.forEach((titles, i) => saveUnit(db, id, units[i], { skills: titles.map((title) => ({ title, needs: NEEDS[title] ?? [], description: "Shown by a case the learner hasn't seen, with the reason in their own words.", steps: ["State it for the smallest case", "Say what changes when one number changes", "Find a case where it fails"] })) }, "agent"));
const skills = db.all("SELECT id FROM skills WHERE topic_id=? ORDER BY id", id).map((s) => s.id as number);
db.run("UPDATE topics SET plan_ok=1, plan_state='ready', focus_skill=? WHERE id=?", skills[2], id);

const session = db.get("SELECT id FROM sessions WHERE topic_id=?", id)!.id as number;
db.update("sessions", session, { mode: "learn", state: "closed", started_at: ago(40), ended_at: ago(40, 45), handoff: "Counted dice outcomes well. Mixes up **P(A|B)** and P(B|A) when the story is told backwards." });
let current = session, last = 0;
const turn = (days: number, skill: number, kind: string, prompt: string, answer: string, verdict: string, level: [number, number], say = "", more: object = {}) => {
  const at = ago(days), q = db.insert("questions", { topic_id: id, session_id: current, skills: JSON.stringify([skills[skill]]), purpose: "learn", kind, prompt, state: "graded", created_at: at });
  db.insert("messages", { topic_id: id, session_id: current, role: "tutor", kind: "say", text: say, data: JSON.stringify({ questionId: q, provider: "claude", account: "Claude", model: "", ...more }), created_at: at });
  const m = db.insert("messages", { topic_id: id, session_id: current, role: "learner", kind: "answer", text: answer, data: JSON.stringify({ questionId: q, confidence: verdict === "correct" ? "certain" : "guess" }), created_at: at });
  db.insert("checks", { topic_id: id, session_id: current, question_id: q, answer_id: m, skill_id: skills[skill], verdict, kind, purpose: days > 20 ? "learn" : "review", quote: answer.slice(0, 20), aided: 0, open_book: 0, level_before: level[0], level_after: level[1], created_at: at });
  db.update("skills", skills[skill], { level: level[1], held: level[1] >= 4 ? 1 : 0, step: 2, due_at: level[1] >= 3 ? new Date(Date.now() + (skill * 3 - 2) * day).toISOString() : null });
  last = q;
};
for (let d = 40; d > 1; d -= 2) turn(d, Math.floor((40 - d) / 9), ["apply", "why", "predict", "edge_case"][d % 4], `How many ways are there to seat ${d} guests at a round table?`, `(${d} - 1)! because turning the table changes nothing.`, d % 5 ? "correct" : "partial", [Math.min(3, Math.floor((40 - d) / 8)), Math.min(4, 1 + Math.floor((40 - d) / 8))]);
db.update("sessions", session, { ended_at: ago(2, 40) });
current = db.insert("sessions", { topic_id: id, mode: "learn", state: "open", started_at: ago(0, -20), minutes: 45 });
turn(0, 2, "predict", "A test catches 9 of 10 sick people and is wrong for 1 of 20 healthy ones. One in a hundred is sick.\n\n**What does a positive test do to the odds?** Write it as a product.", "The odds start at $1:99$. A positive test is $\\frac{0.9}{0.05} = 18$ times as likely for a sick person, so\n\n$$\\frac{1}{99} \\cdot 18 = \\frac{18}{99} \\approx 0.18$$\n\nSo it is ==still more likely that they are healthy==, see [[Odds form]].", "correct", [2, 3], "Take the test itself as the evidence. Nothing else is known about the person.");
turn(0, 2, "edge_case", "When would the same test leave the odds exactly where they were?", "- if it is positive for *both* groups equally often\n- so the likelihood ratio is 1\n\n```python\ndef update(odds, sick, healthy):\n    return odds * sick / healthy  # 1 when they are equal\n```", "correct", [3, 4], "Good to have it as a product. Now look at the ratio alone.\n\n> [!note] Two directions\n> $P(+ \\mid sick)$ and $P(sick \\mid +)$ are different questions.\n\n| | positive | negative |\n|---|--:|--:|\n| sick | 9 | 1 |\n| healthy | 50 | 940 |\n\n```mermaid\nflowchart LR\n  A[Prior odds] --> B{Evidence}\n  B -->|ratio above 1| C[Odds grow]\n  B -->|ratio below 1| D[Odds shrink]\n```");
const q = db.insert("questions", { topic_id: id, session_id: current, skills: JSON.stringify([skills[2]]), purpose: "learn", kind: "teach_back", prompt: "Explain to someone who has never seen a formula why **two** positive tests can say much more than one, and when they don't.", state: "open", created_at: ago(0, -2), step_id: db.get("SELECT id FROM steps WHERE skill_id=? ORDER BY position LIMIT 1 OFFSET 2", skills[2])!.id });
db.insert("messages", { topic_id: id, session_id: current, role: "tutor", kind: "say", text: "You used the ratio once. The next step is to use it twice.", data: JSON.stringify({ questionId: q, provider: "claude", account: "Claude", model: "", cards: [{ type: "cards", cards: [{ front: "Odds after evidence", back: "Prior odds times likelihood ratio" }] }] }), created_at: ago(0, -2) });
db.run("UPDATE questions SET created_at=? WHERE id=?", ago(0, -4), last);

// Material: a book in chapters, a PDF, what is marked in them, and a book the tutor would like to have.
const chapter = (h: string, ...p: string[]) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title/></head><body><h1>${h}</h1>${p.map((x) => (x.startsWith("## ") ? `<h2>${x.slice(3)}</h2>` : `<p>${x}</p>`)).join("")}</body></html>`;
const long = (n: number) => Array.from({ length: n }, (_, i) => `Case ${i + 1}. Someone tells you that a coin came up heads ${i + 3} times in a row and asks what comes next. Before you answer, say what you believed about the coin, because the run alone doesn't tell you.`);
const chance = await fromFile("chance.epub", book({
  "OEBPS/text/one.xhtml": chapter("1 Counting", "Two dice fall in <em>thirty-six</em> ways, since each of six goes with each of six. Seven comes up in six of them, more often than any other sum.", "## Order", "Whether order matters is a decision about the story, not about the dice. Once it is made, it has to be kept to the end.", ...long(14)),
  "OEBPS/text/two b.xhtml": chapter("2 Independence", "A coin has no memory of its last throw. A person who watches it has one, and that is where most mistakes begin.", "## Evidence", "Two pieces of evidence count twice only if the second could have come out differently once you know the first.", ...long(10)),
}));
const paper = await fromFile("base-rates.pdf", makePdf([
  ["Base rates and the second test", "", "A test that is right nine times out of ten sounds convincing.", "How convincing it is depends on how rare the illness is.", "", "1. The first test", "", "Out of a thousand people ten are ill. The test finds nine of them.", "It also reports fifty of the healthy ones."],
  ["2. The second test", "", "A second test helps as much as the first only if its errors", "have nothing to do with the errors of the first.", "", "If both react to the same harmless protein, the second test", "repeats what the first has said."],
  ["3. What to ask", "", "Ask which people were tested, and why they came."],
]));
const read = store(db, id, chance, { addedBy: "learner" }), pdf = store(db, id, paper, { why: "Short, and exactly on two tests in a row", addedBy: "agent" });
const from = (s: number) => db.get("SELECT * FROM sources WHERE id=?", s)!, at = (s: number, name: RegExp) => (JSON.parse(from(s).outline) as { anchor: string; heading: string }[]).find((o) => name.test(o.heading))?.anchor ?? "";
addMark(db, from(read), { anchor: at(read, /Counting/), quote: "Seven comes up in six of them", colour: "yellow", by: "learner" });
addMark(db, from(read), { anchor: at(read, /Order/), quote: "a decision about the story, not about the dice", colour: "green", note: "So I have to **write it down** first.", by: "learner" });
addMark(db, from(read), { anchor: at(read, /Order/), quote: "it has to be kept to the end", note: "Look for the place where you dropped it in yesterday's third answer.", by: "tutor" });
addMark(db, from(pdf), { anchor: "p1", quote: "It also reports fifty of the healthy ones.", colour: "blue", note: "This number decides it.", by: "learner" });
db.update("units", units[1], { reading: JSON.stringify([{ source: read, section: at(read, /Evidence/), what: "Independence, the part on evidence", why: "It says when two tests count twice" }, { what: "Any chapter on conjugate priors", why: "For the derivation in the last skill" }]) });
db.insert("readings", { topic_id: id, source_id: pdf, anchor: "p2", heading: "Page 2", purpose: "Find out **when** a second test adds nothing.", state: "assigned", created_at: ago(0, -2) });
db.insert("wants", { topic_id: id, title: "Doing Bayesian Data Analysis", author: "John K. Kruschke", edition: "2nd edition", why: "Its chapters on hierarchical models go at your pace and have exercises I can build on.", created_at: ago(1), updated_at: ago(1) });

// Chats beside the lessons.
const say = (chat: number, role: string, kind: string, text: string, data: object = {}, minutes = -30) => { const s = db.get("SELECT id FROM sessions WHERE chat_id=?", chat)!.id; db.insert("messages", { topic_id: id, session_id: s, role, kind, text, data: JSON.stringify(data), created_at: ago(0, minutes) }); };
const aside = tutor.open(id, { kind: "talk", title: "Is a p-value a likelihood?" }), teach = tutor.open(id, { kind: "teach", skill: skills[2] });
say(aside, "learner", "answer", "Is a p-value the same as the likelihood of the hypothesis?");
say(aside, "tutor", "say", "Before I say anything: what would you have to *assume* to work out a p-value at all?", { provider: "codex", account: "Codex", model: "", auto: true, why: "Answers here are plainly right or wrong" });
say(teach, "tutor", "say", "Hi, I have a test result in my hand and I'm scared. It says positive. So I have it, right?", { provider: "claude", account: "Claude", model: "", auto: true, why: "Here a wrong answer can look right" });

// The plan as a whole, questioned: one change was made, one declined, one waits.
const talk = tutor.open(id, { kind: "plan" }), by = { provider: "claude", account: "Claude", model: "", auto: true, why: "It answers for the whole plan" };
const proposal = (p: Parameters<typeof propose>[3], state = "open") => { const card = propose(db, db.get("SELECT * FROM topics WHERE id=?", id)!, talk, p); db.run("UPDATE plan_changes SET state=? WHERE id=?", state, card.id); return card; };
say(talk, "learner", "ask", "Why does computation come last? In the course I looked at, sampling is in week two.", {}, -28);
say(talk, "tutor", "say", "Because **Posterior checks** asks you to judge a sampler's result, and that takes a posterior you have worked out by hand first. The course you mean can start earlier since it treats the sampler as a black box.\n\nThe price is that you see no real data for about six weeks. That is the weakest point of this order.", { ...by, cards: [proposal({ title: "A first look at sampling early on", why: "You would meet real data in the second week, before you know why sampling works.", hours: 4, changes: [{ do: "add_unit", after: units[0], title: "A sampler as a black box", aim: "Run one on real data and say what comes out, without yet asking why" }] }, "made")] }, -27);
say(talk, "learner", "ask", "And what could I leave out?", {}, -20);
say(talk, "tutor", "say", "Less than one would hope. Two places are open to argument.", { ...by, cards: [proposal({ title: "Leave out the shrinkage by hand", why: "You can use partial pooling without deriving its factor. You would then have to take it on trust.", hours: -3, changes: [{ do: "rework_unit", unit: units[3], how: "Leave out the derivation of the shrinkage factor, and keep when to pool and when not to" }] }, "declined"), proposal({ title: "Merge the joint densities into pooling", why: "It saves a week. What a joint density looks like would then be met only where it is needed.", hours: -6, changes: [{ do: "remove_unit", unit: units[2] }, { do: "change_unit", unit: units[3], title: "Several unknowns and partial pooling", aim: "Joint densities where they are needed, and groups that inform each other" }] })] }, -19);

// A plan that begins with questions.
const asks = tutor.create({ title: "Build a wooden sailing boat", goal: "A dinghy of about four metres that I trust with my children in it", plan: true });
db.run("UPDATE topics SET plan_state='asking', plan=? WHERE id=?", JSON.stringify({ asking: "thorough", rounds: 1, questions: [
  { question: "What have you built out of wood so far?", kind: "one", options: ["Nothing yet", "Shelves and boxes", "Furniture with real joints", "Something with curved planks"], why: "It decides where the plan begins" },
  { question: "What do you have to work with?", kind: "many", options: ["Hand tools", "A band saw", "A planer", "Room for a hull of four metres", "Someone who can help lift"] },
  { question: "How sure are you with lofting, that is drawing a hull in full size from a table of offsets?", kind: "scale", options: [], low: "never heard of it", high: "done it" },
  { question: "A plank is 18 mm thick and has to follow a curve with a radius of 60 cm. What would you do, and what could go wrong?", kind: "text", options: [], why: "A small task that shows where you stand" },
] }), asks);

// "Teach me this textbook": a plan that goes through a book, and says what it leaves out.
const whole = tutor.create({ title: "Chance & Reason", goal: "Teach me this textbook", plan: true, target: 5 }), own = copySource(db, read, whole);
const first = at(own, /Counting/), second = at(own, /Independence/), cover = at(own, /Cover/);
saveOutline(db, whole, [{ title: "The whole book", outcome: "Explains to a friend why a coin has no memory, and what a second piece of evidence is worth", units: [
  { title: "Counting what can happen", aim: "From a story to the cases in it", covers: [{ source: own, section: first, title: "1 Counting" }] },
  { title: "What doesn't depend on what", aim: "When two things count twice", covers: [{ source: own, section: second, title: "2 Independence" }] },
] }], "agent");
db.all("SELECT id FROM units WHERE topic_id=? ORDER BY id", whole).forEach((u, i) => saveUnit(db, whole, u.id, {
  skills: [{ title: i ? "Tell independent evidence from repeated evidence" : "Count the cases of a story", description: "For a story they haven't seen, with the reason.", steps: ["Say what the cases are", "Decide whether order matters", "Work out the first exercise of the chapter"] }],
  reading: [{ source: own, section: i ? second : first, what: i ? "Chapter 2" : "Chapter 1, up to the first exercise", why: "After you have tried the opening question by yourself" }],
}, "agent"));
setFacts(db, whole, { summary: "The book is short and builds straight up, so the plan keeps its order. Each chapter begins with a question that you try before you read.", hours: 9, basis: "The length of its two chapters and their exercises", books: [own], leftOut: cover ? [{ source: own, section: cover, title: "Cover", why: "There is only a picture on it." }] : [], checked: true });
db.run("UPDATE topics SET plan_state='ready' WHERE id=?", whole);

const two = tutor.create({ title: "Spanish for a year in Valencia", goal: "Hold my own at a dinner table" });
saveMap(db, two, [{ title: "Past tenses", later: false, skills: [{ title: "Choose between imperfect and preterite" }, { title: "Tell a story in order" }] }] as Parameters<typeof saveMap>[2]);
db.run("UPDATE sessions SET mode='learn', state='closed', ended_at=? WHERE topic_id=?", ago(3), two);
db.run("UPDATE topics SET touched_at=? WHERE id=?", ago(3), two);

const source = store(db, two, await pasted("A dinner in Ruzafa", "# The table\n\nLlegamos tarde y ya **estaban** comiendo. Nadie se levantó, pero nos hicieron sitio.\n\n## The story\n\nMi abuela contaba siempre la misma historia: una noche, cuando era joven, perdió el último tren y volvió andando.\n\n| imperfect | preterite |\n|---|---|\n| contaba | perdió |\n| era | volvió |"), { why: "Both tenses in one short scene", addedBy: "learner" });
addNote(db, two, { title: "Imperfect or preterite", text: "The **imperfect** paints the background, the ==preterite== moves the story. #grammar/tenses\n\n> [!example] From the dinner\n> *Contaba* (she used to tell) against *perdió* (she missed).\n\n- [x] read the story\n- [ ] write my own, with [[Words for food]]\n\nFootnote test.[^1]\n\n[^1]: The background can also move, slowly.\n\nestaba comiendo :: was eating\nperdió el tren ::: missed the train" });
addNote(db, two, { title: "Words for food", text: "| word | meaning |\n|---|---|\n| *la cuchara* | spoon |\n| *el mantel* | tablecloth |\n\nGoes with [[Imperfect or preterite]]. #vocabulary" });
addNote(db, two, { quote: "perdió el último tren y volvió andando", sourceId: source, anchor: "", text: "Two **finished** steps, so preterite both times." });
addNote(db, id, { title: "Odds form", text: "Posterior odds = prior odds × likelihood ratio.\n\n$$\\frac{P(H \\mid E)}{P(\\neg H \\mid E)} = \\frac{P(H)}{P(\\neg H)} \\cdot \\frac{P(E \\mid H)}{P(E \\mid \\neg H)}$$" });
for (const [front, back] of [["la cuchara", "spoon"], ["What does the imperfect **do** in a story?", "It paints the background"], ["$e^{i\\pi}$", "$-1$"]]) addCard(db, two, { front, back });
rate(db, db.get("SELECT id FROM cards WHERE topic_id=? ORDER BY id DESC LIMIT 1", two)!.id, 3, new Date(Date.now() - 5 * day));

for (let d = 150; d >= 0; d--) if ((d * 7) % 5 > 1) for (let k = 0; k < 2 + ((d * 13) % 17); k++) spend(db, d % 3 ? id : two, 150, new Date(Date.now() - d * day));
addAddition(db, { kind: "command", name: "Counterexample", description: "Asks for a case that breaks my answer", body: "Before you go on, ask me for a counterexample to what I just said.", settings: { when: "question" } });
addAddition(db, { kind: "look", name: "Serif reading", description: "Notes and lessons in a serif typeface", body: ":root { --read: Georgia, serif; }" });
addAddition(db, {
  kind: "tool", name: "Dice", description: "Throws two dice as often as you like and shows how often each sum comes up", settings: { place: "beside" },
  body: `<div style="display:flex;gap:8px"><button id="go">Throw 100 times</button><button id="keep">Keep in the notebook</button></div><canvas id="c" width="560" height="200" style="width:100%"></canvas><p id="n"></p>
<script>
const counts = Array(13).fill(0); let n = 0;
const draw = () => {
  const c = document.getElementById("c").getContext("2d"), style = getComputedStyle(document.documentElement);
  c.clearRect(0, 0, 560, 200); const top = Math.max(1, ...counts);
  for (let i = 2; i <= 12; i++) { c.fillStyle = style.getPropertyValue("--purple"); c.fillRect((i - 2) * 50 + 6, 175 - counts[i] / top * 165, 38, counts[i] / top * 165); c.fillStyle = style.getPropertyValue("--txt"); c.fillText(i, (i - 2) * 50 + 20, 192); }
  document.getElementById("n").textContent = n + " throws";
};
document.getElementById("go").onclick = () => { for (let i = 0; i < 100; i++) counts[2 + Math.floor(Math.random() * 6) + Math.floor(Math.random() * 6)]++; n += 100; draw(); elenchus.keep({ counts, n }); };
document.getElementById("keep").onclick = () => elenchus.note("Two dice", n + " throws, 7 came up " + counts[7] + " times");
(async () => { const s = await elenchus.ready; if (s.kept) { s.kept.counts.forEach((x, i) => counts[i] = x); n = s.kept.n; } draw(); })();
</script>`,
});
console.log("Filled.");
process.exit(0);
export {};
