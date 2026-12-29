import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { additionBy, additionRoutes, toolPage, TOOL_CSP } from "./additions/additions.ts";
import { Maker, makerRoutes } from "./additions/maker.ts";
import { App } from "./app.ts";
import { cardCounts, cardRoutes } from "./cards.ts";
import { dataFolder, dataPath, PORT, PREVIEW, ROOT } from "./config.ts";
import { backup, now, openDb, type Row } from "./db.ts";
import { CSP, HANDLED, json, readBody, Router, sendFile, trusted } from "./http.ts";
import { noteRoutes } from "./notes.ts";
import { chatBy, idOf as id, textOf as text, topicBy } from "./params.ts";
import { bookRoutes } from "./sources/books.ts";
import { choiceFrom, rosterRoutes } from "./roster.ts";
import { todayRoutes } from "./today.ts";
import { ankiRoutes } from "./anki.ts";
import { aboutRoutes } from "./about.ts";
import { prefsOf, setPrefs } from "./prefs.ts";
import { progressRoutes } from "./progress.ts";
import { searchRoutes } from "./search.ts";
import { Librarian } from "./sources/librarian.ts";
import { saveOutline, type NewSkill, type NewStage } from "./tutor/plan.ts";
import { Planner } from "./tutor/planner.ts";
import { load, store } from "./sources/library.ts";
import { callTool, describe, Refused } from "./tools.ts";
import { openQuestions, openSession } from "./tutor/state.ts";
import { CHAT_KINDS, Tutor, type Act } from "./tutor/tutor.ts";
import { exportTopic, olderMessages, skillEvidence, slim, topicRow, topicView } from "./view.ts";
import { RESTART, Workshop } from "./workshop/workshop.ts";

const db = openDb();
const app = new App(db), tutor = new Tutor(app), planner = new Planner(app, tutor), librarian = new Librarian(app), workshop = new Workshop(app), maker = new Maker(app);
if (!PREVIEW) backup(db, "daily");
const BOOT = randomUUID();
// What conversations left behind when the app ended without a goodbye.
for (const f of readdirSync(dataFolder("run"))) if (/^(agy-|system-)/.test(f)) rmSync(join(dataFolder("run"), f), { recursive: true, force: true });

// ── Routes ────────────────────────────────────────────────────────────────────

const r = new Router();
const topic = (s: string): Row => topicBy(db, s);
for (const mount of [noteRoutes, cardRoutes, ankiRoutes, searchRoutes, progressRoutes, todayRoutes, additionRoutes, rosterRoutes, bookRoutes, aboutRoutes]) mount(r, app);
makerRoutes(r, app, maker);
const choiceOf = (c: unknown) => choiceFrom(app, c);

r.on("GET", "/api/health", () => ({ app: "elenchus", ok: true, boot: BOOT }));
r.on("GET", "/api/state", () => ({
  boot: BOOT, preview: PREVIEW, accounts: app.roster.view(), auto: app.roster.preview(), jev: app.jev.on, prefs: prefsOf(db), cards: cardCounts(db),
  topics: db.all("SELECT * FROM topics ORDER BY touched_at DESC").map((t) => topicRow(app, tutor, planner, t)),
  choices: { tutor: app.choice("tutor"), planner: app.choice("planner"), librarian: app.choice("librarian"), builder: app.choice("builder") },
  ownChoices: { tutor: !!db.setting("choice.tutor"), planner: !!db.setting("choice.planner"), librarian: !!db.setting("choice.librarian"), builder: !!db.setting("choice.builder") },
  workshop: { ideas: db.get("SELECT count(*) n FROM proposals WHERE state='suggested'")!.n, ready: db.get("SELECT count(*) n FROM proposals WHERE state='ready'")!.n, building: db.get("SELECT count(*) n FROM proposals WHERE state='building'")!.n },
}));

r.on("PATCH", "/api/prefs", ({ body }) => { const next = setPrefs(db, body); app.emit({ type: "accounts" }); return next; });

