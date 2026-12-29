import { Script } from "node:vm";
import type { App } from "../app.ts";
import { now, type Db, type Row } from "../db.ts";
import type { Router } from "../http.ts";
import { idOf, textOf, topicBy } from "../params.ts";
import { Refused } from "../tools.ts";

/**
 * What the learner adds to the app without changing its code. Kept with their data, so it works at
 * once, without a build or a restart, and stays when the app is updated:
 *   look     a stylesheet over the app's own
 *   command  words of their own that the tutor follows, one click away
 *   tool     a small interactive page beside the lesson or on Today, closed off from everything else
 * What needs the app's code goes through the workshop instead.
 */
export type Kind = "look" | "command" | "tool";
export interface Settings {
  /** command: only while a question waits, or always. */
  when?: "question" | "always";
  /** tool: where it stands. */
  place?: "beside" | "today";
  /** tool: it shows facts, explanations or results, so opening it while a question waits counts as opening a source. */
  material?: boolean;
}
export interface NewAddition { kind: Kind; name: string; description?: string; body: string; settings?: Settings; topicId?: number | null }

const LIMITS: Record<Kind, number> = { look: 60_000, command: 4000, tool: 400_000 };

/** Says what is wrong with it, in words that an agent can act on. */
export function check(a: NewAddition): NewAddition {
  const name = a.name.replace(/\s+/g, " ").trim().slice(0, 60), body = a.body.trim();
  if (!name) throw new Refused("It needs a name.");
  if (!body) throw new Refused("It is empty.");
  if (body.length > LIMITS[a.kind]) throw new Refused(`That is too long: ${body.length} characters, and at most ${LIMITS[a.kind]} are possible.`);
  if (a.kind === "look") checkCss(body);
  if (a.kind === "tool") checkHtml(body);
  return { ...a, name, body, description: (a.description ?? "").trim().slice(0, 400) };
}
function checkCss(css: string) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  if (/<\/?style/i.test(css)) throw new Refused("Only the rules themselves, without a style tag.");
  if (/@import/i.test(bare)) throw new Refused("Styles can't load other files. Put all rules in here.");
  if (/url\(\s*(?!["']?data:)/i.test(css.replace(/\/\*[\s\S]*?\*\//g, ""))) throw new Refused("Styles can't load pictures or fonts from elsewhere. Use a data: address, or do without.");
  let depth = 0;
  for (const c of bare) { if (c === "{") depth++; else if (c === "}" && --depth < 0) break; }
  if (depth) throw new Refused("The braces don't match.");
}
function checkHtml(html: string) {
  if (/<(iframe|object|embed|base|form|meta)\b/i.test(html)) throw new Refused("A tool can't contain iframe, object, embed, base, form or meta. Handle input with scripts.");
  const outside = /<(?:script|link|img|audio|video|source)\b[^>]*\b(?:src|href)\s*=\s*["']?\s*(?!data:|blob:|#)[^"'\s>]+/i.exec(html) ?? /\b(?:fetch|importScripts|import)\s*\(\s*["'`]https?:|new\s+(?:WebSocket|EventSource|XMLHttpRequest)\b|@import\b/i.exec(html);
  if (outside) throw new Refused(`A tool has no connection to the internet or to the app's files, so this can't work: ${outside[0].slice(0, 120)}. Put everything it needs into it.`);
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/type\s*=\s*["']?(?!text\/javascript|module)[\w/+-]+/i.test(m[1])) continue;
    if (/type\s*=\s*["']?module/i.test(m[1])) throw new Refused("Use a plain script, not a module.");
    // Reads the script without running it.
    try { new Script(`(async () => {${m[2]}\n})`); } catch (e) { throw new Refused(`The script has a mistake: ${(e as Error).message}`); }
  }
}

export const additionView = (a: Row) => ({
  id: a.id as number, kind: a.kind as Kind, name: a.name as string, description: a.description as string, topicId: a.topic_id as number | null, topic: (a.topic ?? null) as string | null, settings: JSON.parse(a.settings) as Settings,
  on: a.state === "on", problem: a.problem as string, updatedAt: a.updated_at as string, earlier: (a.earlier ?? 0) as number,
  // Tools are large and are fetched by their frame. The others are needed at once.
  body: a.kind === "tool" ? "" : a.body as string,
});
export type AdditionView = ReturnType<typeof additionView>;
const LIST = "SELECT a.*, t.title topic, (SELECT count(*) FROM addition_history h WHERE h.addition_id=a.id) earlier FROM additions a LEFT JOIN topics t ON t.id=a.topic_id";
export const additionsOf = (db: Db) => db.all(`${LIST} ORDER BY a.kind, a.name, a.id`).map(additionView);
/** The ones that count in one topic. */
export const additionsFor = (db: Db, topicId: number, kind: Kind) => db.all("SELECT * FROM additions WHERE kind=? AND state='on' AND (topic_id IS NULL OR topic_id=?) ORDER BY name", kind, topicId);
export const additionBy = (db: Db, v: unknown): Row => { const a = db.get(`${LIST} WHERE a.id=?`, idOf(v)); if (!a) throw new Refused("This addition doesn't exist any more."); return a; };

export function addAddition(db: Db, a: NewAddition): number {
  const c = check(a);
  return db.insert("additions", { kind: c.kind, name: c.name, description: c.description ?? "", topic_id: c.topicId ?? null, body: c.body, settings: JSON.stringify(c.settings ?? {}), created_at: now(), updated_at: now() });
}
/** Every change keeps the version before it. */
export function changeAddition(db: Db, id: number, more: Partial<Pick<NewAddition, "name" | "description" | "body" | "settings">>) {
  const a = additionBy(db, id), next = check({ kind: a.kind, name: more.name ?? a.name, description: more.description ?? a.description, body: more.body ?? a.body, settings: { ...JSON.parse(a.settings), ...more.settings } });
  db.tx(() => {
    if (next.body !== a.body) {
      db.insert("addition_history", { addition_id: id, name: a.name, description: a.description, body: a.body, settings: a.settings, created_at: a.updated_at });
      db.run("DELETE FROM addition_history WHERE addition_id=? AND id NOT IN (SELECT id FROM addition_history WHERE addition_id=? ORDER BY id DESC LIMIT 20)", id, id);
    }
    db.update("additions", id, { name: next.name, description: next.description ?? "", body: next.body, settings: JSON.stringify(next.settings), problem: "", updated_at: now() });
  });
}
export function goBack(db: Db, id: number) {
  const h = db.get("SELECT * FROM addition_history WHERE addition_id=? ORDER BY id DESC LIMIT 1", id);
  if (!h) throw new Refused("There is no earlier version.");
  db.tx(() => { db.update("additions", id, { name: h.name, description: h.description, body: h.body, settings: h.settings, problem: "", updated_at: now() }); db.run("DELETE FROM addition_history WHERE id=?", h.id); });
}

/** A tool may run scripts and nothing else: no network, no access to the app, its page or its data. */
export const TOOL_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; worker-src blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
/** What a tool finds around itself. The page answers these messages in web/src/additions.tsx. */
export const toolPage = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
:root { --bg: #1f1f21; --field: #29292c; --line: #2b2b2e; --edge: #3d3d42; --hover: #2d2d31; --txt: #ececef; --dim: #9f9fa9; --purple: #b49afc; --ink: #1c1628; --mint: #74d4aa; --amber: #ebbb78; --blue: #82b9ed; --red: #ff898b; color-scheme: dark; }
* { box-sizing: border-box; } html { overflow: auto hidden; background: var(--bg); color: var(--txt); font: 14px/1.5 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; } body { margin: 0; padding: 14px; overflow-wrap: anywhere; }
button, input, select, textarea { font: inherit; color: inherit; background: var(--field); border: 1px solid var(--edge); border-radius: 8px; padding: 6px 11px; } button { cursor: pointer; } button:hover { background: var(--hover); } button.go { background: var(--purple); border-color: var(--purple); color: var(--ink); font-weight: 600; }
input[type=range], input[type=checkbox], input[type=radio] { padding: 0; accent-color: var(--purple); } canvas, svg { max-width: 100%; } :focus-visible { outline: 2px solid var(--purple); outline-offset: 1px; } a { color: var(--purple); }
</style><script>
const elenchus = (() => {
  const say = (what, more) => parent.postMessage({ elenchus: what, ...more }, "*"), listeners = [];
  let begin; const ready = new Promise((r) => { begin = r; });
  addEventListener("message", (e) => {
    if (e.source !== parent || !e.data || !e.data.elenchus) return;
    const { elenchus: what, theme, data } = e.data;
    if (theme) { for (const [k, v] of Object.entries(theme)) document.documentElement.style.setProperty(k, v); }
    if (what === "start") begin(data);
    if (what === "data") for (const f of listeners) f(data);
  });
  addEventListener("error", (e) => say("error", { message: e.message + (e.lineno ? " (line " + e.lineno + ")" : "") }));
  addEventListener("unhandledrejection", (e) => say("error", { message: String((e.reason && e.reason.message) || e.reason) }));
  addEventListener("DOMContentLoaded", () => { const tell = () => { const height = Math.ceil(document.body.getBoundingClientRect().height); document.documentElement.style.overflowY = height > 2900 ? "auto" : ""; say("height", { height }); }; new ResizeObserver(tell).observe(document.body); tell(); say("hello"); });
  return { ready, keep: (value) => say("keep", { value: JSON.stringify(value) }), write: (text) => say("write", { text: String(text) }), note: (title, text) => say("note", { title: String(title), text: String(text) }), onData: (f) => listeners.push(f) };
})();
</script></head><body>${body}</body></html>`;

export function additionRoutes(r: Router, app: App) {
  const { db } = app, changed = () => app.emit({ type: "additions" });
  r.on("GET", "/api/additions/:id", ({ params }) => { const a = additionBy(db, params[0]); return { ...additionView(a), body: a.body as string }; });
  r.on("POST", "/api/additions", ({ body }) => {
    if (!["look", "command", "tool"].includes(body.kind)) throw new Refused("Unknown kind.");
    const id = addAddition(db, { kind: body.kind, name: textOf(body.name, 200), description: String(body.description ?? ""), body: textOf(body.body, 500_000), settings: settingsOf(body.settings), topicId: body.topicId ? topicBy(db, body.topicId).id : null });
    changed();
    return { id };
  });
  r.on("PATCH", "/api/additions/:id", ({ params, body }) => {
    const a = additionBy(db, params[0]);
    if (typeof body.on === "boolean") db.update("additions", a.id, { state: body.on ? "on" : "off" });
    if (body.body !== undefined || body.name !== undefined || body.settings !== undefined) changeAddition(db, a.id, { name: body.name, description: body.description, body: body.body, settings: body.settings && settingsOf(body.settings) });
    changed();
    return {};
  });
  r.on("DELETE", "/api/additions/:id", ({ params }) => { db.run("DELETE FROM additions WHERE id=?", additionBy(db, params[0]).id); changed(); return {}; });
  r.on("POST", "/api/additions/:id/back", ({ params }) => { goBack(db, additionBy(db, params[0]).id); changed(); return {}; });
  /** What a tool wants to find again the next time. */
  r.on("GET", "/api/additions/:id/kept", ({ params }) => ({ value: additionBy(db, params[0]).kept }));
  r.on("PUT", "/api/additions/:id/kept", ({ params, body }) => { db.update("additions", additionBy(db, params[0]).id, { kept: textOf(body.value, 300_000) }); return {}; });
  r.on("POST", "/api/additions/:id/problem", ({ params, body }) => { const a = additionBy(db, params[0]), message = textOf(body.message, 5000).slice(0, 500); if (a.problem !== message) { db.update("additions", a.id, { problem: message }); changed(); } return {}; });
}
const settingsOf = (s: any): Settings => ({ ...(["question", "always"].includes(s?.when) ? { when: s.when } : {}), ...(["beside", "today"].includes(s?.place) ? { place: s.place } : {}), ...(typeof s?.material === "boolean" ? { material: s.material } : {}) });
