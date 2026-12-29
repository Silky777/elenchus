import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFileSync } from "node:fs";
import type { Account } from "./types.ts";

/** For finding out what a tool really says: a file that gets every line in both directions. */
const TRACE = process.env.ELENCHUS_TRACE;

/** Variables that would bill an API account or tie a child to the program that started us. */
const DROP = [/^ANTHROPIC_/i, /^OPENAI_/i, /^CODEX_/i, /^GEMINI_/i, /^GOOGLE_(API|GENAI|APPLICATION)/i, /^CLAUDE/i, /^ELENCHUS_/i, /^RELAY/i, /^(PI|OMP)_/i];

export function agentEnv(account: Account, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!DROP.some((d) => d.test(k))) env[k] = v;
  if (account.home) {
    if (account.provider === "claude") env.CLAUDE_CONFIG_DIR = account.home;
    if (account.provider === "codex") env.CODEX_HOME = account.home;
    if (account.provider === "omp") env.PI_CODING_AGENT_DIR = account.home;
    if (account.provider === "antigravity") env.USERPROFILE = env.HOME = account.home;
  }
  return { ...env, ...extra };
}

/** A child that speaks one JSON value per line in both directions. */
export class JsonLines {
  #child: ChildProcessWithoutNullStreams;
  #rest = "";
  #closed = false;
  stderr = "";
  onMessage: (m: any) => void = () => {};
  onExit: (code: number | null, stderr: string) => void = () => {};

  constructor(exe: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
    this.#child = spawn(exe, args, { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.#child.stdout.setEncoding("utf8");
    this.#child.stderr.setEncoding("utf8");
    this.#child.stdout.on("data", (chunk: string) => {
      this.#rest += chunk;
      let at: number;
      while ((at = this.#rest.indexOf("\n")) >= 0) {
        const line = this.#rest.slice(0, at).trim();
        this.#rest = this.#rest.slice(at + 1);
        if (TRACE) appendFileSync(TRACE, `< ${line}\n`);
        if (!line.startsWith("{")) continue;
        let value: unknown;
        try { value = JSON.parse(line); } catch { continue; }
        this.onMessage(value);
      }
    });
    this.#child.stderr.on("data", (s: string) => { this.stderr = (this.stderr + s).slice(-8000); });
    this.#child.stdin.on("error", () => {});
    this.#child.on("error", (e) => this.#end(null, e.message));
    this.#child.on("close", (code) => this.#end(code, this.stderr));
  }
  get alive() { return !this.#closed; }
  #end(code: number | null, text: string) {
    if (this.#closed) return;
    this.#closed = true;
    this.onExit(code, text);
  }
  send(value: unknown) {
    if (TRACE) appendFileSync(TRACE, `> ${JSON.stringify(value)}\n`);
    if (!this.#closed) this.#child.stdin.write(JSON.stringify(value) + "\n");
  }
  close() {
    if (this.#closed) return;
    this.#child.stdin.end();
    // The tools start helpers of their own, so the whole tree has to go.
    const pid = this.#child.pid;
    setTimeout(() => { if (!this.#closed && pid) killTree(pid); }, 1500).unref();
  }
  kill() {
    if (!this.#closed && this.#child.pid) killTree(this.#child.pid);
  }
}

export function killTree(pid: number) {
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true });
  else try { process.kill(pid, "SIGKILL"); } catch {}
}

/** Runs a command to its end and returns what it printed. */
export function run(exe: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number; input?: string } = {}) {
  return new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const child = spawn(exe, args, { cwd: opts.cwd, env: opts.env ?? process.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "", over = false;
    const finish = (code: number | null) => { if (!over) { over = true; clearTimeout(timer); done({ code, out, err }); } };
    const timer = setTimeout(() => { err += "\nTimed out."; if (child.pid) killTree(child.pid); finish(null); }, opts.timeout ?? 60_000);
    child.stdout.setEncoding("utf8").on("data", (s) => { out += s; });
    child.stderr.setEncoding("utf8").on("data", (s) => { err += s; });
    child.stdin.on("error", () => {});
    child.on("error", (e) => { err += e.message; finish(null); });
    child.on("close", finish);
    child.stdin.end(opts.input ?? "");
  });
}
