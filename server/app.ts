import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { dataFolder, PORT } from "./config.ts";
import type { Db } from "./db.ts";
import { PROVIDER_NAME, PROVIDERS, startAgent, wireModel, type Access, type Account, type AgentProcess, type TurnInput, type TurnResult, type AgentEvent } from "./providers/index.ts";
import { AUTO, automatic, Roster, type Picked, type Wish } from "./roster.ts";
import { Jev } from "./jev.ts";
import type { Need } from "../shared/pick.ts";
import { WEB_READER } from "./sources/page.ts";
import { describe, type Tool, type ToolResult } from "./tools.ts";

/** Which account, model and effort does a job. Empty model or effort means the tool's own default, and the account "auto" lets the app choose. */
export interface Choice { accountId: string; model: string; effort: string }
export type Role = "tutor" | "planner" | "librarian" | "builder";

export interface Grant { tools: Tool[]; call: (tool: Tool, args: any) => Promise<ToolResult> }

/** Who changes the app itself, until the learner says otherwise. */
export const BUILDER = { model: "claude-opus-5-6", effort: "high" };

/** What the parts of the app share: the database, the event stream and the way to start an agent. */
export class App {
  db: Db;
  port = PORT;
  roster: Roster;
  jev: Jev;
  #bus = new EventEmitter().setMaxListeners(0);
  #grants = new Map<string, Grant>();
  #agents = new Set<AgentProcess>();

  constructor(db: Db) {
    this.db = db;
    this.roster = new Roster(this);
    this.jev = new Jev(this);
    for (const [i, provider] of PROVIDERS.entries())
      db.run("INSERT OR IGNORE INTO accounts(id,provider,name,home,position) VALUES (?,?,?,NULL,?)", provider, provider, PROVIDER_NAME[provider], i);
  }

  emit(event: Record<string, unknown>) { this.#bus.emit("event", event); }
  listen(f: (event: Record<string, unknown>) => void) { this.#bus.on("event", f); return () => { this.#bus.off("event", f); }; }
  topicChanged(id: number) { this.emit({ type: "topic", id }); }

  accounts(): Account[] { return this.db.all<Account>("SELECT id,provider,name,home FROM accounts ORDER BY position, name"); }
  account(id: string): Account {
    const all = this.accounts();
    return all.find((a) => a.id === id) ?? all[0];
  }
  choice(role: Role): Choice {
    const saved = this.db.setting(`choice.${role}`);
    if (saved) return JSON.parse(saved);
    if (role === "tutor") return automatic;
    // The planner and the librarian work with the tutor's account until told otherwise. Changing the app takes the most careful model.
    if (role !== "builder") return this.choice("tutor");
    const claude = this.accounts().find((a) => a.provider === "claude");
    return claude && this.roster.facts(claude.id).signedIn !== false ? { accountId: claude.id, model: BUILDER.model, effort: BUILDER.effort } : automatic;
  }

  /**
   * One job for one agent from beginning to end. When the choice is automatic and an account is used up, signed out or breaks, the next one takes over.
   * `job` runs one turn with the agent it is given.
   */
  async work(o: { role: string; topicId?: number | null; choice: Choice; need: Need; wish?: Wish; access: Access; system: string; cwd?: string; grant: Grant; on?: (a: AgentProcess, p: Picked) => void; stopped?: () => boolean }, input: TurnInput, on: (e: AgentEvent) => void): Promise<TurnResult> {
    const failed: string[] = [];
    for (;;) {
      const p = this.roster.pick(o.choice, o.need, { ...o.wish, failed }), run = this.roster.begin(o.role, o.topicId ?? null, p), from = Date.now();
      let r: TurnResult, agent: AgentProcess | undefined;
      try {
        agent = await this.agent({ choice: p.choice, access: o.access, system: o.system, cwd: o.cwd, grant: o.grant });
        o.on?.(agent, p);
        r = o.stopped?.() ? { ok: false, kind: "stopped", message: "Stopped.", text: "" } : await agent.turn(input, on);
      } catch (e) { r = { ok: false, kind: "error", message: e instanceof Error ? e.message : String(e), text: "" }; }
      agent?.close();
      this.roster.end(run, { ok: r.ok, reason: r.ok ? "" : r.kind, seconds: (Date.now() - from) / 1000 });
      if (r.ok || r.kind === "stopped" || o.stopped?.()) return r;
      this.roster.failed(p, r.kind, r.message);
      failed.push(`${p.choice.accountId} ${p.choice.model}`);
      if (!p.auto || failed.length > 2 || !this.roster.spare({ ...o.wish, failed })) return r;
    }
  }

    grant(token: string) { return this.#grants.get(token); }

  /** Starts an agent that can call exactly the given tools. */
  async agent(o: { choice: Choice; access: Access; system: string; cwd?: string; grant: Grant }): Promise<AgentProcess> {
    const token = randomUUID().replaceAll("-", "");
    if (o.choice.accountId === AUTO) o = { ...o, choice: this.roster.pick(o.choice, { power: 3, care: 2, why: "" }).choice };
    const account = this.account(o.choice.accountId);
    // A plan with models of several makers has no default that its tool would fall back to.
    if (account.provider === "omp" && !o.choice.model) o = { ...o, choice: { ...o.choice, model: await this.roster.usual(account.id) } };
    // The other tools read web pages themselves.
    if (o.access === "research" && account.provider === "omp") { const inner = o.grant; o = { ...o, grant: { tools: [...inner.tools, WEB_READER.tool], call: (tool, args) => (tool.name === WEB_READER.tool.name ? WEB_READER.call(args) : inner.call(tool, args)) } }; }
    this.#grants.set(token, o.grant);
    try {
      const p = await startAgent({
        account, ...wireModel(account, o.choice.model, o.choice.effort), access: o.access, system: o.system,
        cwd: o.cwd ?? dataFolder("run", "scratch"), tools: { url: `http://127.0.0.1:${this.port}`, token }, catalog: describe(o.grant.tools),
      });
      const wrapped: AgentProcess = {
        get alive() { return p.alive; },
        turn: (i, on) => p.turn(i, on),
        interrupt: () => p.interrupt(),
        close: () => { this.#grants.delete(token); this.#agents.delete(wrapped); p.close(); },
      };
      this.#agents.add(wrapped);
      return wrapped;
    } catch (e) { this.#grants.delete(token); throw e; }
  }
  closeAgents() { this.jev.close(); for (const a of [...this.#agents]) a.close(); }
}
