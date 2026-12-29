// Plays a learner against the real tutor through the running app's API.
export {};
//   node test/live/lesson.ts <port> <account> [model] [effort] [topic]
const [port, accountId, model = "", effort = "", title = "Bayes' theorem"] = process.argv.slice(2);
const base = `http://127.0.0.1:${port}`;
const api = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", "x-elenchus": "1" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json() as any;
  if (!r.ok) throw new Error(j.error);
  return j;
};
const answers = (process.env.ANSWERS ?? "I think it is about updating a probability when you learn something new.|If the test is positive it is 99% sure that you have it, because the test is 99% accurate.|I don't know that one.|Hmm, among 1000 people only 1 has it, but about 10 of the healthy ones test positive too. So it's more like 1 in 11.").split("|");
const { id } = await api("POST", "/api/topics", { title, goal: process.env.GOAL ?? "understand it well enough to explain medical tests to a friend", choice: { accountId, model, effort } });
let seen = 0;
const turn = async () => {
  const t = Date.now();
  let v: any;
  do { await new Promise((r) => setTimeout(r, 300)); v = await api("GET", `/api/topics/${id}`); } while (v.busy);
  for (const m of v.messages.filter((m: any) => m.id > seen)) {
    seen = m.id;
    console.log(`\n${m.role.toUpperCase()}${m.role === "tutor" ? ` (${((Date.now() - t) / 1000).toFixed(1)}s, ${m.data.model})` : ""}: ${m.text}`);
    if (m.role === "tutor") {
      console.log("  steps:", m.data.steps.map((s: any) => `${s.name}${s.state === "failed" ? "!" : ""}`).join(" → "));
      for (const c of m.data.cards) console.log("  card:", JSON.stringify(c).slice(0, 300));
      if (m.question) console.log(`  [${m.question.purpose}/${m.question.kind}${m.question.aided ? "/aided" : ""}] ${m.question.prompt}`);
    }
  }
  return v;
};
let v = await turn();
for (const text of answers) {
  if (v.problem) break;
  await api("POST", `/api/topics/${id}/act`, ["stuck", "tell", "harder", "easier", "skip_diagnostic"].includes(text) ? { type: text } : text.startsWith("finish:") ? { type: "finish", text: text.slice(7) } : { type: "answer", text, confidence: "fairly sure" });
  v = await turn();
}
console.log("\nMAP", v.skillList.map((s: any) => `${s.title}: ${s.level}${s.id === v.focus ? "*" : ""} (${s.needs.join(", ")})`).join("\n    "));
console.log("topic id", id, "mode", v.mode);
