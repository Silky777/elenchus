import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { dataFolder, PORT } from "./config.ts";
import type { Db } from "./db.ts";
import { PROVIDER_NAME, PROVIDERS, startAgent, wireModel, type Access, type Account, type AgentProcess } from "./providers/index.ts";
import { describe, type Tool, type ToolResult } from "./tools.ts";

/** Which account, model and effort does a job. Empty model or effort means the tool's own default. */
export interface Choice { accountId: string; model: string; effort: string }
export type Role = "tutor" | "planner" | "librarian" | "builder";

export interface Grant { tools: Tool[]; call: (tool: Tool, args: any) => Promise<ToolResult> }

/** What the parts of the app share: the database, the event stream and the way to start an agent. */
export class App {
  db: Db;
  port = PORT;
  #bus = new EventEmitter().setMaxListeners(0);
  #grants = new Map<string, Grant>();
  #agents = new Set<AgentProcess>();

  constructor(db: Db) {
    this.db = db;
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
    // The planner, the librarian and the builder work with the tutor's account until told otherwise.
    return role === "tutor" ? { accountId: "claude", model: "", effort: "" } : this.choice("tutor");
  }

  grant(token: string) { return this.#grants.get(token); }

  /** Starts an agent that can call exactly the given tools. */
  async agent(o: { choice: Choice; access: Access; system: string; cwd?: string; grant: Grant }): Promise<AgentProcess> {
    const token = randomUUID().replaceAll("-", "");
    const account = this.account(o.choice.accountId);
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
  closeAgents() { for (const a of [...this.#agents]) a.close(); }
}