r.on("POST", "/api/topics", async ({ body }) => {
  const title = text(body.title, 300).trim();
  if (!title) throw new Refused("Say what you want to learn.");
  const topicId = tutor.create({ title, goal: String(body.goal ?? ""), background: String(body.background ?? ""), target: Number(body.target), plan: !!body.plan, hoursWeek: hours(body.hoursWeek), until: dayFrom(body.until), asking: body.asking });
  if (body.choice) { const c = choiceOf(body.choice); db.update("topics", topicId, { account_id: c.accountId, model: c.model, effort: c.effort }); }
  let problem = "";
  if (body.url) await load(String(body.url)).then((l) => store(db, topicId, l, { addedBy: "learner" })).catch((e: Error) => { problem = e.message; });
  if (body.plan && !body.hold) planner.start(topicId);
  else if (!body.hold) tutor.act(topicId, { type: "go" });
  app.emit({ type: "topics" });
  return { id: topicId, problem };
});
r.on("GET", "/api/topics/:id", ({ params, query }) => { const at = topic(params[0]).id, v = topicView(app, tutor, planner, at, chatBy(db, at, query.get("chat")))!; app.roster.freshen(); return slim({ ...v, search: librarian.view(v.id) }, query.get("known")); });
r.on("PATCH", "/api/topics/:id", ({ params, body }) => {
  const t = topic(params[0]), row: Row = {};
  if (typeof body.draft === "string") { const chat = chatBy(db, t.id, body.chat); if (chat) db.update("chats", chat, { draft: text(body.draft) }); else row.draft = text(body.draft); }
  if (typeof body.title === "string" && body.title.trim()) row.title = body.title.trim().slice(0, 300);
  if (typeof body.goal === "string") row.goal = body.goal;
  if (typeof body.background === "string") row.background = body.background;
  if (typeof body.manner === "string") row.manner = body.manner.trim().slice(0, 4000);
  if (body.target === 4 || body.target === 5) row.target = body.target;
  if ("hoursWeek" in body) row.hours_week = hours(body.hoursWeek);
  if ("until" in body) row.until = dayFrom(body.until);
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
  if (tutor.busyIn(t.id)) throw new Refused("The tutor is still answering. Stop it first.");
  tutor.drop(t.id); librarian.stop(t.id); planner.stop(t.id);
  if (db.get("SELECT 1 FROM messages WHERE topic_id=? UNION ALL SELECT 1 FROM notes WHERE topic_id=? UNION ALL SELECT 1 FROM units WHERE topic_id=? LIMIT 1", t.id, t.id, t.id)) backup(db, "before-update");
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
    act.files = (Array.isArray(act.files) ? act.files : []).map(Number).filter(Number.isInteger);
    if (act.confidence && !["a guess", "fairly sure", "certain"].includes(act.confidence)) act.confidence = undefined;
  }
  tutor.act(t.id, act, chatBy(db, t.id, body.chat));
  if (act.type === "finish") { planner.keepAhead(t.id); setTimeout(() => workshop.maybeScout(), 60_000).unref(); }
  return {};
});
r.on("POST", "/api/topics/:id/stop", ({ params, body }) => { const at = topic(params[0]).id; tutor.stop(at, chatBy(db, at, body.chat)); return {}; });
r.on("POST", "/api/topics/:id/takeback", ({ params, body }) => { const at = topic(params[0]).id; return tutor.takeBack(at, chatBy(db, at, body.chat)); });
r.on("GET", "/api/topics/:id/older", ({ params, query }) => { const at = topic(params[0]).id; return olderMessages(db, at, chatBy(db, at, query.get("chat")), Number(query.get("before")) || 0); });

