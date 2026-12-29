import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { App } from "../app.ts";
import { ROOT } from "../config.ts";
import type { AgentProcess } from "../providers/index.ts";
import { ROLE_NEEDS } from "../../shared/pick.ts";
import { ok, Refused, type Tool } from "../tools.ts";
import { skillLines } from "../tutor/brief.ts";
import { load, store } from "./library.ts";
import { searchArxiv, searchWikipedia } from "./search.ts";

const TOOLS: Tool[] = [
  {
    name: "suggest_source",
    description: "Hand in one item. The app opens the link and tells you whether it can be read in full.",
    input: z.object({ url: z.string(), why: z.string().min(10).max(400).describe("One sentence to the learner: what it is good for and when to reach for it") }),
  },
  {
    name: "find_sources",
    description: "Search Wikipedia or arXiv directly. For everything else use your web search.",
    input: z.object({ query: z.string().min(2), where: z.enum(["wikipedia", "arxiv"]).default("wikipedia"), language: z.string().default("en") }),
  },
];

export interface Search { busy: boolean; found: number; status: string; problem: string }
interface Job extends Search { agent?: AgentProcess; stopped: boolean }

/** Finds material for a topic with an agent that can search the web. Every link is opened before the learner sees it. */
export class Librarian {
  app: App;
  #jobs = new Map<number, Job>();
  constructor(app: App) { this.app = app; }

  view(topicId: number): Search {
    const { busy = false, found = 0, status = "", problem = "" } = this.#jobs.get(topicId) ?? {};
    return { busy, found, status, problem };
  }
  stop(topicId: number) { const job = this.#jobs.get(topicId); if (job?.busy) { job.stopped = true; job.agent?.close(); } }

  start(topicId: number, wish: string) {
    const { db } = this.app;
    const topic = db.get("SELECT * FROM topics WHERE id=?", topicId);
    if (!topic) throw new Refused("This topic doesn't exist.");
    if (this.#jobs.get(topicId)?.busy) throw new Refused("A search is already running.");
    const job: Job = { busy: true, found: 0, status: "Starting", problem: "", stopped: false };
    this.#jobs.set(topicId, job);
    const show = (status: string) => { if (job.status !== status) { job.status = status; this.app.emit({ type: "search", topicId }); } };
    db.event("search", topicId, wish);

    void (async () => {
      try {
        const have = db.all("SELECT title, url FROM sources WHERE topic_id=?", topicId).map((s) => `- ${s.title} ${s.url}`).join("\n");
        const r = await this.app.work({
          role: "librarian", topicId, choice: this.app.choice("librarian"), need: ROLE_NEEDS.librarian, stopped: () => job.stopped, on: (a) => { job.agent = a; },
          access: "research", system: readFileSync(join(ROOT, "prompts", "librarian.md"), "utf8"),
          grant: {
            tools: TOOLS,
            call: async (tool, a) => {
              if (tool.name === "find_sources") {
                show(`Searching ${a.where === "arxiv" ? "arXiv" : "Wikipedia"}: ${a.query}`);
                const hits = await (a.where === "arxiv" ? searchArxiv(a.query) : searchWikipedia(a.query, a.language));
                return ok(hits.map((h) => `${h.title}\n  ${h.url}\n  ${h.snippet}`).join("\n") || "Nothing found.");
              }
              if (job.found >= 12) throw new Refused("The shelf is full. Finish now.");
              show(`Opening ${a.url}`);
              const l = await load(a.url).catch((e: Error) => { throw new Refused(`This can't be used: ${e.message} Look for another one.`); });
              const before = db.get("SELECT count(*) n FROM sources WHERE topic_id=?", topicId)!.n;
              store(db, topicId, l, { why: a.why, addedBy: "librarian", state: "suggested" });
              if (db.get("SELECT count(*) n FROM sources WHERE topic_id=?", topicId)!.n === before) throw new Refused("That one is on the shelf already.");
              job.found++;
              this.app.topicChanged(topicId);
              return ok(l.kind === "video" ? `Kept: video "${l.doc.title}" by ${l.doc.byline}.` : `Kept: "${l.doc.title}", ${l.doc.words} readable words, ${l.doc.sections.length} sections. It begins: ${l.doc.passages[0]?.text.slice(0, 300) ?? ""}`);
            },
          },
        }, {
          text: `Topic: ${topic.title}\n${topic.goal ? `Goal: ${topic.goal}\n` : ""}${topic.background ? `What they bring: ${topic.background}\n` : ""}\nSkills and levels (0 unaware to 5 can teach it):\n${skillLines(db, topic, new Date())}\n${have ? `\nAlready on the shelf:\n${have}\n` : ""}${wish ? `\nThe learner asks for: ${wish}\n` : ""}\nFind the material.`,
        }, (e) => {
          if (e.type === "tool" && e.state === "running" && /search|fetch|read_page/i.test(e.name) && e.detail) show(`${/fetch|read/i.test(e.name) ? "Reading" : "Searching"}: ${e.detail}`);
          else if (e.type === "status") show(e.text);
        });
        if (!r.ok && !job.stopped && r.kind !== "stopped") job.problem = r.message.slice(0, 500);
        else if (!job.found && !job.stopped) job.problem = "Nothing new was found that can be read in full. Try saying what you are looking for.";
      } catch (e) { job.problem = e instanceof Error ? e.message : String(e); }
      Object.assign(job, { busy: false, status: "", agent: undefined });
      if (job.problem) db.event("failure", topicId, `librarian: ${job.problem}`);
      this.app.topicChanged(topicId);
    })();
    this.app.topicChanged(topicId);
  }
}
