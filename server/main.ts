import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { additionBy, additionRoutes, toolPage, TOOL_CSP } from "./additions/additions.ts";
import { Maker, makerRoutes } from "./additions/maker.ts";
import { App, type Choice, type Role } from "./app.ts";
import { cardCounts, cardRoutes } from "./cards.ts";
import { dataFolder, dataPath, DATA_DIR, PORT, PREVIEW, ROOT } from "./config.ts";
import { backup, now, openDb, type Row } from "./db.ts";
import { CSP, HANDLED, json, readBody, Router, sendFile, trusted } from "./http.ts";
import { listModels, locate, PROVIDER_NAME, PROVIDERS, readUsage, signedIn, signIn, type ModelOffer, type ProviderId, type UsageWindow } from "./providers/index.ts";
import { noteRoutes } from "./notes.ts";
import { idOf as id, textOf as text, topicBy } from "./params.ts";
import { prefsOf, setPrefs } from "./prefs.ts";
import { progressRoutes } from "./progress.ts";
import { searchRoutes } from "./search.ts";
import { Librarian } from "./sources/librarian.ts";
import { saveOutline, type NewSkill, type NewStage } from "./tutor/plan.ts";
import { Planner } from "./tutor/planner.ts";
import { load, pasted, pdf, searchPassages, store } from "./sources/library.ts";
import { callTool, describe, Refused } from "./tools.ts";
import { openQuestion, openSession } from "./tutor/state.ts";
import { Tutor, type Act } from "./tutor/tutor.ts";
import { exportTopic, olderMessages, skillEvidence, slim, topicRow, topicView } from "./view.ts";
import { RESTART, Workshop } from "./workshop/workshop.ts";

const db = openDb();
const app = new App(db), tutor = new Tutor(app), planner = new Planner(app, tutor), librarian = new Librarian(app), workshop = new Workshop(app), maker = new Maker(app);
if (!PREVIEW) backup(db, "daily");
const BOOT = randomUUID();
// What conversations left behind when the app ended without a goodbye.
for (const f of readdirSync(dataFolder("run"))) if (/^(agy-|system-)/.test(f)) rmSync(join(dataFolder("run"), f), { recursive: true, force: true });

// ── Accounts: what is installed, signed in and left of the plan ───────────────

interface Known { installed: boolean; signedIn: boolean | null; usage: UsageWindow[]; models: ModelOffer[]; checked: number; busy: string; error: string }
const known = new Map<string, Known>();
const facts = (id: string) => {
  if (!known.has(id)) known.set(id, { installed: true, signedIn: null, usage: [], models: JSON.parse(db.setting(`models.${id}`) ?? "[]"), checked: 0, busy: "", error: "" });
  return known.get(id)!;
};
async function refresh(id: string, force = false) {
  const a = app.accounts().find((x) => x.id === id), k = facts(id);
  if (!a || k.busy || (!force && Date.now() - k.checked < 5 * 60_000)) return;
  k.busy = "Checking";
  app.emit({ type: "accounts" });
  try {
    k.error = "";
    k.installed = !!(await locate(a.provider));
    k.signedIn = k.installed && (await signedIn(a));
    if (k.signedIn) {
      const [usage, models] = await Promise.allSettled([readUsage(a), listModels(a)]);
      if (usage.status === "fulfilled") k.usage = usage.value;
      if (models.status === "fulfilled" && models.value.length) { k.models = models.value; db.setSetting(`models.${id}`, JSON.stringify(k.models)); }
      else if (models.status === "rejected") k.error = String(models.reason?.message ?? models.reason);
    }
  } catch (e) { k.error = e instanceof Error ? e.message : String(e); }
  Object.assign(k, { busy: "", checked: Date.now() });
  app.emit({ type: "accounts" });
}
const accountsView = () => app.accounts().map((a) => ({ ...a, own: !!a.home, providerName: PROVIDER_NAME[a.provider], ...facts(a.id) }));

// ── Routes ────────────────────────────────────────────────────────────────────

const r = new Router();
const topic = (s: string): Row => topicBy(db, s);
for (const mount of [noteRoutes, cardRoutes, searchRoutes, progressRoutes, additionRoutes]) mount(r, app);
makerRoutes(r, app, maker);
const choiceOf = (c: any): Choice => ({ accountId: app.account(text(c?.accountId)).id, model: String(c?.model ?? ""), effort: String(c?.effort ?? "") });

