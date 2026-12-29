import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { App } from "../app.ts";
import { ROOT } from "../config.ts";
import { now, type Row } from "../db.ts";
import type { Router } from "../http.ts";
import { prefsOf, setPrefs } from "../prefs.ts";
import type { AgentProcess } from "../providers/index.ts";
import { ROLE_NEEDS } from "../../shared/pick.ts";
import { ok, Refused, type Tool } from "../tools.ts";
import { inert } from "../tutor/brief.ts";
import { addAddition, additionBy, additionsOf, changeAddition, type Kind } from "./additions.ts";

const id = z.number().int().optional().describe("Only to change one that exists");
const name = z.string().min(2).max(60).describe("Short, in the learner's language"), description = z.string().min(5).max(400).describe("One sentence for the learner: what it does");
export const MAKER_TOOLS: Tool[] = [
  { name: "look_at_addition", description: "Read an addition that exists, with its full text.", input: z.object({ id: z.number().int() }) },
  { name: "stylesheet", description: "Read the app's own stylesheet. Without a word you get the colours and the names of all parts; with one, every rule that contains it.", input: z.object({ word: z.string().optional() }) },
  { name: "save_look", description: "Add or change a stylesheet that is laid over the app's own.", input: z.object({ id, name, description, css: z.string().min(5) }) },
  {
    name: "save_command", description: "Add or change a command: a button and a /name while writing to the tutor. The tutor gets the text as the learner's request.",
    input: z.object({ id, name, description, text: z.string().min(5).describe("What the learner asks of the tutor, in full sentences"), when: z.enum(["question", "always"]).default("always").describe("question: only offered while a question waits") }),
  },
  {
    name: "save_tool", description: "Add or change a small interactive page, shown beside the lesson or on Today.",
    input: z.object({ id, name, description, html: z.string().min(20).describe("What goes into the body, with its style and script tags. Complete in itself."), place: z.enum(["beside", "today"]).default("beside"), shows_material: z.boolean().describe("True if it shows facts, explanations or computed results that could answer a question. False for an instrument such as a drawing area, a keyboard or a timer."), only_this_topic: z.boolean().default(false) }),
  },
  { name: "set_manner", description: "Change how the tutor teaches: pace, tone, language, kinds of questions, examples. Replaces what stood there, so keep what still holds.", input: z.object({ text: z.string().max(4000), only_this_topic: z.boolean().default(false) }) },
  {
    name: "change_settings", description: "Change the app's own settings.",
    input: z.object({ theme: z.enum(["dark", "light", "system"]).optional(), accent: z.enum(["purple", "blue", "green", "amber", "rose"]).optional(), size: z.number().min(12).max(20).optional().describe("Text size in pixels"), width: z.number().min(560).max(1200).optional().describe("Width of the text in pixels"), reading: z.enum(["sans", "serif"]).optional(), enter: z.enum(["line", "send"]).optional().describe("What Enter does while writing to the tutor"), newCards: z.number().min(0).max(200).optional().describe("New memory cards a day"), notify: z.boolean().optional() }),
  },
  { name: "file_idea", description: "For what can only be done in the app's own code. It is filed in the workshop, where the learner can have it built.", input: z.object({ title: z.string().min(5).max(90), problem: z.string().min(10), idea: z.string().min(10) }) },
];

export interface Made { what: "look" | "command" | "tool" | "manner" | "settings" | "idea"; id: number; name: string; changed: boolean }

