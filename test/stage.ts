import "./helpers.ts";
import type { AgentProcess, TurnInput } from "../server/providers/index.ts";
import type { Grant } from "../server/app.ts";

const { App } = await import("../server/app.ts");
const { callTool } = await import("../server/tools.ts");

export type Script = (o: { text: string; use: (name: string, args?: object) => Promise<string>; say: (s: string) => void }) => Promise<void>;

/** The app with a scripted agent in place of a model. */
export class Stage extends App {
  scripts: Script[] = [];
  heard: string[] = [];
  /** What a script asserted would otherwise only look like a failed turn. */
  broken: unknown = null;
  fail: { kind: "limit"; message: string } | null = null;
  override async agent(o: { grant: Grant }): Promise<AgentProcess> {
    let alive = true;
    return {
      get alive() { return alive; },
      turn: async (input: TurnInput, on) => {
        this.heard.push(input.text);
        if (this.fail) { const f = this.fail; this.fail = null; return { ok: false, ...f, text: "" }; }
        const script = this.scripts.shift();
        if (script) await Promise.resolve(script({
          text: input.text, say: (s) => on({ type: "text", delta: s }),
          use: async (name, args = {}) => { const r = await callTool(o.grant.tools, name, args, o.grant.call); return (r.isError ? "REFUSED " : "") + r.text; },
        })).catch((e) => { this.broken ??= e; throw e; });
        return { ok: true, text: "" };
      },
      interrupt() {}, close() { alive = false; },
    };
  }
}
