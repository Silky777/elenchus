import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { App, Choice } from "./app.ts";
import { DATA_DIR, dataFolder } from "./config.ts";
import { now } from "./db.ts";
import type { Router } from "./http.ts";
import { textOf as text } from "./params.ts";
import { prefsOf } from "./prefs.ts";
import { listModels, locate, PROVIDER_NAME, PROVIDERS, readUsage, signedIn, signIn, type Account, type FailureKind, type ModelOffer, type ProviderId, type UsageWindow } from "./providers/index.ts";
import { Refused } from "./tools.ts";
import { AUTO, choose, current, effortFor, familyOf, leaning, powerOf, ROLE_NEEDS, strainOf, tutorNeed, type Candidate, type Need, type Known as Past, type Power } from "../shared/pick.ts";

export { AUTO };
export const automatic: Choice = { accountId: AUTO, model: "", effort: "" };

/** What does a job in the end, and why. */
export interface Picked { choice: Choice; account: Account; power: Power; care: number; why: string; auto: boolean }
/** Other wishes for a choice: who did the last turn, who must not judge again, and who has just failed. */
export interface Wish { last?: Past | null; not?: Past | null; failed?: string[]; images?: boolean; files?: boolean }

interface Known { installed: boolean; signedIn: boolean | null; usage: UsageWindow[]; models: ModelOffer[]; checked: number; busy: string; error: string; /** Left out of the automatic choice until then, the account or single models of it. */ rest: number; tired: Record<string, number> }

const STALE = 5 * 60_000;
/** An account that ran into its limit rests this long, unless it says itself when it starts again. */
const REST = 30 * 60_000;
/** Some models of a plan are paid for on top of it. Nobody buys that every hour, so it is tried again only later. */
const REST_MODEL = 6 * 3600_000, ONLY_MODEL = /(another|a different) model/i;
/** So many of its latest jobs say how a model does. */
const RECENT = 40;

/** The accounts: what is installed, signed in and left of each plan, how each model has done, and which one does a job. */
export class Roster {
  app: App;
  #known = new Map<string, Known>();
  constructor(app: App) { this.app = app; }

  facts(id: string): Known {
    let k = this.#known.get(id);
    if (!k) {
      const saved = JSON.parse(this.app.db.setting(`facts.${id}`) ?? "{}");
      k = { installed: true, signedIn: saved.signedIn ?? null, usage: saved.usage ?? [], models: JSON.parse(this.app.db.setting(`models.${id}`) ?? "[]"), checked: 0, busy: "", error: "", rest: 0, tired: {} };
      this.#known.set(id, k);
    }
    return k;
  }
  async refresh(id: string, force = false) {
    const { app } = this, a = app.accounts().find((x) => x.id === id), k = this.facts(id);
    if (!a || k.busy || (!force && Date.now() - k.checked < STALE)) return;
    k.busy = "Checking";
    app.emit({ type: "accounts" });
    try {
      k.error = "";
      k.installed = !!(await locate(a.provider));
      k.signedIn = k.installed && (await signedIn(a));
      if (k.signedIn) {
        const [usage, models] = await Promise.allSettled([readUsage(a), listModels(a)]);
        if (usage.status === "fulfilled") k.usage = usage.value;
        if (models.status === "fulfilled" && models.value.length) { k.models = models.value; app.db.setSetting(`models.${id}`, JSON.stringify(k.models)); }
        else if (models.status === "rejected") k.error = String(models.reason?.message ?? models.reason);
      }
    } catch (e) { k.error = e instanceof Error ? e.message : String(e); }
    Object.assign(k, { busy: "", checked: Date.now() });
    if (app.accounts().some((x) => x.id === id)) app.db.setSetting(`facts.${id}`, JSON.stringify({ signedIn: k.signedIn, usage: k.usage }));
    app.emit({ type: "accounts" });
  }
  /** What is left of a plan changes with every turn, so it is read again now and then while the app is in use. */
  freshen() { for (const a of this.app.accounts()) if (this.facts(a.id).signedIn !== false) void this.refresh(a.id); }

