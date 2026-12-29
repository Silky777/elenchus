import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { dataFolder } from "../config.ts";
import { agentEnv, JsonLines } from "./process.ts";
import { bridgeServer, detail, short } from "./claude.ts";
import { classify, type AgentEvent, type AgentOptions, type AgentProcess, type TurnResult } from "./types.ts";

/**
 * Two ways in. Its print mode obeys deny rules without exception, so everything that reads strangers'
 * text runs there. Only a build uses the Agent Client Protocol, because it may edit files in its folder.
 * There it asks before leaving that folder, except for the temp folder, which it treats as its own.
 */
export const startAntigravity = (exe: string, o: AgentOptions): AgentProcess => (o.access === "build" ? overProtocol(exe, o) : inPrintMode(exe, o));

function inPrintMode(exe: string, o: AgentOptions): AgentProcess {
  // Each conversation gets a folder of its own. The tools come from a plugin in it, the only kind this mode finds.
  const home = dataFolder("run", `agy-${o.tools.token.slice(0, 12)}`), plugin = join(home, ".agents", "plugins", "elenchus");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ name: "elenchus" }));
  writeFileSync(join(plugin, "mcp_config.json"), JSON.stringify({ mcpServers: { elenchus: bridgeServer(o) } }));
  const path = (p: string) => p.replaceAll("\\", "/");
  const settings = {
    agentMode: "", toolPermission: "proceed-in-sandbox",
    permissions: { allow: ["mcp(elenchus_elenchus/*)", `read_file(${path(home)})`, ...(o.access === "read" ? [`read_file(${path(o.cwd)})`] : [])], deny: ["write_file(*)", "command(*)"] },
  };
  const io = new JsonLines(exe, [
    ...(o.model ? ["--model", o.model] : []), "--output-format", "stream-json", "--no-server", "--settings", JSON.stringify(settings), "--sandbox", "--input-format", "stream-json", "-p", "",
  ], home, agentEnv(o.account));

  let on: (e: AgentEvent) => void = () => {};
  let finish: ((r: TurnResult) => void) | null = null;
  let text = "", last = -1, stopping = false, first = true, refusals = 0;
  const names = new Map<number, { name: string; detail: string }>();
  const end = (r: TurnResult) => { const f = finish; finish = null; f?.(r); };
  const failed = (why: string) => end({ ok: false, kind: stopping ? "stopped" : classify(why), message: why, text: text.trim() });
  const send = (content: string) => io.send({ event: "user", message: { role: "user", content } });

  io.onMessage = (m) => {
    if (m.event === "init" && m.init?.model) on({ type: "model", model: m.init.model });
    if (m.event === "step_update") {
      const s = m.step_update;
      if (s.step_type === "agent_response") {
        if (!s.text_delta) return;
        if (last !== s.step_index && text) { text += "\n\n"; on({ type: "text", delta: "\n\n" }); }
        last = s.step_index;
        text += s.text_delta; on({ type: "text", delta: s.text_delta });
      } else if (s.step_type === "tool" || s.step_type === "subagent") {
        const info = s.tool_info ?? {}, given = info.parameters ?? {}, known = names.get(s.step_index);
        // Calls to the app's tools come wrapped in a call of its own.
        const mine = given.ToolName ?? given.tool_name;
        const name = mine ?? known?.name ?? label({ kind: KIND[s.tool_name ?? info.name] ?? "", title: s.tool_name ?? info.name });
        const what = detail(mine ? args(given.Arguments ?? given.arguments) : given) || known?.detail || "";
        names.set(s.step_index, { name, detail: what });
        // It reads the descriptions of the tools as files. That says nothing to anyone.
        if (name === "Read" && !(o.access === "read" && what)) { on({ type: "status", text: "Working" }); return; }
        const state = s.state === "FAILED" || s.state === "ERROR" ? "failed" : !s.state || s.state === "ACTIVE" ? "running" : "done";
        on({ type: "tool", id: String(s.step_index), name: short(String(name)), detail: what, state });
      }
    } else if (m.event === "result") {
      const r = m.result ?? {};
      // A request it isn't allowed ends the turn on the spot, so it is told to go on without.
      if (r.denied_actions?.length && !text.trim() && !stopping && ++refusals < 3) return send("<app>\nThat was refused: you only have the app's tools here. Don't ask again. Go on with your turn.\n</app>");
      if (r.status === "SUCCESS") end({ ok: true, text: text.trim() || String(r.response ?? "") });
      else failed(String(r.error?.message ?? r.error ?? r.status ?? "Antigravity stopped without an answer."));
    }
  };
  io.onExit = (code, err) => {
    rmSync(home, { recursive: true, force: true });
    failed(stopping ? "Stopped." : err.trim() || `Antigravity ended (${code}).`);
  };

  return {
    get alive() { return io.alive; },
    turn(input, listener) {
      on = listener; text = ""; last = -1; stopping = false; refusals = 0;
      return new Promise((done) => {
        finish = done;
        if (!io.alive) return failed("Antigravity is no longer running.");
        // This mode takes no pictures, but it can look at one that lies in its folder.
        const pictures = (input.images ?? []).map((from) => { const to = join(home, basename(from)); copyFileSync(from, to); return path(to); });
        const seen = pictures.length ? `\n\nThe attached pictures are these files. Look at each with read_file:\n${pictures.join("\n")}` : "";
        // It has no place for a system prompt either, so the instructions open the conversation.
        // Nor would it know the tools without reading a file for each, which takes a round trip every time.
        const tools = `# How to call your tools\n\nUse call_mcp_tool with ServerName "elenchus_elenchus", ToolName and Arguments. These are all of them, complete with their arguments, so call them directly and don't look up their descriptions:\n\n${o.catalog.map((t) => JSON.stringify(t)).join("\n")}`;
        send((first ? `<instructions>\n${o.system}\n\n${tools}\n</instructions>\n\n` : "") + input.text + seen);
        first = false;
      });
    },
    // It can't be interrupted. The next turn starts a new conversation from the brief.
    interrupt() { if (finish) { stopping = true; io.kill(); } },
    close: () => io.close(),
  };
}
const KIND: Record<string, string> = { read_file: "read", list_dir: "read", search_web: "search", read_url: "fetch", run_command: "execute", write_file: "edit", edit_file: "edit" };
const args = (v: unknown) => { if (typeof v !== "string") return v; try { return JSON.parse(v); } catch { return {}; } };