r.on("GET", "/api/health", () => ({ app: "elenchus", ok: true, boot: BOOT }));
r.on("GET", "/api/state", () => ({
  boot: BOOT, preview: PREVIEW, accounts: accountsView(), prefs: prefsOf(db), cards: cardCounts(db),
  topics: db.all("SELECT * FROM topics ORDER BY touched_at DESC").map((t) => topicRow(app, tutor, planner, t)),
  choices: { tutor: app.choice("tutor"), planner: app.choice("planner"), librarian: app.choice("librarian"), builder: app.choice("builder") },
  ownChoices: { planner: !!db.setting("choice.planner"), librarian: !!db.setting("choice.librarian"), builder: !!db.setting("choice.builder") },
  workshop: { ideas: db.get("SELECT count(*) n FROM proposals WHERE state='suggested'")!.n, ready: db.get("SELECT count(*) n FROM proposals WHERE state='ready'")!.n, building: db.get("SELECT count(*) n FROM proposals WHERE state='building'")!.n },
}));

r.on("PATCH", "/api/prefs", ({ body }) => { const next = setPrefs(db, body); app.emit({ type: "accounts" }); return next; });

r.on("POST", "/api/topics", async ({ body }) => {
  const title = text(body.title, 300).trim();
  if (!title) throw new Refused("Say what you want to learn.");
  const topicId = tutor.create({ title, goal: String(body.goal ?? ""), background: String(body.background ?? ""), target: Number(body.target), plan: !!body.plan, hoursWeek: hours(body.hoursWeek) });
  if (body.choice) { const c = choiceOf(body.choice); db.update("topics", topicId, { account_id: c.accountId, model: c.model, effort: c.effort }); }
  let problem = "";
  if (body.url) await load(String(body.url)).then((l) => store(db, topicId, l, { addedBy: "learner" })).catch((e: Error) => { problem = e.message; });
  if (body.plan && !body.hold) planner.start(topicId);
  else if (!body.hold) tutor.act(topicId, { type: "go" });
  app.emit({ type: "topics" });
  return { id: topicId, problem };
});
r.on("GET", "/api/topics/:id", ({ params, query }) => { const v = topicView(app, tutor, planner, topic(params[0]).id)!; return slim({ ...v, search: librarian.view(v.id) }, query.get("known")); });
r.on("PATCH", "/api/topics/:id", ({ params, body }) => {
  const t = topic(params[0]), row: Row = {};
  if (typeof body.draft === "string") row.draft = text(body.draft);
  if (typeof body.title === "string" && body.title.trim()) row.title = body.title.trim().slice(0, 300);
  if (typeof body.goal === "string") row.goal = body.goal;
  if (typeof body.background === "string") row.background = body.background;
  if (typeof body.manner === "string") row.manner = body.manner.trim().slice(0, 4000);
  if (body.target === 4 || body.target === 5) row.target = body.target;
  if ("hoursWeek" in body) row.hours_week = hours(body.hoursWeek);
  if (["active", "archived"].includes(body.state)) row.state = body.state === "active" && t.mastered_at ? "mastered" : body.state;
  if (body.choice === null) Object.assign(row, { account_id: null, model: null, effort: null });
  else if (body.choice) { const c = choiceOf(body.choice); Object.assign(row, { account_id: c.accountId, model: c.model, effort: c.effort }); }
  if (row.target && row.target > t.target && t.state === "mastered") row.state = "active";
  db.update("topics", t.id, row);
  if (Object.keys(row).some((k) => k !== "draft")) { app.topicChanged(t.id); app.emit({ type: "topics" }); }
  return {};
});
r.on("DELETE", "/api/topics/:id", ({ params }) => {
  const t = topic(params[0]);
  if (tutor.live(t.id).busy) throw new Refused("The tutor is still answering. Stop it first.");
  tutor.drop(t.id); librarian.stop(t.id); planner.stop(t.id);
  backup(db, "before-update");
  const files = db.all("SELECT file FROM sources WHERE topic_id=? AND file<>''", t.id).map((s) => s.file as string);
  db.run("DELETE FROM topics WHERE id=?", t.id);
  for (const f of files) if (!db.get("SELECT 1 FROM sources WHERE file=?", f)) rmSync(dataPath("files", basename(f)), { force: true });
  app.emit({ type: "topics" });
  return {};
});
r.on("POST", "/api/topics/:id/act", ({ params, body }) => {
  const t = topic(params[0]);
  const act = body as Act;
  if (act.type === "answer") {
    text(act.text, 60_000);
    act.images = (act.images ?? []).map((f) => basename(String(f))).filter((f) => existsSync(dataPath("files", f))).slice(0, 6);
    if (act.confidence && !["a guess", "fairly sure", "certain"].includes(act.confidence)) act.confidence = undefined;
  }
  tutor.act(t.id, act);
  if (act.type === "finish") { planner.keepAhead(t.id); setTimeout(() => workshop.maybeScout(), 60_000).unref(); }
  return {};
});
r.on("POST", "/api/topics/:id/stop", ({ params }) => { tutor.stop(topic(params[0]).id); return {}; });
r.on("POST", "/api/topics/:id/takeback", ({ params }) => tutor.takeBack(topic(params[0]).id));
r.on("GET", "/api/topics/:id/older", ({ params, query }) => olderMessages(db, topic(params[0]).id, Number(query.get("before")) || 0));
r.on("PUT", "/api/topics/:id/map", ({ params, body }) => {
  const t = topic(params[0]);
  if (openSession(db, t.id)?.mode === "assessment") throw new Refused("The map can't change during the assessment.");
  const units = (Array.isArray(body.units) ? body.units : []).map((u: any) => ({
    id: u.id, title: text(u.title, 200).trim() || "Unit", later: !!u.later,
    skills: (Array.isArray(u.skills) ? u.skills : []).map((s: any) => ({ id: s.id, title: text(s.title, 300).trim(), description: String(s.description ?? "") })).filter((s: any) => s.title),
  }));
  if (!units.some((u: any) => u.skills.length)) throw new Refused("The map needs at least one skill.");
  tutor.remap(t.id, units);
  return {};
});