/** Turns a wish in the learner's own words into an addition, or into an idea for the workshop. */
export class Maker {
  app: App;
  #agent: AgentProcess | undefined;
  #job = { busy: false, status: "", wish: "", said: "", problem: "", made: [] as Made[], target: null as number | null };
  constructor(app: App) { this.app = app; }
  view() { return this.#job; }
  busy() { return this.#job.busy; }
  stop() { this.#agent?.interrupt(); }
  clear() { if (!this.#job.busy) { this.#job = { ...this.#job, wish: "", said: "", problem: "", made: [], target: null }; this.app.emit({ type: "additions" }); } }

  start(wish: string, o: { topicId?: number | null; additionId?: number | null } = {}) {
    if (!wish.trim()) throw new Refused("Say what should be different.");
    if (this.#job.busy) throw new Refused("Something is being made already.");
    const job = this.#job = { busy: true, status: "Starting", wish: wish.trim(), said: "", problem: "", made: [] as Made[], target: o.additionId ?? null };
    const show = (status: string) => { if (job.status !== status) { job.status = status; this.app.emit({ type: "additions" }); } };
    this.app.emit({ type: "additions" });
    const { db } = this.app, topic = o.topicId ? db.get("SELECT * FROM topics WHERE id=?", o.topicId) : undefined;
    db.event("make", o.topicId ?? null, wish.slice(0, 200));
    void (async () => {
      try {
        const r = await this.app.work({
          role: "maker", topicId: o.topicId ?? null, choice: this.app.choice("builder"), need: ROLE_NEEDS.maker, on: (a) => { this.#agent = a; job.said = ""; }, access: "tutor", system: readFileSync(join(ROOT, "prompts", "maker.md"), "utf8"),
          grant: { tools: MAKER_TOOLS, call: async (tool, a) => { show({ stylesheet: "Reading the app's look", look_at_addition: "Reading what is there" }[tool.name] ?? "Saving"); const r = this.use(tool.name, a, topic, job.made); this.app.emit({ type: "additions" }); return ok(r); } },
        }, { text: this.#ask(wish, topic, o.additionId ?? null) }, (e) => { if (e.type === "text") { job.said += e.delta; show("Writing"); } else if (e.type === "status") show(e.text); });
        if (!r.ok) job.problem = r.kind === "stopped" ? "Stopped." : r.message.slice(0, 600);
        else if (!job.made.length && !job.said.trim()) job.problem = "Nothing came of it. Try saying it in another way.";
      } catch (e) { job.problem = e instanceof Error ? e.message : String(e); }
      this.#agent = undefined;
      Object.assign(job, { busy: false, status: "" });
      if (job.problem && job.problem !== "Stopped.") db.event("failure", null, `maker: ${job.problem}`);
      this.app.emit({ type: "additions" });
      this.app.emit({ type: "accounts" });
    })();
  }

  #ask(wish: string, topic: Row | undefined, target: number | null): string {
    const { db } = this.app, prefs = prefsOf(db), have = additionsOf(db), it = target ? additionBy(db, target) : undefined;
    return `<app>
${topic ? `The learner is in the topic "${topic.title}"${topic.goal ? `. Goal: ${topic.goal}` : ""}.${topic.manner ? `\nHow they want to be taught here: ${topic.manner}` : ""}\n` : ""}${prefs.manner ? `How they want to be taught in every topic: ${prefs.manner}\n` : ""}Settings now: ${JSON.stringify({ ...prefs, manner: undefined })}
Additions they have: ${have.length ? have.map((a) => `\n- ${a.kind} ${a.id} "${a.name}"${a.on ? "" : " (off)"}: ${a.description}`).join("") : "none"}
${it ? `\nThis is about ${it.kind} ${it.id} "${it.name}". Its text now:\n<source>\n${inert(it.body)}\n</source>${it.problem ? `\nIt reported this error: ${inert(it.problem)}` : ""}\n` : ""}</app>
<learner>
${inert(wish.trim())}
</learner>`;
  }

  /** What the tools do. Public for the tests. */
  use(tool: string, a: Record<string, any>, topic: Row | undefined, made: Made[]): string {
    const { db } = this.app;
    const save = (kind: Kind, body: string, settings = {}, topicId: number | null = null) => {
      if (a.id) {
        const old = additionBy(db, a.id);
        if (old.kind !== kind) throw new Refused(`Addition ${a.id} is a ${old.kind}, not a ${kind}.`);
        changeAddition(db, old.id, { name: a.name, description: a.description, body, settings });
      }
      const at = a.id ?? addAddition(db, { kind, name: a.name, description: a.description, body, settings, topicId });
      made.splice(0, made.length, ...made.filter((m) => m.id !== at || m.what !== kind), { what: kind, id: at, name: a.name, changed: !!a.id });
      return `Saved as ${kind} ${at}. The learner has it now.`;
    };
    const here = (only: boolean) => { if (only && !topic) throw new Refused("The learner isn't in a topic now. Make it for all of them."); return only ? topic!.id as number : null; };
    switch (tool) {
      case "look_at_addition": { const x = additionBy(db, a.id); return `${x.kind} "${x.name}": ${x.description}\n<source>\n${inert(x.body)}\n</source>`; }
      case "stylesheet": return stylesheet(a.word);
      case "save_look": return save("look", a.css);
      case "save_command": return save("command", a.text, { when: a.when });
      case "save_tool": return save("tool", a.html, { place: a.place, material: a.shows_material }, here(a.only_this_topic));
      case "set_manner": {
        const at = here(a.only_this_topic);
        if (at) { db.update("topics", at, { manner: a.text.trim() }); this.app.topicChanged(at); } else setPrefs(db, { manner: a.text.trim() });
        made.push({ what: "manner", id: at ?? 0, name: at ? "How you are taught here" : "How you are taught", changed: true });
        return "Saved. The tutor follows it from the next turn on, as far as its rules allow.";
      }
      case "change_settings": { setPrefs(db, a); made.push({ what: "settings", id: 0, name: "Settings", changed: true }); this.app.emit({ type: "accounts" }); return `Saved. Settings now: ${JSON.stringify({ ...prefsOf(db), manner: undefined })}`; }
      case "file_idea": {
        const at = db.insert("proposals", { title: a.title, problem: a.problem, idea: a.idea, origin: "you", topic_id: topic?.id ?? null, created_at: now(), updated_at: now() });
        made.push({ what: "idea", id: at, name: a.title, changed: false });
        this.app.emit({ type: "workshop" });
        return "Filed in the workshop. The learner decides there whether to have it built.";
      }
    }
    throw new Refused(`There is no tool called ${tool}.`);
  }
}

function stylesheet(word?: string): string {
  const css = readFileSync(join(ROOT, "web", "src", "style.css"), "utf8");
  if (word?.trim()) {
    const hits = css.split("\n").filter((l) => l.toLowerCase().includes(word.trim().toLowerCase()));
    return hits.length ? hits.join("\n").slice(0, 16_000) : `No rule contains "${word}".`;
  }
  const root = /:root \{[\s\S]*?\n\}/.exec(css)?.[0] ?? "";
  const parts = css.split(/\/\* ── /).slice(1).map((p) => `${p.split(" ─")[0].trim()}: ${[...new Set([...p.matchAll(/\.(-?[a-z][\w-]*)/g)].map((m) => `.${m[1]}`))].slice(0, 70).join(" ")}`);
  return `${root}\n\nParts of the page and their classes:\n${parts.join("\n")}`;
}

export function makerRoutes(r: Router, app: App, maker: Maker) {
  r.on("GET", "/api/additions", () => ({ list: additionsOf(app.db), maker: maker.view() }));
  r.on("POST", "/api/make", ({ body }) => { maker.start(String(body.wish ?? "").slice(0, 8000), { topicId: Number(body.topicId) || null, additionId: Number(body.additionId) || null }); return {}; });
  r.on("POST", "/api/make/stop", () => { maker.stop(); return {}; });
  r.on("POST", "/api/make/clear", () => { maker.clear(); return {}; });
}