// Other chats next to the lessons
r.on("POST", "/api/topics/:id/chats", ({ params, body }) => {
  const at = topic(params[0]).id, chat = tutor.open(at, { kind: CHAT_KINDS.find((k) => k === body.kind), title: String(body.title ?? ""), skill: Number(body.skill) || undefined });
  // The pupil speaks first. In a talk the learner does.
  if (body.kind === "teach") tutor.act(at, { type: "go" }, chat);
  return { id: chat };
});
r.on("PATCH", "/api/topics/:id/chats/:chat", ({ params, body }) => {
  const at = topic(params[0]).id, chat = chatBy(db, at, id(params[1]));
  if (typeof body.title === "string" && body.title.trim()) db.update("chats", chat, { title: body.title.trim().slice(0, 120) });
  if (body.state === "closed") tutor.close(at, chat);
  if (body.state === "open") db.update("chats", chat, { state: "open" });
  app.topicChanged(at);
  app.emit({ type: "topics" });
  return {};
});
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
/** A day as 2027-06-30. */
const dayFrom = (v: unknown) => (typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
const hours = (v: unknown) => { const n = Number(v); return v === null || v === "" || !Number.isFinite(n) || n <= 0 ? null : Math.min(n, 100); };
r.on("POST", "/api/topics/:id/plan", ({ params, body }) => {
  const t = topic(params[0]), choice = body.choice ? choiceOf(body.choice) : undefined;
  if (openSession(db, t.id)?.mode === "assessment") throw new Refused("The plan can't change during an assessment.");
  if (body.wish !== undefined && t.plan_state === "asking") throw new Refused("Answer the planner's questions first.");
  planner.start(t.id, { choice, wish: body.wish === undefined ? undefined : text(body.wish, 4000), asking: body.asking });
  return {};
});
/** A proposal from the talk about the plan. */
r.on("POST", "/api/topics/:id/changes/:change", ({ params, body }) => { planner.decide(topic(params[0]).id, id(params[1]), body.yes === true); return {}; });
/** The plan is to follow books or texts that are in the library. */
r.on("POST", "/api/topics/:id/plan/books", ({ params, body }) => {
  const t = topic(params[0]), books = (Array.isArray(body.books) ? body.books : []).map(Number).filter(Number.isInteger);
  if (!books.length) throw new Refused("Say which book.");
  if (openSession(db, t.id)?.mode === "assessment") throw new Refused("The plan can't change during an assessment.");
  planner.follow(t.id, books, { choice: body.choice ? choiceOf(body.choice) : undefined, asking: body.asking });
  return {};
});
r.on("POST", "/api/topics/:id/plan/answers", ({ params, body }) => { planner.answer(topic(params[0]).id, Array.isArray(body.answers) ? body.answers : [], ["more", "enough"].includes(body.then) ? body.then : undefined); return {}; });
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
  const t = topic(params[0]), open = openQuestions(db, t.id).filter((q) => !q.opened_book);
  if (openSession(db, t.id)?.mode === "assessment") throw new Refused("Sources stay closed during the assessment.");
  db.update("topics", t.id, { read_at: now() });
  for (const q of open) db.update("questions", q.id, { opened_book: 1 });
  if (open.length) app.topicChanged(t.id);
  return {};
});
/** A source or the notebook is in view. A review question that follows soon counts as helped. */
r.on("POST", "/api/topics/:id/reading", ({ params }) => { db.update("topics", topic(params[0]).id, { read_at: now() }); return {}; });
r.on("GET", "/api/skills/:id", ({ params }) => skillEvidence(db, id(params[0])) ?? {});

// Material: see server/sources/books.ts for what is read and marked in it
r.on("POST", "/api/topics/:id/search", ({ params, body }) => { librarian.start(topic(params[0]).id, String(body.wish ?? "").slice(0, 2000)); return {}; });
r.on("POST", "/api/topics/:id/search/stop", ({ params }) => { librarian.stop(topic(params[0]).id); return {}; });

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
      const raw = req.method === "GET" ? Buffer.alloc(0) : await readBody(req, 500_000_000);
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
    // What the PDF reader needs for old fonts and scanned pages.
    const pdfjs = /^\/pdfjs\/((?:wasm|cmaps|standard_fonts|iccs)\/[\w.+-]+)$/.exec(path);
    if (pdfjs && sendFile({ req, res }, join(ROOT, "node_modules", "pdfjs-dist"), pdfjs[1], { "cache-control": "public, max-age=86400" })) return;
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
  if (!PREVIEW) for (const a of app.accounts()) void app.roster.refresh(a.id);
});
