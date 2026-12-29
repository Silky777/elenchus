import { agentEnv, JsonLines, run } from "./process.ts";
import { bridgeServer, detail, short } from "./claude.ts";
import { classify, type AgentEvent, type AgentOptions, type AgentProcess, type TurnResult } from "./types.ts";

const toml = (v: unknown) => JSON.stringify(v);
/** Parts of Codex that have no place in a lesson. */
const OFF = ["apps", "plugins", "multi_agent", "image_generation", "browser_use", "browser_use_external", "computer_use", "in_app_browser", "goals", "hooks", "tool_suggest"];

/** Servers from the user's own Codex settings stay out of the app's conversations. */
async function otherServers(exe: string, o: AgentOptions): Promise<string[]> {
  const r = await run(exe, ["mcp", "list", "--json", ...OFF.flatMap((f) => ["--disable", f])], { env: agentEnv(o.account), timeout: 15_000 });
  try { return (JSON.parse(r.out) as { name: string }[]).map((s) => s.name).filter((n) => /^[\w-]+$/.test(n)); } catch { return []; }
}

export async function startCodex(exe: string, o: AgentOptions): Promise<AgentProcess> {
  const server = bridgeServer(o);
  const config: string[] = [
    `mcp_servers.elenchus.command=${toml(server.command)}`,
    `mcp_servers.elenchus.args=${toml(server.args)}`,
    ...Object.entries(server.env).map(([k, v]) => `mcp_servers.elenchus.env.${k}=${toml(v)}`),
    "mcp_servers.elenchus.tool_timeout_sec=900",
    `mcp_servers.elenchus.default_tools_approval_mode="approve"`,
    `web_search=${o.access === "research" ? '"live"' : '"disabled"'}`,
    `approval_policy="never"`,
    `sandbox_mode=${o.access === "build" ? '"workspace-write"' : '"read-only"'}`,
  ];
  for (const name of await otherServers(exe, o)) config.push(`mcp_servers.${name}.enabled=false`);
  const off = o.access === "tutor" || o.access === "research" ? [...OFF, "shell_tool", "unified_exec"] : OFF;
  const args = ["app-server", ...config.flatMap((c) => ["-c", c]), ...off.flatMap((f) => ["--disable", f])];
  const io = new JsonLines(exe, args, o.cwd, agentEnv(o.account));

  let on: (e: AgentEvent) => void = () => {};
  let finish: ((r: TurnResult) => void) | null = null;
  let text = "", item = "", thread = "", turn = "", nextId = 10, stopping = false, last = "";
  const waiting = new Map<number, { done: (v: any) => void; fail: (e: Error) => void }>();
  const end = (r: TurnResult) => { const f = finish; finish = null; f?.(r); };
  const failed = (message: string) => end({ ok: false, kind: stopping ? "stopped" : classify(message), message, text: text.trim() });
  const call = (method: string, params: unknown) => new Promise<any>((done, fail) => {
    const id = nextId++;
    waiting.set(id, { done, fail });
    io.send({ id, method, params });
  });

  io.onMessage = (m) => {
    if (m.id !== undefined && !m.method) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.fail(new Error(m.error.message ?? "Codex rejected the request."));
      else w?.done(m.result);
      return;
    }
    if (m.id !== undefined) {
      // Nothing in a lesson or a sandboxed build needs a yes from the user.
      if (/requestApproval$/.test(m.method)) io.send({ id: m.id, result: { decision: "decline" } });
      else if (m.method === "mcpServer/elicitation/request")
        io.send({ id: m.id, result: { action: m.params?.serverName === "elenchus" ? "accept" : "decline", content: {} } });
      else io.send({ id: m.id, error: { code: -32601, message: "Not supported" } });
      return;
    }
    const p = m.params ?? {};
    if (p.threadId && thread && p.threadId !== thread) return;
    if (m.method === "item/agentMessage/delta") {
      if (p.itemId !== item) { item = p.itemId; if (text) { text += "\n\n"; on({ type: "text", delta: "\n\n" }); } }
      text += p.delta; on({ type: "text", delta: p.delta });
    } else if (m.method === "item/started" || m.method === "item/completed") {
      const i = p.item ?? {}, over = m.method === "item/completed";
      const state = !over ? "running" : i.status === "failed" || i.error ? "failed" : "done";
      if (i.type === "reasoning") on({ type: "status", text: "Thinking" });
      if (i.type === "mcpToolCall") on({ type: "tool", id: i.id, name: short(i.tool ?? ""), detail: detail(i.arguments), state });
      if (i.type === "webSearch") on({ type: "tool", id: i.id, name: "WebSearch", detail: String(i.query ?? ""), state });
      if (i.type === "commandExecution") on({ type: "tool", id: i.id, name: "Command", detail: detail({ command: i.command }), state });
      if (i.type === "fileChange") on({ type: "tool", id: i.id, name: "Edit", detail: (i.changes ?? []).map((c: any) => c.path).join(", ").slice(0, 120), state });
    } else if (m.method === "turn/started") turn = p.turn?.id ?? "";
    else if (m.method === "error" && !p.willRetry) last = p.error?.message ?? last;
    else if (m.method === "turn/completed") {
      if (p.turn?.status === "completed") end({ ok: true, text: text.trim() });
      else failed(p.turn?.error?.message ?? (last || (p.turn?.status === "interrupted" ? "Stopped." : "Codex stopped without an answer.")));
      stopping = false;
    }
  };
  io.onExit = (code, err) => {
    const message = err.trim() || `Codex ended (${code}).`;
    for (const w of waiting.values()) w.fail(new Error(message));
    waiting.clear();
    failed(message);
  };

  const ready = (async () => {
    await call("initialize", { clientInfo: { name: "elenchus", title: "Elenchus", version: "1.0.0" }, capabilities: {} });
    io.send({ method: "initialized" });
    const r = await call("thread/start", {
      cwd: o.cwd, ephemeral: true, model: o.model || null,
      approvalPolicy: "never", sandbox: o.access === "build" ? "workspace-write" : "read-only",
      ...(o.access === "tutor" || o.access === "research" ? { baseInstructions: o.system } : { developerInstructions: o.system }),
    });
    thread = r.thread.id;
    if (r.model) on({ type: "model", model: r.model });
  })();
  ready.catch(() => {});

  return {
    get alive() { return io.alive; },
    turn(input, listener) {
      on = listener; text = ""; item = ""; last = ""; stopping = false;
      return new Promise((done) => {
        finish = done;
        ready.then(() => call("turn/start", {
          threadId: thread, effort: o.effort || null,
          input: [{ type: "text", text: input.text, text_elements: [] }, ...(input.images ?? []).map((path) => ({ type: "localImage", path }))],
        })).catch((e) => failed(e.message));
      });
    },
    interrupt() {
      if (!finish) return;
      stopping = true;
      if (thread && turn) call("turn/interrupt", { threadId: thread, turnId: turn }).catch(() => {});
      const held = finish;
      setTimeout(() => { if (finish === held) io.kill(); }, 4000).unref();
    },
    close: () => io.close(),
  };
}

/** A short app-server conversation that only asks for facts. */
export async function askCodex(exe: string, env: NodeJS.ProcessEnv, method: string, params: unknown, cwd: string): Promise<any> {
  const io = new JsonLines(exe, ["app-server"], cwd, env);
  try {
    return await new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error("Codex took too long to answer.")), 30_000);
      io.onExit = (_, err) => { clearTimeout(timer); fail(new Error(err.trim() || "Codex ended early.")); };
      io.onMessage = (m) => {
        if (m.id === 1) { io.send({ method: "initialized" }); io.send({ id: 2, method, params }); }
        if (m.id === 2) { clearTimeout(timer); m.error ? fail(new Error(m.error.message)) : done(m.result); }
      };
      io.send({ id: 1, method: "initialize", params: { clientInfo: { name: "elenchus", title: "Elenchus", version: "1.0.0" }, capabilities: {} } });
    });
  } finally { io.onExit = () => {}; io.close(); }
}
