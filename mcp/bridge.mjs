// The app's tools for an agent, as an MCP server on stdin/stdout. Claude, Codex and
// Antigravity all start it the same way. It holds no logic: every call goes to the
// running app, which knows from the token what this agent may do.
import { createInterface } from "node:readline";

const url = process.env.ELENCHUS_TOOLS_URL;
const token = process.env.ELENCHUS_TOOLS_TOKEN;
const reply = (id, body) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\n");

async function app(path, body) {
  const r = await fetch(url + path, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body ?? {}),
  });
  if (!r.ok) throw new Error(`The app answered ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

let open = 0, ended = false;
const leave = () => { if (ended && !open) process.exit(0); };

createInterface({ input: process.stdin }).on("line", async (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined || !m.method) return;
  open++;
  try {
    if (m.method === "initialize") {
      reply(m.id, { result: {
        protocolVersion: m.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "elenchus", version: "1.0.0" },
      } });
    } else if (m.method === "tools/list") {
      reply(m.id, { result: { tools: (await app("/agent/tools")).tools } });
    } else if (m.method === "tools/call") {
      const r = await app("/agent/call", { name: m.params?.name, args: m.params?.arguments ?? {} });
      reply(m.id, { result: { content: [{ type: "text", text: r.text }], isError: !!r.isError } });
    } else if (m.method === "ping") {
      reply(m.id, { result: {} });
    } else {
      reply(m.id, { error: { code: -32601, message: "Method not found" } });
    }
  } catch (e) {
    if (m.method === "tools/call") reply(m.id, { result: { content: [{ type: "text", text: String(e.message ?? e) }], isError: true } });
    else reply(m.id, { error: { code: -32603, message: String(e.message ?? e) } });
  } finally { open--; leave(); }
}).on("close", () => { ended = true; leave(); });
