import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { dataFolder } from "../config.ts";
import { current, powerOf } from "../../shared/pick.ts";
import { detail, MEDIA } from "./claude.ts";
import { agentEnv, JsonLines, run } from "./process.ts";
import { classify, type Account, type AgentEvent, type AgentOptions, type AgentProcess, type ModelOffer, type TurnResult, type UsageWindow } from "./types.ts";

/**
 * OMP Pass: the command line tool oh-my-pi with a Stencil plan, which brings models of several makers.
 * Its RPC mode takes the app's tools directly, so it needs no bridge.
 */

const PASS = "stencil";
/** Whatever else is set up in the user's OMP stays out of a lesson. */
const PLAIN = ["--no-session", "--no-title", "--no-skills", "--no-rules", "--no-context-files", "--no-extensions", "--no-lsp"];

export function startOmp(exe: string, o: AgentOptions): AgentProcess {
  // It reads and writes files wherever it is told to, so it doesn't get the jobs that need files.
  if (o.access === "read" || o.access === "build") throw new Error("OMP Pass can teach, plan and search. Work on the app itself needs Claude, Codex or Antigravity.");
  if (!o.model) throw new Error("Choose a model for OMP Pass first.");
  const system = join(dataFolder("run"), `system-${o.tools.token.slice(0, 12)}.md`);
  writeFileSync(system, o.system);
  const args = ["--mode", "rpc", ...PLAIN, "--no-tools", ...(o.access === "research" ? ["--tools", "web_search"] : []), "--system-prompt", system, "--model", `${PASS}/${o.model}`];
  if (o.effort) args.push("--thinking", o.effort);
  const io = new JsonLines(exe, args, o.cwd, agentEnv(o.account));

  let on: (e: AgentEvent) => void = () => {};
  let finish: ((r: TurnResult) => void) | null = null;
  let text = "", said = false, stopping = false, bad = "", turns = 0;
  const end = (r: TurnResult) => { const f = finish; finish = null; f?.(r); };
  const failed = (message: string) => end({ ok: false, kind: stopping ? "stopped" : classify(message), message, text: text.trim() });
  let begun: () => void, broke: (e: Error) => void;
  const ready = new Promise<void>((ok, no) => { begun = ok; broke = no; });
  ready.catch(() => {});

  const call = async (m: any) => {
    let out: { text: string; isError?: boolean };
    try {
      const r = await fetch(`${o.tools.url}/agent/call`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${o.tools.token}` }, body: JSON.stringify({ name: m.toolName, args: m.arguments ?? {} }) });
      out = r.ok ? await r.json() as typeof out : { text: `The app answered ${r.status}.`, isError: true };
    } catch (e) { out = { text: e instanceof Error ? e.message : String(e), isError: true }; }
    io.send({ type: "host_tool_result", id: m.id, result: { content: [{ type: "text", text: out.text }] }, isError: !!out.isError });
  };

  io.onMessage = (m) => {
    if (m.type === "ready") io.send({ id: "tools", type: "set_host_tools", tools: o.catalog.map((t) => ({ name: t.name, label: t.name, description: t.description, parameters: t.inputSchema })) });
    else if (m.type === "response" && m.id === "tools") m.success ? begun() : broke(new Error(m.error ?? "OMP didn't take the app's tools."));
    else if (m.type === "response" && m.command === "prompt" && !m.success) failed(String(m.error ?? "OMP rejected the message."));
    else if (m.type === "host_tool_call") void call(m);
    else if (m.type === "message_start" && m.message?.role === "assistant") { if (m.message.model) on({ type: "model", model: m.message.model }); said = false; bad = ""; }
    else if (m.type === "message_update") {
      const e = m.assistantMessageEvent ?? {};
      if (e.type === "text_delta" && e.delta) {
        if (!said && text) { text += "\n\n"; on({ type: "text", delta: "\n\n" }); }
        said = true; text += e.delta; on({ type: "text", delta: e.delta });
      } else if (e.type === "text_start") said = false;
      else if (/^thinking_(start|delta)$/.test(e.type)) on({ type: "status", text: "Thinking" });
    } else if (m.type === "message_end" && m.message?.role === "assistant") { if (m.message.stopReason === "error") bad = String(m.message.errorMessage ?? "OMP stopped without an answer."); }
    else if (m.type === "tool_execution_start") on({ type: "tool", id: m.toolCallId, name: m.toolName === "web_search" ? "WebSearch" : m.toolName, detail: detail(m.args), state: "running" });
    else if (m.type === "tool_execution_end") on({ type: "tool", id: m.toolCallId, name: m.toolName === "web_search" ? "WebSearch" : m.toolName, detail: "", state: m.isError ? "failed" : "done" });
    else if (m.type === "auto_retry_start") on({ type: "status", text: "Connecting again" });
    else if (m.type === "prompt_result" && m.id === `turn-${turns}`) {
      if (m.status === "completed" && !bad && !stopping) end({ ok: true, text: text.trim() });
      else failed(bad || String(m.error ?? (stopping ? "Stopped." : "OMP stopped without an answer.")));
      stopping = false;
    }
  };
  io.onExit = (code, err) => {
    rmSync(system, { force: true });
    const message = err.trim() || `OMP ended (${code}).`;
    broke(new Error(message));
    failed(message);
  };

  return {
    get alive() { return io.alive; },
    turn(input, listener) {
      on = listener; text = ""; said = false; stopping = false; bad = ""; turns++;
      return new Promise((done) => {
        finish = done;
        if (!io.alive) return failed("OMP is no longer running.");
        const images = (input.images ?? []).map((path) => ({ type: "image", data: readFileSync(path).toString("base64"), mimeType: MEDIA[extname(path).toLowerCase()] ?? "image/png" }));
        ready.then(() => io.send({ id: `turn-${turns}`, type: "prompt", message: input.text, ...(images.length ? { images } : {}) })).catch((e: Error) => failed(e.message));
      });
    },
    interrupt() {
      if (!finish) return;
      stopping = true;
      io.send({ type: "abort" });
      const held = finish;
      setTimeout(() => { if (finish === held) io.kill(); }, 4000).unref();
    },
    close: () => io.close(),
  };
}

export async function ompModels(exe: string, account: Account, cwd: string): Promise<ModelOffer[]> {
  const r = await run(exe, ["models", PASS, "--json"], { env: agentEnv(account), cwd, timeout: 45_000 });
  const LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"];
  const all: ModelOffer[] = (JSON.parse(r.out).models as any[]).filter((m) => m.kind === "chat" && m.provider === PASS)
    .map((m) => ({ id: String(m.id), name: String(m.name), efforts: ((m.thinking ?? []) as string[]).filter((e) => LEVELS.includes(e)), sees: (m.input ?? []).includes("image") }));
  // The plan has no default of its own, so the newest one for hard work stands in when none is chosen.
  const usual = current(all).find((m) => powerOf(m) === 3);
  return all.map((m) => (m === usual ? { ...m, isDefault: true } : m));
}

/** Only the numbers. The report also names the account, which the app has no use for. */
async function report(exe: string, account: Account, cwd: string): Promise<any[]> {
  const r = await run(exe, ["usage", "--provider", PASS, "--json", "--redact", "--no-extensions"], { env: agentEnv(account), cwd, timeout: 45_000 });
  try { return JSON.parse(r.out).reports ?? []; } catch { return []; }
}
export const ompSignedIn = async (exe: string, account: Account, cwd: string) => (await report(exe, account, cwd)).length > 0;
export async function ompUsage(exe: string, account: Account, cwd: string): Promise<UsageWindow[]> {
  return (await report(exe, account, cwd)).flatMap((x) => x.limits ?? []).filter((l: any) => typeof l.amount?.usedFraction === "number").map((l: any) => ({
    label: /week/i.test(l.window?.label ?? "") ? "Week" : `${Math.round((l.window?.durationMs ?? 0) / 3600_000)} hours`, usedPercent: Math.round(l.amount.usedFraction * 100),
    resetsAt: l.window?.resetsAt ? new Date(l.window.resetsAt).toISOString() : null,
  }));
}
export const OMP_SIGN_IN = ["login", PASS];
