import type { App } from "./app.ts";
import { now, type Db } from "./db.ts";
import type { Router } from "./http.ts";
import { idOf, textOf } from "./params.ts";
import { ABOUT } from "../shared/about.ts";

/** What is known about the learner in every topic: what they say themselves, and what tutors have noticed. */

export type About = Record<string, string>;
export const aboutOf = (db: Db): About => JSON.parse(db.setting("about") ?? "{}");
/** As agents read it. */
export function learnerLines(db: Db): string[] {
  const said = aboutOf(db);
  return [...ABOUT.filter((q) => said[q.key]).map((q) => `${q.short}: ${said[q.key]}`), ...db.all("SELECT text FROM profile ORDER BY id DESC LIMIT 25").reverse().map((p) => p.text as string)];
}

export function aboutRoutes(r: Router, app: App) {
  const { db } = app;
  r.on("GET", "/api/about", () => aboutOf(db));
  r.on("PUT", "/api/about", ({ body }) => {
    const next = aboutOf(db);
    for (const q of ABOUT) if (typeof body[q.key] === "string") { const v = body[q.key].trim().slice(0, 1500); if (v) next[q.key] = v; else delete next[q.key]; }
    db.setSetting("about", JSON.stringify(next));
    app.emit({ type: "accounts" });
    return next;
  });
  r.on("GET", "/api/profile", () => db.all("SELECT * FROM profile ORDER BY id DESC"));
  r.on("POST", "/api/profile", ({ body }) => { const t = textOf(body.text, 2000).trim(); if (t) db.insert("profile", { text: t, created_at: now() }); return {}; });
  r.on("DELETE", "/api/profile/:id", ({ params }) => { db.run("DELETE FROM profile WHERE id=?", idOf(params[0])); return {}; });
}
