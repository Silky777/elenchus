import { dataFolder } from "../config.ts";
import { startAntigravity } from "./antigravity.ts";
import { startClaude } from "./claude.ts";
import { askCodex, startCodex } from "./codex.ts";
import { locate } from "./locate.ts";
import { agentEnv, JsonLines, run } from "./process.ts";
import type { Account, AgentOptions, AgentProcess, ModelOffer, UsageWindow } from "./types.ts";

export * from "./types.ts";
export { locate };

export const PROVIDER_NAME = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" } as const;

async function tool(account: Account): Promise<string> {
  const exe = await locate(account.provider);
  if (!exe) throw new Error(`${PROVIDER_NAME[account.provider]} isn't installed, or the app can't find it. Add its folder to toolDirs in config.local.json.`);
  return exe;
}

export async function startAgent(o: AgentOptions): Promise<AgentProcess> {
  const exe = await tool(o.account);
  if (o.account.provider === "claude") return startClaude(exe, o);
  if (o.account.provider === "codex") return startCodex(exe, o);
  return startAntigravity(exe, o);
}

export async function signedIn(account: Account): Promise<boolean> {
  const exe = await locate(account.provider);
  if (!exe) return false;
  const args = { claude: ["auth", "status"], codex: ["login", "status"], antigravity: ["login", "--status"] }[account.provider];
  return (await run(exe, args, { env: agentEnv(account), timeout: 30_000 })).code === 0;
}

/** Opens the provider's own browser sign-in. The app never sees what is entered there. */
export async function signIn(account: Account): Promise<{ ok: boolean; message: string }> {
  const exe = await tool(account);
  const args = account.provider === "claude" ? ["auth", "login"] : ["login"];
  const r = await run(exe, args, { env: agentEnv(account), timeout: 10 * 60_000 });
  return { ok: r.code === 0, message: (r.code === 0 ? "" : (r.err || r.out).trim()).slice(-400) };
}

export async function listModels(account: Account): Promise<ModelOffer[]> {
  const exe = await tool(account), env = agentEnv(account), cwd = dataFolder("run", "scratch");
  if (account.provider === "codex") {
    const r = await askCodex(exe, env, "model/list", {}, cwd);
    return (r.data ?? []).filter((m: any) => !m.hidden).map((m: any) => ({
      id: m.model, name: m.displayName, isDefault: m.isDefault,
      efforts: (m.supportedReasoningEfforts ?? []).map((e: any) => e.reasoningEffort),
    }));
  }
  if (account.provider === "antigravity") {
    // It lists one model per effort level. Here they are one model with levels.
    const r = await run(exe, ["models"], { env, cwd, timeout: 45_000 });
    const byName = new Map<string, ModelOffer & { ids: Record<string, string> }>();
    for (const line of r.out.split(/\r?\n/)) {
      const [id, title] = line.split("\t");
      if (!title) continue;
      const m = /^(.*) \((Low|Medium|High|XHigh|Max)\)$/.exec(title.trim());
      const name = m ? m[1] : title.trim(), level = m ? m[2].toLowerCase() : "";
      const offer = byName.get(name) ?? { id: level ? id.slice(0, -(level.length + 1)) : id, name, efforts: [], ids: {} };
      if (level) offer.efforts.push(level);
      byName.set(name, offer);
    }
    const order = ["low", "medium", "high", "xhigh", "max"];
    return [...byName.values()].map(({ id, name, efforts }) => ({ id, name, efforts: efforts.sort((a, b) => order.indexOf(a) - order.indexOf(b)) }));
  }
  return claudeModels(exe, env, cwd);
}

/** Claude says what it offers in answer to an initialize request, without a model call. */
function claudeModels(exe: string, env: NodeJS.ProcessEnv, cwd: string): Promise<ModelOffer[]> {
  const io = new JsonLines(exe, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--restricted", "--strict-mcp-config"], cwd, env);
  return new Promise<ModelOffer[]>((done, fail) => {
    const timer = setTimeout(() => fail(new Error("Claude took too long to answer.")), 30_000);
    io.onExit = (_, err) => { clearTimeout(timer); fail(new Error(err.trim() || "Claude ended early.")); };
    io.onMessage = (m) => {
      if (m.type !== "control_response") return;
      clearTimeout(timer);
      const seen = new Map<string, ModelOffer>();
      for (const x of m.response?.response?.models ?? []) {
        const id = x.resolvedModel ?? x.value;
        if (!id || seen.has(id)) continue;
        seen.set(id, { id, name: x.value === "default" ? prettyClaude(id) : x.displayName ?? prettyClaude(id), efforts: x.supportedEffortLevels ?? [], isDefault: x.value === "default" });
      }
      done([...seen.values()]);
    };
    io.send({ type: "control_request", request_id: "models", request: { subtype: "initialize" } });
  }).finally(() => { io.onExit = () => {}; io.close(); });
}
const prettyClaude = (id: string) => id.replace(/^claude-/, "Claude ").replace(/-(\d+)-(\d+).*$/, " $1.$2").replace(/ ([a-z])/, (_, c) => " " + c.toUpperCase());

export async function readUsage(account: Account): Promise<UsageWindow[]> {
  const exe = await tool(account), env = agentEnv(account), cwd = dataFolder("run", "scratch");
  if (account.provider === "codex") {
    const r = await askCodex(exe, env, "account/rateLimits/read", {}, cwd);
    const windows = [r.rateLimits?.primary, r.rateLimits?.secondary].filter(Boolean);
    return windows.map((w: any) => ({
      label: span(w.windowDurationMins), usedPercent: Math.round(w.usedPercent),
      resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : null,
    }));
  }
  if (account.provider === "antigravity") {
    const r = await run(exe, ["usage"], { env, cwd, timeout: 45_000 });
    return r.out.split(/\r?\n/).map((l) => l.split("\t")).filter((c) => c.length >= 3 && /gemini/i.test(c[0])).map((c) => ({
      label: /week/i.test(c[1]) ? "Week" : "5 hours", usedPercent: Math.max(0, 100 - parseInt(c[2])), resetsAt: c[3]?.trim() || null,
    }));
  }
  const r = await run(exe, ["-p", "/usage", "--output-format", "json", "--no-session-persistence", "--max-budget-usd", "0.01"], { env, cwd, timeout: 45_000 });
  const text = String(JSON.parse(r.out).result ?? "");
  return parseClaudeUsage(text);
}

export function parseClaudeUsage(text: string): UsageWindow[] {
  const out: UsageWindow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\W*(.*?):?\s+(\d+)% used(?:.*?resets (.*))?$/i.exec(line.trim());
    if (m) out.push({ label: /session/i.test(m[1]) ? "5 hours" : /all models|week/i.test(m[1]) && !/only|sonnet|opus|fable/i.test(m[1]) ? "Week" : m[1].trim(), usedPercent: Number(m[2]), resetsAt: m[3]?.trim() ?? null });
  }
  return out;
}

const span = (mins: number | null) => !mins ? "Plan" : mins <= 360 ? "5 hours" : mins >= 10080 ? "Week" : `${Math.round(mins / 60)} hours`;

/** The id a model has on the command line at one effort level. */
export function wireModel(account: Account, model: string, effort: string): { model: string; effort: string } {
  if (account.provider !== "antigravity" || !model) return { model, effort };
  return { model: effort ? `${model}-${effort}` : model, effort: "" };
}