// The learning plan
const hours = (v: unknown) => { const n = Number(v); return v === null || v === "" || !Number.isFinite(n) || n <= 0 ? null : Math.min(n, 100); };
r.on("POST", "/api/topics/:id/plan", ({ params, body }) => {
  const t = topic(params[0]), choice = body.choice ? choiceOf(body.choice) : undefined;
  if (openSession(db, t.id)?.mode === "assessment") throw new Refused("The plan can't change during an assessment.");
  if (body.wish !== undefined && t.plan_state === "asking") throw new Refused("Answer the planner's questions first.");
  planner.start(t.id, { choice, wish: body.wish === undefined ? undefined : text(body.wish, 4000) });
  return {};
});
r.on("POST", "/api/topics/:id/plan/answers", ({ params, body }) => { planner.answer(topic(params[0]).id, Array.isArray(body.answers) ? body.answers : []); return {}; });
r.on("POST", "/api/topics/:id/plan/stop", ({ params }) => { planner.stop(topic(params[0]).id); return {}; });
r.on("POST", "/api/topics/:id/plan/agree", ({ params }) => { tutor.agree(topic(params[0]).id); return {}; });
r.on("PUT", "/api/topics/:id/outline", ({ params, body }) => {
  const t = topic(params[0]);
  if (planner.busy(t.id)) throw new Refused("The planner is at work. Wait for it, or stop it first.");
  const stages: NewStage[] = (Array.isArray(body.stages) ? body.stages : []).map((s: any) => ({
    id: s.id, title: text(s.title, 200).trim() || "Stage", outcome: String(s.outcome ?? "").slice(0, 1000),
    units: (Array.isArray(s.units) ? s.units : []).filter((u: any) => String(u.title ?? "").trim()).map((u: any) => ({ id: u.id, title: String(u.title).trim().slice(0, 200), aim: String(u.aim ?? "").slice(0, 1000) })),
  }));
  if (!stages.some((s) => s.units.length)) throw new Refused("A plan needs at least one unit.");
  tutor.changed(t.id, () => saveOutline(db, t.id, stages, "learner"));
  return {};
});
r.on("PUT", "/api/topics/:id/units/:unit", ({ params, body }) => {
  const t = topic(params[0]);
  if (openSession(db, t.id)?.mode === "assessment") throw new Refused("The plan can't change during an assessment.");
  const skills: NewSkill[] = (Array.isArray(body.skills) ? body.skills : []).map((s: any) => ({
    id: s.id, title: text(s.title, 300).trim(), description: String(s.description ?? "").slice(0, 2000),
    steps: (Array.isArray(s.steps) ? s.steps : []).map((x: any) => String(x).trim().slice(0, 500)).filter(Boolean).slice(0, 20),
  })).filter((s: NewSkill) => s.title);
  if (!skills.length) throw new Refused("A unit needs at least one skill. To remove the unit, change the outline.");
  tutor.rewrite(t.id, id(params[1]), { title: text(body.title, 200), aim: String(body.aim ?? "").slice(0, 1000), skills });
  return {};
});
r.on("GET", "/api/topics/:id/export", ({ params, res }) => {
  const t = topic(params[0]);
  res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(t.title.replace(/[\\/:*?"<>|]/g, " ").trim())}.md` });
  res.end(exportTopic(db, t.id));
  return HANDLED;
});
/** A source or the notebook was opened while a question is waiting: the answer is then not from memory. */
r.on("POST", "/api/topics/:id/opened", ({ params }) => {
  const t = topic(params[0]), q = openQuestion(db, t.id);
  if (openSession(db, t.id)?.mode === "assessment") throw new Refused("Sources stay closed during the assessment.");
  db.update("topics", t.id, { read_at: now() });
  if (q?.state === "open" && !q.opened_book) { db.update("questions", q.id, { opened_book: 1 }); app.topicChanged(t.id); }
  return {};
});
/** A source or the notebook is in view. A review question that follows soon counts as helped. */
r.on("POST", "/api/topics/:id/reading", ({ params }) => { db.update("topics", topic(params[0]).id, { read_at: now() }); return {}; });
r.on("GET", "/api/skills/:id", ({ params }) => skillEvidence(db, id(params[0])) ?? {});

// Sources
r.on("POST", "/api/topics/:id/sources", async ({ params, body }) => {
  const t = topic(params[0]);
  const l = body.url ? await load(text(body.url, 4000)).catch((e: Error) => { throw new Refused(e.message); }) : await pasted(String(body.title ?? ""), text(body.text, 5_000_000));
  if (!body.url && !l.doc.words) throw new Refused("Paste some text first.");
  const source = store(db, t.id, l, { addedBy: "learner" });
  app.topicChanged(t.id);
  return { id: source };
});
r.on("POST", "/api/topics/:id/pdf", async ({ params, query, raw }) => {
  const t = topic(params[0]);
  const l = await pdf(raw, "", query.get("name") ?? "").catch((e: Error) => { throw new Refused(e.message); });
  const source = store(db, t.id, l, { addedBy: "learner" });
  app.topicChanged(t.id);
  return { id: source, words: l.doc.words };
});
r.on("POST", "/api/topics/:id/search", ({ params, body }) => { librarian.start(topic(params[0]).id, String(body.wish ?? "").slice(0, 2000)); return {}; });
r.on("POST", "/api/topics/:id/search/stop", ({ params }) => { librarian.stop(topic(params[0]).id); return {}; });
r.on("GET", "/api/topics/:id/find", ({ params, query }) => searchPassages(db, topic(params[0]).id, query.get("q") ?? "", 12).map((h) => ({ ...h, text: h.text.slice(0, 260) })));
r.on("GET", "/api/sources", () => db.all("SELECT s.id, s.topic_id, s.kind, s.title, s.url, s.byline, s.why, s.state, s.words, s.opened_at, s.created_at, t.title topic FROM sources s JOIN topics t ON t.id=s.topic_id WHERE s.state='ready' ORDER BY s.id DESC"));
const source = (s: string): Row => { const x = db.get("SELECT * FROM sources WHERE id=?", id(s)); if (!x) throw new Refused("This source doesn't exist."); return x; };
r.on("GET", "/api/sources/:id", ({ params }) => {
  const s = source(params[0]);
  if (openSession(db, s.topic_id)?.mode === "assessment") throw new Refused("Sources stay closed during the assessment.");
  if (!s.opened_at && s.state === "ready") db.update("sources", s.id, { opened_at: now() });
  const { file, outline, ...rest } = s;
  return { ...rest, hasFile: !!file, outline: JSON.parse(outline) };
});
r.on("GET", "/api/sources/:id/file", ({ params, req, res }) => {
  const s = source(params[0]);
  if (!s.file || !sendFile({ req, res }, dataFolder("files"), basename(s.file), { "content-disposition": "inline", "cache-control": "private, max-age=3600" })) throw new Refused("The file is gone.");
  return HANDLED;
});
r.on("PATCH", "/api/sources/:id", ({ params, body }) => {
  const s = source(params[0]), row: Row = {};
  if (body.state === "ready") row.state = "ready";
  if (typeof body.title === "string" && body.title.trim()) row.title = body.title.trim().slice(0, 300);
  if (typeof body.place === "string") row.place = body.place.slice(0, 60);
  db.update("sources", s.id, row);
  if (row.state || row.title) app.topicChanged(s.topic_id);
  return {};
});
r.on("DELETE", "/api/sources/:id", ({ params }) => {
  const s = source(params[0]);
  db.run("DELETE FROM sources WHERE id=?", s.id);
  if (s.file) rmSync(dataPath("files", basename(s.file)), { force: true });
  app.topicChanged(s.topic_id);
  return {};
});

// What the tutor keeps about the learner
r.on("GET", "/api/profile", () => db.all("SELECT * FROM profile ORDER BY id DESC"));
r.on("POST", "/api/profile", ({ body }) => { const t = text(body.text, 2000).trim(); if (t) db.insert("profile", { text: t, created_at: now() }); return {}; });
r.on("DELETE", "/api/profile/:id", ({ params }) => { db.run("DELETE FROM profile WHERE id=?", id(params[0])); return {}; });

// Pictures in answers
const IMAGES: [string, (b: Buffer) => boolean][] = [
  [".png", (b) => b.subarray(0, 4).toString("hex") === "89504e47"], [".jpg", (b) => b.subarray(0, 3).toString("hex") === "ffd8ff"],
  [".gif", (b) => b.subarray(0, 4).toString("latin1") === "GIF8"], [".webp", (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP"],
];
r.on("POST", "/api/images", ({ raw }) => {
  const kind = IMAGES.find(([, is]) => is(raw));
  if (!kind) throw new Refused("That isn't a picture the tutor can see. Use PNG, JPEG, GIF or WebP.");
  if (raw.length > 8_000_000) throw new Refused("The picture is larger than 8 MB.");
  const name = randomUUID() + kind[0];
  writeFileSync(dataPath("files", name), raw);
  return { name };
});
r.on("GET", "/api/images/:name", ({ params, req, res }) => {
  if (![".png", ".jpg", ".gif", ".webp"].includes(extname(params[0])) || !sendFile({ req, res }, dataFolder("files"), basename(params[0]), { "cache-control": "private, max-age=31536000" })) throw new Refused("This picture is gone.");
  return HANDLED;
});

// Accounts and models
r.on("POST", "/api/accounts/refresh", ({ body }) => { for (const a of app.accounts()) void refresh(a.id, !!body.force); return {}; });
r.on("POST", "/api/accounts", ({ body }) => {
  const provider = body.provider as ProviderId;
  if (!PROVIDERS.includes(provider)) throw new Refused("Choose Claude, Codex or Antigravity.");
  const name = text(body.name, 60).trim() || `${PROVIDER_NAME[provider]} ${app.accounts().filter((a) => a.provider === provider).length + 1}`;
  const key = `${provider}-${randomUUID().slice(0, 8)}`;
  db.run("INSERT INTO accounts(id,provider,name,home,position) VALUES (?,?,?,?,?)", key, provider, name, dataFolder("accounts", key), 10);
  void startSignIn(key);
  return { id: key };
});
async function startSignIn(key: string) {
  const a = app.accounts().find((x) => x.id === key), k = facts(key);
  if (!a || k.busy) return;
  Object.assign(k, { busy: "Sign in in the browser window", error: "" });
  app.emit({ type: "accounts" });
  const done = await signIn(a).catch((e: Error) => ({ ok: false, message: e.message }));
  Object.assign(k, { busy: "", error: done.ok ? "" : done.message });
  await refresh(key, true);
  if (!done.ok) { k.error = done.message; app.emit({ type: "accounts" }); }
}
r.on("POST", "/api/accounts/:id/signin", ({ params }) => { void startSignIn(params[0]); return {}; });
r.on("PATCH", "/api/accounts/:id", ({ params, body }) => { db.update("accounts", params[0], { name: text(body.name, 60).trim() || "Account" }); app.emit({ type: "accounts" }); return {}; });
r.on("DELETE", "/api/accounts/:id", ({ params }) => {
  const a = app.accounts().find((x) => x.id === params[0]);
  if (!a?.home) throw new Refused("The first account of each kind belongs to the tool itself and stays.");
  db.run("DELETE FROM accounts WHERE id=?", a.id);
  db.run("UPDATE topics SET account_id=NULL, model=NULL, effort=NULL WHERE account_id=?", a.id);
  for (const role of ["tutor", "planner", "librarian", "builder"]) if (JSON.parse(db.setting(`choice.${role}`) ?? "{}").accountId === a.id) db.run("DELETE FROM settings WHERE key=?", `choice.${role}`);
  // Only a sign-in the app itself made, inside its own folder.
  if (a.home.startsWith(join(DATA_DIR, "accounts"))) rmSync(a.home, { recursive: true, force: true });
  known.delete(a.id);
  app.emit({ type: "accounts" });
  return {};
});
r.on("PUT", "/api/choice/:role", ({ params, body }) => {
  const role = params[0] as Role;
  if (!["tutor", "planner", "librarian", "builder"].includes(role)) throw new Refused("Unknown role.");
  if (body.choice === null) db.run("DELETE FROM settings WHERE key=?", `choice.${role}`);
  else db.setSetting(`choice.${role}`, JSON.stringify(choiceOf(body.choice)));
  app.emit({ type: "accounts" });
  return {};
});

// Workshop
r.on("GET", "/api/workshop", () => ({ ...workshop.view(), last: db.setting("scout.last") ?? "" }));
r.on("POST", "/api/workshop", ({ body }) => ({ id: workshop.propose(String(body.title ?? ""), String(body.idea ?? "")) }));
r.on("PATCH", "/api/workshop/:id", ({ params, body }) => { workshop.edit(id(params[0]), body); return {}; });
r.on("POST", "/api/workshop/scout", ({ body }) => { workshop.scout(String(body.wish ?? "").slice(0, 2000)); return {}; });
r.on("PUT", "/api/workshop/auto", ({ body }) => { db.setSetting("scout.auto", body.on ? "1" : "0"); app.emit({ type: "workshop" }); return {}; });
r.on("GET", "/api/workshop/:id/diff", async ({ params }) => ({ diff: (await workshop.diff(id(params[0]))).slice(0, 600_000) }));
r.on("POST", "/api/workshop/:id/build", ({ params, body }) => { workshop.build(id(params[0]), String(body.wish ?? "")); return {}; });
r.on("POST", "/api/workshop/:id/stop", ({ params }) => { workshop.stop(id(params[0])); return {}; });
r.on("POST", "/api/workshop/:id/preview", async ({ params }) => ({ url: await workshop.preview(id(params[0])) }));
r.on("POST", "/api/workshop/preview/stop", () => { workshop.stopPreview(); return {}; });
r.on("POST", "/api/workshop/:id/apply", async ({ params }) => {
  if (tutor.busyCount() || planner.busyCount() || maker.busy()) throw new Refused("An agent is at work. Wait for it, because applying restarts the app.");
  await workshop.apply(id(params[0]));
  return {};
});
r.on("POST", "/api/workshop/:id/revert", async ({ params }) => {
  if (tutor.busyCount() || planner.busyCount() || maker.busy()) throw new Refused("An agent is at work. Wait for it, because this restarts the app.");
  await workshop.revert(id(params[0]));
  return {};
});
r.on("POST", "/api/workshop/:id/dismiss", async ({ params }) => { await workshop.dismiss(id(params[0])); return {}; });
r.on("POST", "/api/workshop/:id/restore", ({ params }) => { workshop.restore(id(params[0])); return {}; });

// ── Server ────────────────────────────────────────────────────────────────────

/** Agents reach their tools here, with the token of their own conversation. */
async function agentCall(req: IncomingMessage, res: ServerResponse, path: string) {
  const grant = app.grant(/^Bearer (\w+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "");
  if (!grant) return json(res, 401, { error: "This conversation is over." });
  const body = JSON.parse((await readBody(req, 2_000_000)).toString("utf8") || "{}");
  if (path === "/agent/tools") return json(res, 200, { tools: describe(grant.tools) });
  if (path === "/agent/call") return json(res, 200, await callTool(grant.tools, String(body.name), body.args, grant.call));
  json(res, 404, {});
}

function events(req: IncomingMessage, res: ServerResponse) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
  res.write(`data: ${JSON.stringify({ type: "hello", boot: BOOT })}\n\n`);
  const off = app.listen((e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
  const beat = setInterval(() => res.write(": \n\n"), 20_000);
  req.on("close", () => { off(); clearInterval(beat); });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost"), path = url.pathname;
  try {
    if (req.method === "POST" && path.startsWith("/agent/")) return await agentCall(req, res, path);
    if (!trusted(req, app.port)) return json(res, 403, { error: "Only the app's own page can do this." });
    if (path === "/api/events") return events(req, res);
    if (path.startsWith("/api/")) {
      const hit = r.find(req.method ?? "GET", path);
      if (!hit) return json(res, 404, { error: "There is nothing here." });
      const raw = req.method === "GET" ? Buffer.alloc(0) : await readBody(req, 120_000_000);
      const body = (req.headers["content-type"] ?? "").includes("json") && raw.length ? JSON.parse(raw.toString("utf8")) : {};
      const out = await hit.run({ params: hit.params, query: url.searchParams, body, raw, req, res });
      if (out !== HANDLED && !res.headersSent) json(res, 200, out ?? {});
      return;
    }
    // A tool the learner added. It runs closed off, see TOOL_CSP.
    const panel = /^\/panel\/(\d+)$/.exec(path);
    if (panel) {
      const a = additionBy(db, panel[1]);
      if (a.kind !== "tool") return json(res, 404, { error: "There is nothing here." });
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": TOOL_CSP, "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" });
      return void res.end(toolPage(a.body));
    }
    const headers = { "content-security-policy": CSP, "referrer-policy": "strict-origin-when-cross-origin" };
    if (path !== "/" && sendFile({ req, res }, join(ROOT, "dist"), decodeURIComponent(path.slice(1)), { ...headers, "cache-control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" })) return;
    if (extname(path)) return json(res, 404, { error: "There is nothing here." });
    const page = join(ROOT, "dist", "index.html");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", ...headers });
    res.end(existsSync(page) ? readFileSync(page) : "The interface isn't built yet. Run: npm run build");
  } catch (e) {
    const mine = e instanceof Refused;
    if (!mine) { console.error(`[${req.method} ${path}]`, e); db.event("failure", null, `${req.method} ${path}: ${e instanceof Error ? e.message : e}`); }
    if (!res.headersSent) json(res, mine ? 400 : 500, { error: e instanceof Error ? e.message : String(e) });
    else res.end();
  }
});
server.requestTimeout = 0;

let leaving = false;
function leave(code: number) {
  if (leaving) return;
  leaving = true;
  workshop.stopPreview();
  app.closeAgents();
  server.closeAllConnections();
  server.close();
  // The command line tools get a moment to end by themselves.
  setTimeout(() => { try { db.close(); } catch {} process.exit(code); }, 1800);
}
workshop.restart = () => { app.emit({ type: "restarting" }); setTimeout(() => leave(process.env.ELENCHUS_LAUNCHED ? RESTART : 0), 300); };
process.on("SIGINT", () => leave(0));
process.on("SIGTERM", () => leave(0));
if (process.env.ELENCHUS_LAUNCHED && !PREVIEW) process.stdin.on("end", () => leave(0)).on("error", () => leave(0)).resume();

server.on("error", (e: NodeJS.ErrnoException) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is taken by another program. Set another one in config.json.` : e.message);
  process.exit(1);
});
server.listen(PORT, "127.0.0.1", () => {
  if (!process.env.ELENCHUS_LAUNCHED || PREVIEW) console.log(`Elenchus listens at http://127.0.0.1:${PORT}`);
  if (!PREVIEW) for (const a of app.accounts()) void refresh(a.id);
});
