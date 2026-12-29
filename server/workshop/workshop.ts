import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, normalize } from "node:path";
import { z } from "zod";
import type { App } from "../app.ts";
import { DATA_DIR, dataPath, PREVIEW, ROOT } from "../config.ts";
import { backup, now, type Row } from "../db.ts";
import { ROLE_NEEDS } from "../../shared/pick.ts";
import type { AgentProcess } from "../providers/index.ts";
import { killTree, run } from "../providers/process.ts";
import { ok, Refused, type Tool } from "../tools.ts";

/**
 * The app changes itself here, and only on the user's word:
 *   an idea is filed → the user has it built → an agent works on a copy → checks run →
 *   the user tries it and applies it → the app restarts → a start that fails is undone.
 * Your learning data lives outside the source, is backed up first and is never given to the agent.
 */

export interface CheckResult { name: string; ok: boolean; output: string; seconds: number }
interface FileChange { path: string; status: string; added: number; removed: number }
/** Exit code that asks the launcher to start the app again. */
export const RESTART = 75;

const SHOP = join(ROOT, ".workshop");
/** Changes here deserve a closer look before they are applied. */
const SENSITIVE: [RegExp, string][] = [
  [/^launcher\//, "starts the app and undoes failed updates"],
  [/^server\/workshop\//, "decides how the app may change itself"],
  [/^server\/(http|main)\.ts$/, "guards the app against other websites"],
  [/^server\/sources\/fetch\.ts$/, "keeps links away from your own network"],
  [/^server\/providers\//, "sets what agents may do on this computer"],
  [/^server\/db\.ts$/, "holds the shape of your learning data"],
  [/^shared\/rules\.ts$/, "decides what counts as knowing something"],
  [/^test\//, "checks the rules above"],
  [/^package(-lock)?\.json$/, "brings in code from other people"],
];
export const sensitive = (path: string) => SENSITIVE.find(([p]) => p.test(path))?.[1] ?? "";

const BUILD_TOOLS: Tool[] = [
  { name: "run_checks", description: "Run the type check, the tests, the build and a trial start on your changes. Takes up to two minutes. Use it before you finish.", input: z.object({}) },
  {
    name: "finish",
    description: "Hand in the change when the checks pass.",
    input: z.object({
      summary: z.string().min(20).describe("What changed for the user, in plain words. Two to five sentences."),
      try_it: z.string().min(5).describe("How the user can see it in a preview, step by step"),
      concerns: z.string().default("").describe("What could be wrong, what you left out"),
    }),
  },
];
const SCOUT_TOOLS: Tool[] = [
  { name: "usage_facts", description: "How the app has been used and where it got in the way. Counts and error messages, no private content.", input: z.object({}) },
  { name: "list_code", description: "List the source files of the app.", input: z.object({}) },
  { name: "read_code", description: "Read one source file of the app.", input: z.object({ path: z.string(), from_line: z.number().int().min(1).default(1) }) },
  { name: "suggest_feature", description: "File one idea. The user decides about it.", input: z.object({ title: z.string().min(5).max(90), problem: z.string().min(20).describe("What is wrong or missing now, with the fact that shows it"), idea: z.string().min(20).describe("What to build, small enough for one change") }) },
];

const git = (args: string[], cwd = ROOT) => run("git", [
  "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null",
  "-c", "user.name=Elenchus workshop", "-c", "user.email=workshop@localhost", ...args,
], { cwd, timeout: 120_000 });
async function must(args: string[], cwd = ROOT): Promise<string> {
  const r = await git(args, cwd);
  if (r.code !== 0) throw new Refused(`git ${args[0]} failed: ${(r.err || r.out).trim().slice(0, 600)}`);
  return r.out.trim();
}

const freePort = () => new Promise<number>((done, fail) => {
  const s = createServer().once("error", fail).listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); });
});

export class Workshop {
  app: App;
  /** Set by main: closes everything and ends the process so that the launcher starts the new version. */
  restart: () => void = () => {};
  #jobs = new Map<number, { agent?: AgentProcess; status: string; stopped?: boolean }>();
  #preview: { id: number; child: ChildProcess; url: string } | null = null;
  #changing = false;
  scouting = "";

  constructor(app: App) {
    this.app = app;
    if (PREVIEW) return;
    // A build can't survive a restart.
    app.db.run("UPDATE proposals SET state='failed', problem_now='The app was closed while this was being built.' WHERE state='building'");
    const result = join(DATA_DIR, "run", "update-result.json");
    if (existsSync(result)) {
      const r = JSON.parse(readFileSync(result, "utf8"));
      if (!r.ok) app.db.update("proposals", r.proposalId, { state: r.was ?? "failed", merged: "", problem_now: `The app didn't start with this change, so it was undone. ${r.message ?? ""}`.trim(), updated_at: now() });
      rmSync(result);
    }
  }

  #changed() { this.app.emit({ type: "workshop" }); }
  #get(id: number): Row {
    const p = this.app.db.get("SELECT * FROM proposals WHERE id=?", id);
    if (!p) throw new Refused("This idea doesn't exist.");
    return p;
  }
  #set(id: number, row: Row) { this.app.db.update("proposals", id, { ...row, updated_at: now() }); this.#changed(); }
  #log(id: number, role: string, text: string) { if (text.trim()) { this.app.db.insert("proposal_log", { proposal_id: id, role, text: text.trim(), created_at: now() }); this.#changed(); } }
  #dir(id: number) { return join(SHOP, `p${id}`); }

  view() {
    const { db } = this.app;
    return {
      preview: PREVIEW, scouting: this.scouting, auto: db.setting("scout.auto") === "1", trying: this.#preview ? { id: this.#preview.id, url: this.#preview.url } : null,
      proposals: db.all("SELECT p.*, t.title topic FROM proposals p LEFT JOIN topics t ON t.id=p.topic_id ORDER BY p.updated_at DESC LIMIT 200").map((p) => ({
        id: p.id as number, title: p.title as string, problem: p.problem as string, idea: p.idea as string, origin: p.origin as string, topic: p.topic as string | null, state: p.state as string,
        report: p.report ? JSON.parse(p.report) as { summary: string; try_it: string; concerns: string } : null, checks: JSON.parse(p.checks) as CheckResult[],
        files: (JSON.parse(p.files) as FileChange[]).map((f) => ({ ...f, note: sensitive(f.path) })), problemNow: p.problem_now as string, updatedAt: p.updated_at as string,
        status: this.#jobs.get(p.id)?.status ?? "", log: db.all("SELECT role, text, created_at FROM proposal_log WHERE proposal_id=? ORDER BY id DESC LIMIT 40", p.id).reverse(),
      })),
    };
  }

  propose(title: string, idea: string): number {
    if (!title.trim() && !idea.trim()) throw new Refused("Describe the idea first.");
    const name = title.trim() || idea.trim().split("\n")[0].slice(0, 80);
    const id = this.app.db.insert("proposals", { title: name, idea: idea.trim(), origin: "you", created_at: now(), updated_at: now() });
    this.#changed();
    return id;
  }
  edit(id: number, more: { title?: string; problem?: string; idea?: string }) {
    const p = this.#get(id);
    if (!["suggested", "dismissed"].includes(p.state)) throw new Refused("This idea is already being worked on.");
    this.#set(id, { title: more.title?.trim() || p.title, problem: more.problem ?? p.problem, idea: more.idea ?? p.idea });
  }

  // ── Building ────────────────────────────────────────────────────────────

  /** Makes sure the source has a history to return to. Runs only when the user starts a build or an update. */
  async #history(): Promise<string> {
    if ((await run("git", ["--version"])).code !== 0) throw new Refused("Git isn't installed. The app needs it to change itself and to undo a change.");
    const top = await git(["rev-parse", "--show-toplevel"]);
    if (top.code !== 0 || normalize(top.out.trim()).toLowerCase() !== normalize(ROOT).toLowerCase()) {
      await must(["init", "-b", "main"]);
      await must(["add", "-A"]);
      await must(["commit", "-m", "The app before its first change of its own"]);
    } else if (await must(["status", "--porcelain"])) {
      await must(["add", "-A"]);
      await must(["commit", "-m", "Changes made by hand"]);
    }
    return must(["rev-parse", "HEAD"]);
  }

  build(id: number, wish = "") {
    if (PREVIEW) throw new Refused("This is a preview. Build in the real app.");
    const p = this.#get(id);
    if (this.#jobs.has(id)) throw new Refused("This is already being built.");
    if (["applied", "building"].includes(p.state)) throw new Refused("This change is already applied.");
    const again = ["ready", "failed"].includes(p.state) && existsSync(this.#dir(id)) && !!p.branch;
    this.stopPreview();
    this.#jobs.set(id, { status: "Preparing a copy" });
    this.#set(id, { state: "building", problem_now: "", ...(again ? {} : { report: "", checks: "[]", files: "[]" }) });
    if (wish.trim()) this.#log(id, "you", wish);
    void this.#build(id, again, wish.trim()).catch((e) => {
      this.app.db.event("failure", null, `workshop: ${e.message}`);
      this.#set(id, { state: "failed", problem_now: e instanceof Error ? e.message : String(e) });
    }).finally(() => { this.#jobs.get(id)?.agent?.close(); this.#jobs.delete(id); this.#changed(); });
  }

  async #build(id: number, again: boolean, wish: string) {
    const p = this.#get(id), dir = this.#dir(id), job = this.#jobs.get(id)!;
    const status = (s: string) => { if (job.status !== s) { job.status = s; this.#changed(); } };
    if (!again) {
      const base = await this.#history();
      await this.#remove(id);
      mkdirSync(SHOP, { recursive: true });
      const branch = `workshop/p${id}`;
      await must(["worktree", "add", "-b", branch, dir, base]);
      this.#set(id, { branch, base });
    }
    this.#link(dir);

    let report: Row | null = null, checks: CheckResult[] = [];
    const { roster } = this.app, { choice, ...picked } = roster.pick(this.app.choice("builder"), ROLE_NEEDS.builder, { files: true }), log = roster.begin("builder", null, { choice, ...picked }), from = Date.now();
    const agent = job.agent = await this.app.agent({
      choice, access: "build", cwd: dir, system: readFileSync(join(ROOT, "prompts", "builder.md"), "utf8"),
      grant: {
        tools: BUILD_TOOLS,
        call: async (tool, a) => {
          if (tool.name === "finish") { report = a; return ok("Received. The app now runs the checks once more. End your turn."); }
          status("Running the checks");
          const r = await this.#check(dir, id);
          status("Working");
          return ok(r.map((c) => `${c.ok ? "PASS" : "FAIL"} ${c.name}${c.ok ? "" : `\n${c.output}`}`).join("\n"));
        },
      },
    });
    // Stopping can come at any time, also while the app itself is checking.
    const heed = () => { if (job.stopped) throw new Refused("Stopped."); };
    heed();
    status("Working");
    let text = again
      ? `Go on with your change "${p.title}". It is in this folder.\n${p.problem_now ? `What went wrong: ${p.problem_now}\n` : ""}${wish ? `The user asks for: ${wish}` : "Finish it."}`
      : `Build this change.\n\n# ${p.title}\n${p.problem ? `\n## The problem\n${p.problem}\n` : ""}\n## The idea\n${p.idea || p.title}\n${wish ? `\n## The user adds\n${wish}\n` : ""}`;
    for (let round = 0; ; round++) {
      const r = await agent.turn({ text }, (e) => {
        if (e.type === "tool" && e.name && e.state === "running") status(`${verb(e.name)} ${e.detail.replace(dir, "").replace(/^[\\/]/, "")}`.trim());
      });
      heed();
      this.#log(id, "builder", r.text);
      roster.end(log, { ok: r.ok, reason: r.ok ? "" : r.kind, seconds: (Date.now() - from) / 1000 });
      if (!r.ok) throw new Refused(r.message);
      status("Running the checks");
      checks = await this.#check(dir, id);
      heed();
      const bad = checks.filter((c) => !c.ok);
      if ((!bad.length && report) || round >= 2) break;
      text = bad.length ? `The checks fail:\n${bad.map((c) => `${c.name}\n${c.output}`).join("\n\n")}\n\nFix the cause, not the check, and call finish.` : "The checks pass, but you didn't call finish. Call it now.";
    }
    await must(["add", "-A"], dir);
    if (await must(["status", "--porcelain"], dir)) await must(["commit", "-m", p.title], dir);
    const files = await this.#files(id), good = checks.every((c) => c.ok);
    this.#set(id, {
      state: files.length && good ? "ready" : "failed", checks: JSON.stringify(checks), files: JSON.stringify(files), report: report ? JSON.stringify(report) : p.report,
      problem_now: !files.length ? "Nothing was changed." : good ? "" : "The checks still fail. You can let the builder try again.",
    });
  }

  /** The copy uses the installed libraries of the original through a link. */
  #link(dir: string) {
    const to = join(dir, "node_modules");
    if (!existsSync(to)) symlinkSync(join(ROOT, "node_modules"), to, "junction");
    // Where the tools are on this computer. Git ignores the file, so the copy lacks it.
    if (existsSync(join(ROOT, "config.local.json"))) copyFileSync(join(ROOT, "config.local.json"), join(dir, "config.local.json"));
  }
  #unlink(dir: string) {
    const link = join(dir, "node_modules");
    if (!existsSync(link)) return;
    // Remove the link itself. Deleting through it would empty the app's own libraries.
    if (lstatSync(link).isSymbolicLink()) { try { unlinkSync(link); } catch { rmdirSync(link); } }
  }

  async #check(dir: string, id: number): Promise<CheckResult[]> {
    const out: CheckResult[] = [];
    const data = join(SHOP, `data-p${id}`);
    const own = await run("git", ["diff", "--name-only", this.#get(id).base, "--", "package.json"], { cwd: dir });
    if (own.out.trim()) {
      this.#unlink(dir);
      out.push(await step("Install libraries", process.execPath, [npm(), "install", "--ignore-scripts", "--no-audit", "--no-fund"], dir, data, 300_000));
      if (!out[0].ok) return out;
    }
    const bin = (...p: string[]) => join(dir, "node_modules", ...p);
    out.push(...await Promise.all([
      step("Type check", process.execPath, [bin("typescript", "bin", "tsc"), "--noEmit", "-p", "tsconfig.json"], dir, data),
      step("Tests", process.execPath, ["--disable-warning=ExperimentalWarning", "--test", "test/**/*.test.ts"], dir, data),
      step("Build", process.execPath, [bin("vite", "bin", "vite.js"), "build"], dir, data),
    ]));
    if (out.every((c) => c.ok)) out.push(await this.#trial(dir, id));
    return out;
  }

  /** Starts the changed app on a copy of the data and asks whether it is well. */
  async #trial(dir: string, id: number): Promise<CheckResult> {
    const from = Date.now();
    const s = await this.#serve(dir, id).catch((e: Error) => e);
    if (s instanceof Error) return { name: "Trial start", ok: false, output: s.message.slice(-3000), seconds: (Date.now() - from) / 1000 };
    if (s.child.pid) killTree(s.child.pid);
    return { name: "Trial start", ok: true, output: "", seconds: (Date.now() - from) / 1000 };
  }

  async #serve(dir: string, id: number): Promise<{ child: ChildProcess; url: string }> {
    const data = join(SHOP, `data-p${id}`), port = await freePort();
    rmSync(data, { recursive: true, force: true });
    mkdirSync(data, { recursive: true });
    this.app.db.raw.prepare("VACUUM INTO ?").run(join(data, "learning.db"));
    if (existsSync(join(DATA_DIR, "files"))) cpSync(join(DATA_DIR, "files"), join(data, "files"), { recursive: true });
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(dir, "server", "main.ts")], {
      cwd: dir, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ELENCHUS_DATA: data, ELENCHUS_PORT: String(port), ELENCHUS_PREVIEW: "1" },
    });
    let said = "", ended = false;
    for (const s of [child.stdout!, child.stderr!]) s.setEncoding("utf8").on("data", (t: string) => { said = (said + t).slice(-6000); });
    child.on("close", () => { ended = true; });
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 80 && !ended; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const ok = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
      // The page has to be there too, not only the server.
      if (ok && await fetch(url, { signal: AbortSignal.timeout(2000) }).then(async (r) => r.ok && (await r.text()).includes('id="root"'), () => false)) return { child, url };
    }
    if (child.pid && !ended) killTree(child.pid);
    throw new Error(`The changed app doesn't start.\n${said}`);
  }

  async #files(id: number): Promise<FileChange[]> {
    const p = this.#get(id), dir = this.#dir(id);
    const kinds = new Map((await must(["diff", "--name-status", "--no-renames", `${p.base}...HEAD`], dir)).split("\n").filter(Boolean).map((l) => { const [k, f] = l.split("\t"); return [f, k]; }));
    return (await must(["diff", "--numstat", "--no-renames", `${p.base}...HEAD`], dir)).split("\n").filter(Boolean).map((l) => {
      const [a, r, path] = l.split("\t");
      return { path, status: { A: "new", D: "removed" }[kinds.get(path) ?? ""] ?? "changed", added: Number(a) || 0, removed: Number(r) || 0 };
    });
  }
  async diff(id: number): Promise<string> {
    const p = this.#get(id);
    if (p.merged) return must(["diff", "--no-renames", `${p.merged}^1`, p.merged]);
    if (!existsSync(this.#dir(id))) return "";
    return must(["diff", "--no-renames", `${p.base}...HEAD`], this.#dir(id));
  }

  stop(id: number) {
    const job = this.#jobs.get(id);
    if (job) { job.stopped = true; job.agent?.interrupt(); }
  }
  async #remove(id: number) {
    const dir = this.#dir(id);
    if (this.#preview?.id === id) this.stopPreview();
    this.#unlink(dir);
    if (existsSync(join(dir, "node_modules")) && lstatSync(join(dir, "node_modules")).isSymbolicLink()) throw new Refused("The link to the app's libraries couldn't be removed, so the copy is left alone.");
    await git(["worktree", "remove", "--force", dir]);
    rmSync(dir, { recursive: true, force: true });
    rmSync(join(SHOP, `data-p${id}`), { recursive: true, force: true });
    await git(["worktree", "prune"]);
    await git(["branch", "-D", `workshop/p${id}`]);
  }
  async dismiss(id: number) {
    const p = this.#get(id);
    if (this.#jobs.has(id)) throw new Refused("Stop the build first.");
    if (p.state === "applied") throw new Refused("This change is part of the app. Undo it first.");
    if (p.branch) await this.#remove(id);
    this.#set(id, { state: "dismissed", branch: "", base: "", report: "", files: "[]", checks: "[]", problem_now: "" });
  }
  restore(id: number) { if (this.#get(id).state === "dismissed") this.#set(id, { state: "suggested" }); }

  // ── Trying and applying ─────────────────────────────────────────────────

  async preview(id: number): Promise<string> {
    if (PREVIEW) throw new Refused("This is a preview already.");
    if (this.#preview?.id === id) return this.#preview.url;
    this.stopPreview();
    if (this.#get(id).state !== "ready") throw new Refused("There is nothing to try yet.");
    const s = await this.#serve(this.#dir(id), id);
    this.#preview = { id, ...s };
    s.child.on("close", () => { if (this.#preview?.child === s.child) { this.#preview = null; this.#changed(); } });
    this.#changed();
    return s.url;
  }
  stopPreview() {
    const p = this.#preview;
    this.#preview = null;
    if (p?.child.pid) killTree(p.child.pid);
    if (p) this.#changed();
  }

  async apply(id: number) {
    if (PREVIEW) throw new Refused("This is a preview. Apply it in the real app.");
    if (this.#changing) throw new Refused("Another update is running.");
    if (this.#get(id).state !== "ready") throw new Refused("This change isn't ready.");
    if (this.#jobs.size) throw new Refused("Wait until the other build is done.");
    this.#changing = true;
    try {
      this.stopPreview();
      const dir = this.#dir(id), head = await this.#history(), { branch, base, title } = this.#get(id);
      if (head !== base) {
        // The app has moved on since. The change has to fit the app as it is now, and be checked again.
        const merge = await git(["merge", "--no-edit", head], dir);
        if (merge.code !== 0) {
          await git(["merge", "--abort"], dir);
          this.#set(id, { state: "failed", problem_now: "The app has changed since this was built, and the two don't fit together. Dismiss it, restore it and build it again on the current version." });
          throw new Refused("This change no longer fits the app as it is now. Build it again.");
        }
        this.#link(dir);
        this.#set(id, { base: head });
        const checks = await this.#check(dir, id);
        this.#set(id, { checks: JSON.stringify(checks), files: JSON.stringify(await this.#files(id)) });
        if (!checks.every((c) => c.ok)) { this.#set(id, { state: "failed", problem_now: "Together with the current version the checks fail." }); throw new Refused("Together with the current version of the app the checks fail."); }
      }
      backup(this.app.db, "before-update");
      await must(["merge", "--no-ff", "-m", `${title} (idea ${id})`, branch]);
      const merged = await must(["rev-parse", "HEAD"]);
      this.#set(id, { state: "applied", merged, problem_now: "" });
      await this.#install(id, merged, "failed");
      await this.#remove(id);
    } finally { this.#changing = false; }
    this.restart();
  }

  async revert(id: number) {
    if (PREVIEW) throw new Refused("This is a preview.");
    if (this.#changing || this.#jobs.size) throw new Refused("Wait until the other change is done.");
    const p = this.#get(id);
    if (p.state !== "applied" || !p.merged) throw new Refused("This change isn't applied.");
    this.#changing = true;
    try {
      await this.#history();
      backup(this.app.db, "before-update");
      const r = await git(["revert", "-m", "1", "--no-edit", p.merged]);
      if (r.code !== 0) { await git(["revert", "--abort"]); throw new Refused("A later change builds on this one. Undo that one first."); }
      this.#set(id, { state: "reverted", merged: "" });
      await this.#install(id, await must(["rev-parse", "HEAD"]), "applied");
    } finally { this.#changing = false; }
    this.restart();
  }

  /** Builds the new version in place and leaves the launcher a note to watch its first start. */
  async #install(id: number, commit: string, was: string) {
    const undo = async (why: string) => {
      const merge = (await must(["rev-list", "--parents", "-n", "1", commit])).split(" ").length > 2;
      await must(["revert", ...(merge ? ["-m", "1"] : []), "--no-edit", commit]);
      await step("Build", process.execPath, [join(ROOT, "node_modules", "vite", "bin", "vite.js"), "build"], ROOT, DATA_DIR);
      this.#set(id, { state: was, merged: "", problem_now: why });
      throw new Refused(why);
    };
    if ((await must(["diff", "--name-only", `${commit}~1`, commit])).split("\n").includes("package-lock.json")) {
      const r = await step("Install", process.execPath, [npm(), "install", "--ignore-scripts", "--no-audit", "--no-fund"], ROOT, DATA_DIR, 300_000);
      if (!r.ok) await undo(`The libraries couldn't be installed. ${r.output}`);
    }
    const b = await step("Build", process.execPath, [join(ROOT, "node_modules", "vite", "bin", "vite.js"), "build"], ROOT, DATA_DIR);
    if (!b.ok) await undo(`The new version couldn't be built. ${b.output}`);
    writeFileSync(dataPath("run", "update.json"), JSON.stringify({ proposalId: id, commit, was, at: now() }));
  }

  // ── Looking for improvements ────────────────────────────────────────────

  /** Every few sessions, if the user has switched it on. */
  maybeScout() {
    const { db } = this.app;
    if (PREVIEW || db.setting("scout.auto") !== "1" || this.scouting) return;
    const n = db.get("SELECT count(*) n FROM sessions s WHERE state='closed' AND EXISTS (SELECT 1 FROM messages m WHERE m.session_id=s.id AND m.kind='answer')")!.n as number;
    if (n - Number(db.setting("scout.at") ?? 0) >= 5) this.scout("");
  }

  scout(wish: string) {
    if (PREVIEW) throw new Refused("This is a preview.");
    if (this.scouting) throw new Refused("A look is already under way.");
    const { db } = this.app;
    db.setSetting("scout.at", String(db.get("SELECT count(*) n FROM sessions s WHERE state='closed' AND EXISTS (SELECT 1 FROM messages m WHERE m.session_id=s.id AND m.kind='answer')")!.n));
    const status = (s: string) => { this.scouting = s; this.#changed(); };
    status("Starting");
    void (async () => {
      let filed = 0;
      try {
        const r = await this.app.work({
          role: "scout", choice: this.app.choice("builder"), need: ROLE_NEEDS.scout, access: "tutor", system: readFileSync(join(ROOT, "prompts", "scout.md"), "utf8"),
          grant: {
            tools: SCOUT_TOOLS,
            call: async (tool, a) => {
              if (tool.name === "usage_facts") { status("Looking at how the app is used"); return ok(this.facts()); }
              if (tool.name === "list_code") return ok(sourceFiles().map((f) => `${f.path} (${f.lines} lines)`).join("\n"));
              if (tool.name === "read_code") {
                status(`Reading ${a.path}`);
                const file = sourceFiles().find((f) => f.path === String(a.path).replaceAll("\\", "/"));
                if (!file) throw new Refused("There is no such source file. Use list_code.");
                const lines = readFileSync(join(ROOT, file.path), "utf8").split("\n").slice(a.from_line - 1, a.from_line + 399);
                return ok(lines.map((l, i) => `${a.from_line + i}\t${l}`).join("\n"));
              }
              if (filed >= 3) throw new Refused("Three ideas at a time are enough.");
              if (db.get("SELECT 1 FROM proposals WHERE lower(title)=lower(?)", a.title)) throw new Refused("There is already an idea with this title.");
              db.insert("proposals", { title: a.title, problem: a.problem, idea: a.idea, origin: "scout", created_at: now(), updated_at: now() });
              filed++;
              this.#changed();
              return ok(`Filed. ${3 - filed} more at most.`);
            },
          },
        }, { text: `Look for improvements.${wish.trim() ? ` The user is thinking of this: ${wish.trim()}` : ""}` }, () => {});
        db.setSetting("scout.last", !r.ok ? r.message.slice(0, 400) : filed ? "" : r.text.slice(0, 400));
      } catch (e) { db.setSetting("scout.last", e instanceof Error ? e.message : String(e)); }
      status("");
    })();
  }

  /** Numbers about the use of the app. Topics, answers and notes stay out of it. */
  facts(): string {
    const { db } = this.app;
    const one = (sql: string, ...a: (string | number)[]) => Object.values(db.get(sql, ...a) ?? { n: 0 })[0];
    const list = (sql: string) => db.all(sql).map((r) => Object.values(r).join(": ")).join("; ") || "none";
    return [
      `Topics: ${list("SELECT state, count(*) FROM topics GROUP BY state")}. Opened in the last 14 days: ${one("SELECT count(*) FROM topics WHERE touched_at > datetime('now','-14 days')")}`,
      `Sessions with answers: ${one("SELECT count(DISTINCT session_id) FROM messages WHERE kind='answer'")}. Answers per session on average: ${one("SELECT round(avg(n),1) FROM (SELECT count(*) n FROM messages WHERE kind='answer' GROUP BY session_id)")}`,
      `Sessions closed without a handoff: ${one("SELECT count(*) FROM sessions WHERE state='closed' AND handoff='' AND mode<>'diagnostic'")}`,
      `Answers graded: ${list("SELECT verdict, count(*) FROM checks GROUP BY verdict")}`,
      `Wrong although the learner was certain: ${one("SELECT count(*) FROM checks WHERE verdict='incorrect' AND confidence='certain'")}`,
      `Buttons used on questions: ${list("SELECT name, count(*) FROM events WHERE name IN ('stuck','tell','harder','easier') GROUP BY name")}`,
      `Kinds of questions asked: ${list("SELECT kind, count(*) FROM questions GROUP BY kind ORDER BY 2 DESC")}`,
      `Questions withdrawn: ${one("SELECT count(*) FROM questions WHERE state='dropped'")} of ${one("SELECT count(*) FROM questions")}`,
      `Reviews overdue by more than 3 days: ${one("SELECT count(*) FROM skills WHERE retired=0 AND due_at < datetime('now','-3 days')")}`,
      `Library: ${list("SELECT state, count(*) FROM sources GROUP BY state")}. Never opened: ${one("SELECT count(*) FROM sources WHERE state='ready' AND opened_at IS NULL")}. Kinds: ${list("SELECT kind, count(*) FROM sources GROUP BY kind")}`,
      `Notebook: ${list("SELECT kind, count(*) FROM notes GROUP BY kind")}`,
      `Failures: ${db.all("SELECT detail, count(*) n FROM events WHERE name='failure' GROUP BY detail ORDER BY max(id) DESC LIMIT 12").map((r) => `${r.n}× ${String(r.detail).slice(0, 160)}`).join("; ") || "none"}`,
      `Ideas so far (don't repeat them): ${db.all("SELECT title, state FROM proposals ORDER BY id DESC LIMIT 60").map((r) => `"${r.title}" (${r.state})`).join("; ") || "none"}`,
    ].join("\n");
  }
}

const verb = (tool: string) => ({ Read: "Reading", Edit: "Editing", Write: "Writing", Glob: "Looking for", Grep: "Searching", Command: "Running", run_checks: "Running the checks", finish: "Finishing" })[tool] ?? tool;

/** npm's own script, so that no command shell is needed. */
const npm = () => join(process.execPath, "..", "node_modules", "npm", "bin", "npm-cli.js");

async function step(name: string, exe: string, args: string[], cwd: string, data: string, timeout = 180_000): Promise<CheckResult> {
  const from = Date.now();
  const env = { ...process.env, ELENCHUS_DATA: join(data, "check"), NO_COLOR: "1", FORCE_COLOR: "0" };
  const r = await run(exe, args, { cwd, env, timeout });
  const output = r.code === 0 ? "" : (r.out + "\n" + r.err).trim();
  return { name, ok: r.code === 0, output: output.length > 5000 ? output.slice(0, 1500) + "\n…\n" + output.slice(-3400) : output, seconds: (Date.now() - from) / 1000 };
}

/** The app's source, and nothing else from its folder. */
export function sourceFiles(): { path: string; lines: number }[] {
  const out: { path: string; lines: number }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(join(ROOT, dir))) {
      const path = dir ? `${dir}/${name}` : name, at = statSync(join(ROOT, path));
      if (at.isDirectory()) walk(path);
      else if (/\.(ts|tsx|mjs|css|md|json|html)$/.test(name) && at.size < 400_000) out.push({ path, lines: readFileSync(join(ROOT, path), "utf8").split("\n").length });
    }
  };
  for (const dir of ["server", "shared", "web", "mcp", "launcher", "prompts", "test"]) if (existsSync(join(ROOT, dir))) walk(dir);
  for (const f of ["AGENTS.md", "README.md", "package.json"]) if (existsSync(join(ROOT, f))) out.push({ path: f, lines: readFileSync(join(ROOT, f), "utf8").split("\n").length });
  return out;
}