function overProtocol(exe: string, o: AgentOptions): AgentProcess {
  const io = new JsonLines(exe, [...(o.model ? ["--model", o.model] : []), "--no-server", "--mode", "accept-edits", "--sandbox", "acp"], o.cwd, agentEnv(o.account));

  let on: (e: AgentEvent) => void = () => {};
  let finish: ((r: TurnResult) => void) | null = null;
  let text = "", message = "", session = "", nextId = 1, stopping = false, first = true;
  const waiting = new Map<number, { done: (v: any) => void; fail: (e: Error) => void }>();
  const tools = new Map<string, { name: string; detail: string }>();
  const end = (r: TurnResult) => { const f = finish; finish = null; f?.(r); };
  const failed = (why: string) => end({ ok: false, kind: stopping ? "stopped" : classify(why), message: why, text: text.trim() });
  const call = (method: string, params: unknown) => new Promise<any>((done, fail) => {
    const id = nextId++;
    waiting.set(id, { done, fail });
    io.send({ jsonrpc: "2.0", id, method, params });
  });

  /** Which of the app's tools a call is, if any. Antigravity wraps them in a call of its own. */
  const own = (c: any): string => {
    const raw = c?.rawInput ?? {};
    if (raw.ServerName) return raw.ServerName === "elenchus" ? String(raw.ToolName ?? "") : "";
    const m = /^(?:mcp[_(]+)?elenchus[_/.]+([\w]+)/.exec(String(c?.name ?? c?.title ?? ""));
    return m ? m[1] : "";
  };
  const show = (u: any) => {
    const id = String(u.toolCallId ?? ""), known = tools.get(id);
    const mine = own(u);
    const name = mine || known?.name || label(u);
    const what = detail(mine ? u.rawInput?.Arguments : u.rawInput) || known?.detail || "";
    tools.set(id, { name, detail: what });
    const state = u.status === "completed" ? "done" : u.status === "failed" ? "failed" : "running";
    on({ type: "tool", id, name: short(name), detail: what, state });
  };

  io.onMessage = (m) => {
    if (m.id !== undefined && !m.method) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.fail(new Error(String(m.error.data?.details || m.error.message || "Antigravity rejected the request.")));
      else w?.done(m.result);
      return;
    }
    const p = m.params ?? {};
    if (m.id !== undefined) {
      if (m.method === "session/request_permission") {
        // It does its work inside the folder without asking. Whatever it asks for beyond the app's tools leads out of it.
        const yes = !!own(p.toolCall);
        const option = (p.options ?? []).find((x: any) => x.kind === (yes ? "allow_once" : "reject_once"));
        io.send({ jsonrpc: "2.0", id: m.id, result: { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } } });
      } else if (m.method === "elicitation/create") io.send({ jsonrpc: "2.0", id: m.id, result: { action: "decline" } });
      else io.send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } });
      return;
    }
    if (m.method !== "session/update") return;
    const u = p.update ?? {};
    if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") {
      if (u.messageId && u.messageId !== message) { if (message && text) { text += "\n\n"; on({ type: "text", delta: "\n\n" }); } message = u.messageId; }
      text += u.content.text; on({ type: "text", delta: u.content.text });
    } else if (u.sessionUpdate === "agent_thought_chunk") on({ type: "status", text: "Thinking" });
    else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") show(u);
  };
  io.onExit = (code, err) => {
    const why = err.trim() || `Antigravity ended (${code}).`;
    for (const w of waiting.values()) w.fail(new Error(why));
    waiting.clear();
    failed(why);
  };

  const ready = (async () => {
    await call("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "elenchus", title: "Elenchus", version: "1.0.0" },
    });
    const s = bridgeServer(o);
    const r = await call("session/new", {
      cwd: o.cwd,
      mcpServers: [{ name: "elenchus", command: s.command, args: s.args, env: Object.entries(s.env).map(([name, value]) => ({ name, value })) }],
    });
    session = r.sessionId;
  })();
  ready.catch(() => {});

  return {
    get alive() { return io.alive; },
    turn(input, listener) {
      on = listener; text = ""; message = ""; stopping = false;
      return new Promise((done) => {
        finish = done;
        ready.then(() => {
          // It has no place for a system prompt, so the instructions open the conversation.
          const say = first ? `<instructions>\n${o.system}\n</instructions>\n\n${input.text}` : input.text;
          first = false;
          const images = (input.images ?? []).map((path) => ({
            type: "image", mimeType: extname(path).toLowerCase() === ".png" ? "image/png" : "image/jpeg", data: readFileSync(path).toString("base64"),
          }));
          return call("session/prompt", { sessionId: session, prompt: [{ type: "text", text: say }, ...images] });
        }).then((r) => {
          if (r.stopReason === "end_turn") end({ ok: true, text: text.trim() });
          else failed(r.stopReason === "cancelled" ? "Stopped." : `Antigravity stopped: ${r.stopReason}`);
        }).catch((e) => failed(e.message));
      });
    },
    interrupt() {
      if (!finish) return;
      stopping = true;
      if (session) io.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: session } });
      const held = finish;
      setTimeout(() => { if (finish === held) io.kill(); }, 4000).unref();
    },
    close: () => io.close(),
  };
}

function label(u: any): string {
  const kind = String(u.kind ?? "");
  if (kind === "fetch" || kind === "search") return "WebSearch";
  if (kind === "edit") return "Edit";
  if (kind === "read") return "Read";
  if (kind === "execute") return "Command";
  return String(u.title ?? u.name ?? "Tool").slice(0, 60);
}
