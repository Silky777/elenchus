// Fills an empty data folder with an example, to look at the pages without an account.
//   ELENCHUS_DATA=<empty folder> node test/live/example.ts
//   ELENCHUS_DATA=<same folder> ELENCHUS_PORT=4399 node server/main.ts
if (!process.env.ELENCHUS_DATA) throw new Error("Set ELENCHUS_DATA to an empty folder, so the example doesn't end up in your own data.");
const { App } = await import("../../server/app.ts");
const { openDb } = await import("../../server/db.ts");
const { Tutor } = await import("../../server/tutor/tutor.ts");
const { saveMap, saveOutline, saveUnit } = await import("../../server/tutor/plan.ts");
const { addNote } = await import("../../server/notes.ts");
const { addCard, rate } = await import("../../server/cards.ts");
const { addAddition } = await import("../../server/additions/additions.ts");
const { spend } = await import("../../server/progress.ts");
const { pasted, store } = await import("../../server/sources/library.ts");

const db = openDb(), tutor = new Tutor(new App(db));
if (db.get("SELECT 1 FROM topics")) throw new Error("There is something in this folder already.");
const day = 86_400_000, ago = (days: number, minutes = 0) => new Date(Date.now() - days * day + minutes * 60_000).toISOString();

const id = tutor.create({ title: "Bayesian statistics", goal: "Build and criticise my own models\n\n- read a paper and say what its prior does\n- know when *not* to trust a posterior", plan: true, hoursWeek: 6 });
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
SKILLS.forEach((titles, i) => saveUnit(db, id, units[i], { skills: titles.map((title) => ({ title, description: "Shown by a case the learner hasn't seen, with the reason in their own words.", steps: ["State it for the smallest case", "Say what changes when one number changes", "Find a case where it fails"] })) }, "agent"));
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
