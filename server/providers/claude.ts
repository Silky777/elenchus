import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { dataFolder, ROOT } from "../config.ts";
import { agentEnv, JsonLines } from "./process.ts";
import { classify, type AgentEvent, type AgentOptions, type AgentProcess, type TurnInput, type TurnResult } from "./types.ts";

const BUILT_IN = { tutor: "", research: "WebSearch,WebFetch", read: "Read,Glob,Grep", build: "Read,Edit,Write,Glob,Grep" };

export function bridgeServer(o: AgentOptions) {
  return {
    command: process.execPath,
    args: [join(ROOT, "mcp", "bridge.mjs")],
    env: { ELENCHUS_TOOLS_URL: o.tools.url, ELENCHUS_TOOLS_TOKEN: o.tools.token },
  };
}

export const MEDIA: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

export function startClaude(exe: string, o: AgentOptions): AgentProcess {
  const system = join(dataFolder("run"), `system-${o.tools.token.slice(0, 12)}.md`);
  writeFileSync(system, o.system);
  const allowed = ["mcp__elenchus", ...(o.access === "research" ? ["WebSearch", "WebFetch"] : [])];
  const args = [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    "--no-session-persistence", "--restricted", "--strict-mcp-config",
    "--mcp-config", JSON.stringify({ mcpServers: { elenchus: bridgeServer(o) } }),
    "--tools", BUILT_IN[o.access],
    "--allowedTools", allowed.join(","),
    "--permission-mode", o.access === "build" ? "acceptEdits" : "dontAsk",
    "--permission-prompts", "none",
    "--disable-slash-commands",
    "--system-prompt-file", system,
  ];
  if (o.model) args.push("--model", o.model);
  if (o.effort) args.push("--effort", o.effort);
  const io = new JsonLines(exe, args, o.cwd, agentEnv(o.account, {
    ENABLE_TOOL_SEARCH: "false", MCP_TOOL_TIMEOUT: "900000", DISABLE_AUTOUPDATER: "1",
  }));

  let on: (e: AgentEvent) => void = () => {};
  let finish: ((r: TurnResult) => void) | null = null;
  let text = "", said = false, stopping = false;
  const names = new Map<string, string>();
  const end = (r: TurnResult) => { const f = finish; finish = null; f?.(r); };

  io.onMessage = (m) => {
    if (m.parent_tool_use_id) return;
    if (m.type === "system" && m.subtype === "init") on({ type: "model", model: m.model });
    else if (m.type === "stream_event") {
      const e = m.event;
      if (e.type === "message_start") { if (text) { text += "\n\n"; } said = false; }
      if (e.type === "content_block_start" && e.content_block?.type === "text" && said) { text += "\n\n"; on({ type: "text", delta: "\n\n" }); }
      if (e.type === "content_block_delta" && e.delta?.type === "text_delta") {
        if (!said && text) on({ type: "text", delta: "\n\n" });
        said = true; text += e.delta.text; on({ type: "text", delta: e.delta.text });
      }
      if (e.type === "content_block_delta" && e.delta?.type === "thinking_delta") on({ type: "status", text: "Thinking" });
    } else if (m.type === "assistant") {
      for (const c of m.message?.content ?? []) if (c.type === "tool_use") {
        names.set(c.id, c.name);
        on({ type: "tool", id: c.id, name: short(c.name), detail: detail(c.input), state: "running" });
      }
    } else if (m.type === "user") {
      for (const c of Array.isArray(m.message?.content) ? m.message.content : []) if (c.type === "tool_result")
        on({ type: "tool", id: c.tool_use_id, name: short(names.get(c.tool_use_id) ?? ""), detail: "", state: c.is_error ? "failed" : "done" });
    } else if (m.type === "result") {
      if (!m.is_error && m.subtype === "success") end({ ok: true, text: text.trim() || String(m.result ?? "") });
      else {
        const message = String(m.result || (m.errors ?? []).join("\n") || m.subtype || "Claude stopped without an answer.");
        end({ ok: false, kind: stopping ? "stopped" : classify(message), message, text: text.trim() });
      }
      stopping = false;
    }
  };
  io.onExit = (code, err) => {
    rmSync(system, { force: true });
    const message = err.trim() || `Claude ended (${code}).`;
    end({ ok: false, kind: stopping ? "stopped" : classify(message), message, text: text.trim() });
  };

  return {
    get alive() { return io.alive; },
    turn(input: TurnInput, listener) {
      on = listener; text = ""; said = false; stopping = false;
      return new Promise((done) => {
        finish = done;
        if (!io.alive) return end({ ok: false, kind: "error", message: "Claude is no longer running.", text: "" });
        const images = (input.images ?? []).map((path) => ({
          type: "image", source: { type: "base64", media_type: MEDIA[extname(path).toLowerCase()] ?? "image/png", data: readFileSync(path).toString("base64") },
        }));
        io.send({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "text", text: input.text }, ...images] } });
      });
    },
    interrupt() {
      if (!finish) return;
      stopping = true;
      io.send({ type: "control_request", request_id: `stop-${Date.now()}`, request: { subtype: "interrupt" } });
      const waiting = finish;
      setTimeout(() => { if (finish === waiting) io.kill(); }, 4000).unref();
    },
    close: () => io.close(),
  };
}

export const short = (name: string) => name.replace(/^mcp__elenchus__/, "").replace(/^elenchus[_./]+/, "");

/** The one argument that says most about a call, for its step chip. */
export function detail(input: any): string {
  if (!input || typeof input !== "object") return "";
  const v = input.query ?? input.url ?? input.title ?? input.file_path ?? input.path ?? input.pattern ?? input.section ?? input.command ?? "";
  const s = Array.isArray(v) ? v.join(" ") : String(v);
  return s.length > 90 ? s.slice(0, 89) + "…" : s;
}
