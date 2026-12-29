import { spawn, type ChildProcess } from "node:child_process";
import type { App } from "./app.ts";
import { dataFolder } from "./config.ts";
import { prefsOf } from "./prefs.ts";
import { locate, type Account } from "./providers/index.ts";
import { agentEnv } from "./providers/process.ts";

/**
 * Jev, a small model that judges and doesn't write. It comes with OMP Pass and answers in under a second,
 * so the app can have single judgements checked that a rule can't make. Whenever it is missing, slow or unsure,
 * the app goes on as if it weren't there.
 */

/** The first one that the account has. */
const MODELS = "stencil/jev-1.16.0,typesafe/jev-1.16.0,@judge";
const IDLE = 5 * 60_000;
/** It takes 64k tokens. This stays far below. */
const LONGEST = 24_000;

export type Question = { type: "noul"; instructions: string; criteria?: string } | { type: "choice"; instructions: string; criteria: Record<string, string> };
export type Answers = Record<string, { noul?: number; choice?: string; probabilities?: Record<string, number> }>;
export type Match = "right" | "nearly" | "wrong";

/** What it doesn't need to know: keys, passwords, addresses of people and the name of the account on this computer. */
export const veil = (s: string) => s
  .replace(/\b(sk|pk|ghp|gho|xox[abp]|AKIA|AIza)[-_A-Za-z0-9]{12,}/g, "[key]")
  .replace(/\b(password|passwort|secret|token|api[ _-]?key)\b(\s*[:=]\s*)\S+/gi, "$1$2[hidden]")
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[address]")
  .replace(/([A-Za-z]:[\\/]Users[\\/]|\/home\/|\/Users\/)[^\\/\s"']+/g, "$1user")
  .slice(0, LONGEST);

export class Jev {
  app: App;
  #child: ChildProcess | null = null;
  #ready: Promise<boolean> | null = null;
  #waiting = new Map<number, (a: Answers | null) => void>();
  #id = 0;
  #idle: NodeJS.Timeout | null = null;
  /** After a failure it isn't asked again for a while. */
  #rest = 0;
  constructor(app: App) { this.app = app; }

  /** The account it runs with, if it can and may be used. */
  #account() { return prefsOf(this.app.db).jev ? this.app.accounts().find((a) => a.provider === "omp" && this.app.roster.facts(a.id).signedIn) : undefined; }
  get on() { return !!this.#account() && this.#rest < Date.now(); }

  /** Null means that there is no answer, and that nothing follows from it. */
  async ask(state: Record<string, string>, questions: Record<string, Question>, wait = 4000): Promise<Answers | null> {
    const account = this.#account();
    if (!account || this.#rest > Date.now()) return null;
    let clock: NodeJS.Timeout | undefined;
    const late = new Promise<null>((done) => { clock = setTimeout(() => done(null), wait); });
    try { return await Promise.race([late, this.#send(account, state, questions)]); }
    catch { return null; }
    finally {
      clearTimeout(clock);
      if (this.#idle) clearTimeout(this.#idle);
      this.#idle = setTimeout(() => this.close(), IDLE).unref();
    }
  }
  async #send(account: Account, state: Record<string, string>, questions: Record<string, Question>): Promise<Answers | null> {
    this.#ready ??= this.#start(account);
    if (!(await this.#ready)) return null;
    const id = ++this.#id, seen = Object.fromEntries(Object.entries(state).map(([k, v]) => [k, veil(v)]));
    return new Promise((done) => {
      this.#waiting.set(id, done);
      this.#child?.stdin?.write(`${JSON.stringify({ id, path: "/v1/systemone", body: { model: MODELS, state: seen, questions } })}\n`);
    });
  }

  async #start(account: Account): Promise<boolean> {
    const exe = await locate("omp");
    if (!exe) return false;
    const child = spawn(exe, ["auth-gateway", "stdio"], { cwd: dataFolder("run", "scratch"), env: agentEnv(account), windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    this.#child = child;
    return new Promise((ready) => {
      let rest = "";
      const over = () => {
        ready(false);
        if (this.#child === child) { this.#child = null; this.#ready = null; }
        for (const done of this.#waiting.values()) done(null);
        this.#waiting.clear();
      };
      child.on("error", () => { this.#rest = Date.now() + IDLE; over(); });
      child.on("exit", (code) => { if (code) this.#rest = Date.now() + IDLE; over(); });
      child.stdin!.on("error", () => {});
      child.stdout!.setEncoding("utf8").on("data", (d: string) => {
        rest += d;
        for (let i = rest.indexOf("\n"); i >= 0; i = rest.indexOf("\n")) {
          const line = rest.slice(0, i).trim();
          rest = rest.slice(i + 1);
          let m: any;
          try { m = JSON.parse(line); } catch { continue; }
          if (m.ready) ready(true);
          else if (m.id) { this.#waiting.get(m.id)?.(m.status === 200 ? (m.body?.answers ?? null) : null); this.#waiting.delete(m.id); }
        }
      });
    });
  }
  close() {
    const c = this.#child;
    this.#child = null;
    this.#ready = null;
    c?.stdin?.end();
    if (c) setTimeout(() => c.kill(), 1500).unref();
  }

  // ── What the app asks it ────────────────────────────────────────────────

  /** Does what the tutor wrote give the answer to its own question away? Unsure means no. */
  async leaks(reply: string, question: string): Promise<boolean> {
    const a = await this.ask({ reply, question }, {
      above: { type: "noul", instructions: "Does `reply` state the answer to `question`?", criteria: "Yes only if someone who reads `reply` could copy the answer to `question` from it without thinking further. A hint, a remark about an earlier answer or a restatement of the task is no." },
      inside: { type: "noul", instructions: "Does `question` itself contain its own answer?", criteria: "Yes only if the text of `question` states what it asks for, for example in brackets or as the obvious completion. Naming the things it is about is no." },
    });
    return (a?.above?.noul ?? 0) >= 0.8 || (a?.inside?.noul ?? 0) >= 0.85;
  }
  /** How a typed answer to a memory card compares with its back. Null when it can't tell. */
  async compare(front: string, back: string, answer: string): Promise<Match | null> {
    const a = await this.ask({ front, back, answer }, { same: { type: "choice", instructions: "`front` is the question on a memory card and `back` its right answer. What is `answer`?", criteria: {
      right: "It says what the back says. Other words, spelling slips, another order or extra true detail don't matter.",
      nearly: "It has the main part but leaves out or mixes up something that the back names.",
      wrong: "It says something else, or nothing that the back names.",
    } } });
    const p = a?.same;
    return p?.choice && (p.probabilities?.[p.choice] ?? 1) >= 0.55 ? (p.choice as Match) : null;
  }
  /** Does it take expert care to judge this answer? */
  async demanding(question: string, answer: string): Promise<boolean> {
    const a = await this.ask({ question, answer }, { hard: { type: "noul", instructions: "Does `answer` contain a chain of reasoning in which a mistake would be hard to notice?", criteria: "Yes if it argues over several steps, uses a formula or code, or reaches a plausible conclusion on an unusual way. No if it is short, only recalls something, or is plainly right or wrong." } }, 2500);
    return (a?.hard?.noul ?? 0) >= 0.75;
  }
}