  async startSignIn(id: string) {
    const { app } = this, a = app.accounts().find((x) => x.id === id), k = this.facts(id);
    if (!a || k.busy) return;
    Object.assign(k, { busy: "Sign in in the browser window", error: "" });
    app.emit({ type: "accounts" });
    const done = await signIn(a).catch((e: Error) => ({ ok: false, message: e.message }));
    Object.assign(k, { busy: "", rest: 0, tired: {}, error: done.ok ? "" : done.message });
    await this.refresh(id, true);
    if (!done.ok) { k.error = done.message; app.emit({ type: "accounts" }); }
  }
  forget(id: string) { this.#known.delete(id); for (const key of ["facts", "models"]) this.app.db.run("DELETE FROM settings WHERE key=?", `${key}.${id}`); }

  view() {
    const { app } = this, prefs = prefsOf(app.db);
    return app.accounts().map((a) => {
      const { rest: _, tired, ...k } = this.facts(a.id);
      const now = new Set(current(k.models.filter((m) => !m.old)).map((m) => m.id));
      return {
        ...a, own: !!a.home, providerName: PROVIDER_NAME[a.provider], ...k, inAuto: !prefs.notAuto.includes(a.id),
        models: k.models.map((m) => ({ ...m, power: this.#power(a, m, prefs.powers), auto: now.has(m.id), rests: tired[m.id] > Date.now() ? new Date(tired[m.id]).toISOString() : "", ...this.#record(a.id, m.id) })),
      };
    });
  }

  // ── The automatic choice ────────────────────────────────────────────────

  #power(a: Account, m: ModelOffer, own: Record<string, number>): Power | 0 { return (own[`${a.provider}:${familyOf(m.id)}`] as Power | 0 | undefined) ?? powerOf(m); }
  /** How often a model failed or was corrected lately, and how long the learner waited for it. */
  #record(accountId: string, model: string) {
    const rows = this.app.db.all("SELECT role, ok, reason, refused, overturned, seconds FROM runs WHERE account_id=? AND model=? AND ok IS NOT NULL ORDER BY id DESC LIMIT ?", accountId, model, RECENT);
    const bad = rows.reduce((n, r) => n + (r.overturned || (!r.ok && r.reason === "error") ? 1 : r.refused > 2 ? 0.3 : 0), 0);
    const waits = rows.filter((r) => r.role === "tutor" && r.ok && r.seconds).map((r) => r.seconds as number).sort((x, y) => x - y);
    return { runs: rows.length, trouble: bad / Math.max(8, rows.length), seconds: waits.length > 2 ? waits[waits.length >> 1] : null };
  }
  candidates(o: Wish = {}, at = new Date()): Candidate[] {
    const prefs = prefsOf(this.app.db), out: Candidate[] = [];
    for (const a of this.app.accounts()) {
      const k = this.facts(a.id);
      if (!k.installed || !k.signedIn || k.rest > at.getTime() || prefs.notAuto.includes(a.id) || (o.files && a.provider === "omp")) continue;
      for (const m of current(k.models.filter((x) => !x.old && !(o.images && x.sees === false)))) {
        const power = this.#power(a, m, prefs.powers);
        if (!power || k.tired[m.id] > at.getTime() || o.failed?.includes(`${a.id} ${m.id}`)) continue;
        out.push({ accountId: a.id, provider: a.provider, model: m.id, name: m.name, efforts: m.efforts, power, strain: strainOf(k.usage, m.id, at), ...this.#record(a.id, m.id) });
      }
    }
    return out;
  }
  /** Turns a choice into an account, a model and an effort. What the learner chose by hand stays as it is. */
  pick(choice: Choice, need: Need, o: Wish = {}): Picked {
    if (choice.accountId !== AUTO) return { choice, account: this.app.account(choice.accountId), power: need.power, care: need.care, why: "", auto: false };
    const n = leaning(need, prefsOf(this.app.db).lean), c = choose(this.candidates(o), n, o);
    if (c) return { choice: { accountId: c.accountId, model: c.model, effort: effortFor(c, n) }, account: this.app.account(c.accountId), power: c.power, care: n.care, why: need.why, auto: true };
    // Nothing is known yet, or nothing is left: the first account that might work says itself what is wrong.
    const all = this.app.accounts().filter((a) => !(o.files && a.provider === "omp")), a = all.find((x) => this.facts(x.id).signedIn) ?? all.find((x) => this.facts(x.id).signedIn !== false) ?? all[0];
    return { choice: { accountId: a.id, model: "", effort: "" }, account: a, power: need.power, care: need.care, why: "", auto: true };
  }
  /** The model an account uses when none is chosen. */
  async usual(id: string): Promise<string> {
    const find = () => this.facts(id).models.find((m) => m.isDefault)?.id ?? "";
    if (!find()) await this.refresh(id, true);
    return find();
  }
  /** Is there someone else to try after a failure? */
  spare(o: Wish) { return this.candidates(o).length > 0; }
  /** Said after a failure, so that the next choice goes elsewhere. */
  failed(p: Picked, kind: FailureKind, message = "") {
    const k = this.facts(p.account.id), t = Date.now();
    if (kind === "signin") k.signedIn = false;
    else if (kind === "missing") k.installed = false;
    else if (kind === "limit" && ONLY_MODEL.test(message) && p.choice.model) k.tired[p.choice.model] = t + REST_MODEL;
    else if (kind === "limit") {
      const ends = k.usage.filter((w) => w.usedPercent >= 90 && w.resetsAt).map((w) => Date.parse(w.resetsAt!)).filter((x) => x > t);
      k.rest = ends.length ? Math.min(...ends) : t + REST;
    } else return;
    this.app.emit({ type: "accounts" });
    if (kind === "limit") void this.refresh(p.account.id, true);
  }

  // ── The record ──────────────────────────────────────────────────────────

  begin(role: string, topicId: number | null, p: Picked): number {
    return this.app.db.insert("runs", { role, topic_id: topicId, account_id: p.account.id, model: p.choice.model, effort: p.choice.effort, power: p.power, why: p.why, created_at: now() });
  }
  end(run: number, o: { ok: boolean; reason?: string; seconds?: number; refused?: number; questionId?: number | null; model?: string }) {
    this.app.db.update("runs", run, { ok: o.ok ? 1 : 0, reason: o.reason ?? "", seconds: o.seconds ?? null, refused: o.refused ?? 0, question_id: o.questionId ?? null, ...(o.model ? { model: o.model } : {}) });
  }
  /** Who graded a question. */
  judge(questionId: number): Past | null {
    const r = this.app.db.get("SELECT r.account_id, r.model, a.provider FROM runs r JOIN accounts a ON a.id=r.account_id WHERE r.question_id=? ORDER BY r.id DESC LIMIT 1", questionId);
    return r ? { accountId: r.account_id, provider: r.provider, model: r.model } : null;
  }

  /** What the automatic choice would take now, for the page. */
  preview() {
    const files = { files: true }, jobs: [string, Need, Wish][] = [
      ["tutor", tutorNeed({ mode: "learn", act: "answer", demand: 2, mapped: true, misses: 0, length: 0, images: 0 }), {}],
      ["planner", { power: 4, care: 3, why: "", counts: true }, {}], ["librarian", ROLE_NEEDS.librarian, {}], ["builder", ROLE_NEEDS.builder, files],
    ];
    return Object.fromEntries(jobs.map(([role, need, o]) => { const p = this.pick(automatic, need, o); return [role, p.choice]; })) as Record<string, Choice>;
  }
}

/** Reads a choice that comes in with a request. */
export const choiceFrom = (app: App, c: any): Choice => c?.accountId === AUTO ? automatic : { accountId: app.account(text(c?.accountId)).id, model: String(c?.model ?? ""), effort: String(c?.effort ?? "") };

export function rosterRoutes(r: Router, app: App) {
  const { db, roster } = app;
  r.on("POST", "/api/accounts/refresh", ({ body }) => { for (const a of app.accounts()) void roster.refresh(a.id, !!body.force); return {}; });
  r.on("POST", "/api/accounts", ({ body }) => {
    const provider = body.provider as ProviderId;
    if (!PROVIDERS.includes(provider)) throw new Refused("Choose Claude, Codex, Antigravity or OMP Pass.");
    const name = text(body.name, 60).trim() || `${PROVIDER_NAME[provider]} ${app.accounts().filter((a) => a.provider === provider).length + 1}`;
    const key = `${provider}-${randomUUID().slice(0, 8)}`;
    db.run("INSERT INTO accounts(id,provider,name,home,position) VALUES (?,?,?,?,?)", key, provider, name, dataFolder("accounts", key), 10);
    void roster.startSignIn(key);
    return { id: key };
  });
  r.on("POST", "/api/accounts/:id/signin", ({ params }) => { void roster.startSignIn(params[0]); return {}; });
  r.on("PATCH", "/api/accounts/:id", ({ params, body }) => {
    const all = app.accounts(), at = all.findIndex((a) => a.id === params[0]);
    if (at < 0) throw new Refused("This account doesn't exist.");
    if (typeof body.name === "string") db.update("accounts", params[0], { name: text(body.name, 60).trim() || "Account" });
    // Between equals the first account goes first.
    if (body.first) [all[at], ...all.filter((_, i) => i !== at)].forEach((a, i) => db.update("accounts", a.id, { position: i }));
    app.emit({ type: "accounts" });
    return {};
  });
  r.on("DELETE", "/api/accounts/:id", ({ params }) => {
    const a = app.accounts().find((x) => x.id === params[0]);
    if (!a?.home) throw new Refused("The first account of each kind belongs to the tool itself and stays.");
    db.run("DELETE FROM accounts WHERE id=?", a.id);
    db.run("UPDATE topics SET account_id=NULL, model=NULL, effort=NULL WHERE account_id=?", a.id);
    for (const role of ROLES) if (JSON.parse(db.setting(`choice.${role}`) ?? "{}").accountId === a.id) db.run("DELETE FROM settings WHERE key=?", `choice.${role}`);
    // Only a sign-in the app itself made, inside its own folder.
    if (a.home.startsWith(join(DATA_DIR, "accounts"))) rmSync(a.home, { recursive: true, force: true });
    roster.forget(a.id);
    app.emit({ type: "accounts" });
    return {};
  });
  r.on("PUT", "/api/choice/:role", ({ params, body }) => {
    const role = params[0];
    if (!ROLES.includes(role)) throw new Refused("Unknown role.");
    const c = body.choice === null ? null : choiceFrom(app, body.choice);
    if (c && role === "builder" && c.accountId !== AUTO && app.account(c.accountId).provider === "omp") throw new Refused("OMP Pass can't work on the app's files. Choose another account for the builder.");
    if (c) db.setSetting(`choice.${role}`, JSON.stringify(c)); else db.run("DELETE FROM settings WHERE key=?", `choice.${role}`);
    app.emit({ type: "accounts" });
    return {};
  });
}
const ROLES = ["tutor", "planner", "librarian", "builder"];
export type AccountView = ReturnType<Roster["view"]>[number];
