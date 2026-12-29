// Talks to the real command line tools with your real accounts. It uses a little of each plan.
//   node test/live/providers.ts [claude] [codex] [antigravity] [omp]
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { dataFolder } from "../../server/config.ts";
import { listModels, PROVIDERS, readUsage, signedIn, startAgent, wireModel, type Account, type ProviderId } from "../../server/providers/index.ts";

const small: Record<ProviderId, [string, string]> = { claude: ["claude-haiku-5-5", "low"], codex: ["", "low"], antigravity: ["gemini-4-hydrogen", "low"], omp: ["anthropic/claude-haiku-5-5", "low"] };
const token = randomUUID();
const catalog = [{ name: "secret_number", description: "Returns the secret number for a colour.", inputSchema: { type: "object", properties: { colour: { type: "string" } }, required: ["colour"] } }];
let calls = 0;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  res.setHeader("content-type", "application/json");
  if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end("{}");
  if (req.url === "/agent/tools") return void res.end(JSON.stringify({ tools: catalog }));
  calls++;
  const { args } = JSON.parse(body);
  res.end(JSON.stringify({ text: args.colour === "teal" ? "4271" : "unknown colour" }));
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const asked = process.argv.slice(2) as ProviderId[];
for (const provider of asked.length ? asked : PROVIDERS) {
  const account: Account = { id: provider, provider, name: provider, home: null };
  console.log(`\n== ${provider}`);
  try {
    console.log("signed in:", await signedIn(account));
    const models = await listModels(account);
    console.log("models:", models.map((m) => `${m.id}[${m.efforts.join("/")}]${m.isDefault ? "*" : ""}`).join(", "));
    console.log("usage:", JSON.stringify(await readUsage(account).catch((e) => String(e))));
    const [m, e] = small[provider];
    const agent = await startAgent({
      account, ...wireModel(account, m, e), access: "tutor", cwd: dataFolder("run", "scratch"),
      system: "You are a test assistant called Zeno. Use your tools when asked. Answer in one short line.", tools: { url, token }, catalog,
    });
    calls = 0;
    for (const text of ["Use the secret_number tool with colour teal and tell me the number and your name.", "Without a tool: what is that number plus one? Also list the names of every tool you can call."]) {
      const t = Date.now();
      let first = 0;
      const seen: string[] = [];
      const r = await agent.turn({ text }, (ev) => {
        if (ev.type === "text" && !first) first = Date.now() - t;
        if (ev.type === "tool") seen.push(`${ev.name}:${ev.state}`);
        if (ev.type === "model") seen.push(`model=${ev.model}`);
      });
      console.log(JSON.stringify(r), "| first text", first, "ms, total", Date.now() - t, "ms |", seen.join(" "));
      if (!r.ok) break;
    }
    console.log("tool calls reaching the app:", calls);
    agent.close();
  } catch (e) { console.log("FAILED", e); }
}
server.close();
