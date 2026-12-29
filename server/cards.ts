import type { App } from "./app.ts";
import { now, type Db, type Row } from "./db.ts";
import type { Router } from "./http.ts";
import { coveredTopics, idOf, topicBy } from "./params.ts";
import { prefsOf } from "./prefs.ts";
import { Refused } from "./tools.ts";
import { choices, dayOf, plan, sameAnswer, SLIPS, type Rating } from "../shared/cards.ts";
import { cardsIn } from "../shared/markup.ts";

/**
 * Memory cards for what has to be known by heart: words, names, notation. They work without any account.
 * The learner judges them alone, so they never move the level of a skill.
 */

const stateOf = (c: Row) => ({ stability: c.stability as number | null, difficulty: c.difficulty as number | null, lastAt: c.last_at as string | null });
const cardView = (c: Row, at: Date, retention: number) => ({
  id: c.id as number, topicId: c.topic_id as number, topic: (c.topic ?? "") as string, noteId: c.note_id as number | null, note: (c.note ?? "") as string, front: c.front as string, back: c.back as string, origin: c.origin as string, state: c.state as string,
  fresh: !c.reps, dueAt: c.due_at as string | null, reps: c.reps as number, lapses: c.lapses as number, slips: c.lapses >= SLIPS, choices: choices(stateOf(c), at, retention),
});
export type CardView = ReturnType<typeof cardView>;
const LIST = "SELECT c.*, t.title topic, n.title note FROM cards c JOIN topics t ON t.id=c.topic_id LEFT JOIN notes n ON n.id=c.note_id";

/** Keeps the cards of a note the way the note says. A card keeps its schedule while its front stays the same. */
export function syncCards(db: Db, noteId: number) {
  const n = db.get("SELECT * FROM notes WHERE id=?", noteId);
  if (!n) return;
  const wanted = cardsIn(n.text), have = db.all("SELECT * FROM cards WHERE note_id=?", noteId), kept = new Set<number>();
  for (const w of wanted) {
    const same = have.find((h) => !kept.has(h.id) && h.front.toLowerCase() === w.front.toLowerCase()) ?? have.find((h) => !kept.has(h.id) && h.back === w.back && !wanted.some((x) => x.front.toLowerCase() === h.front.toLowerCase()));
    if (same) { kept.add(same.id); if (same.front !== w.front || same.back !== w.back || same.state === "gone") db.update("cards", same.id, { ...w, state: same.state === "gone" ? "active" : same.state, updated_at: now() }); }
    else kept.add(db.insert("cards", { topic_id: n.topic_id, note_id: noteId, ...w, created_at: now(), updated_at: now() }));
  }
  // A card that was learned is put away and not deleted: the line may come back while the note is being edited.
  for (const h of have) if (!kept.has(h.id)) { if (h.reps) db.update("cards", h.id, { state: "gone" }); else db.run("DELETE FROM cards WHERE id=?", h.id); }
}

export function addCard(db: Db, topicId: number, c: { front: string; back: string; skillId?: number | null; origin?: string }): number {
  const front = c.front.trim(), back = c.back.trim();
  if (!front || !back) throw new Refused("A card needs both sides.");
  if (front.length > 5000 || back.length > 10_000) throw new Refused("That is too long for a card.");
  const same = db.get("SELECT id, state FROM cards WHERE topic_id=? AND lower(front)=lower(?)", topicId, front);
  if (same) { db.update("cards", same.id, { back, state: "active", updated_at: now() }); return same.id; }
  return db.insert("cards", { topic_id: topicId, front, back, skill_id: c.skillId ?? null, origin: c.origin ?? "learner", created_at: now(), updated_at: now() });
}

/** How many new cards still fit into today. */
function room(db: Db, at: Date) {
  const since = new Date(dayOf(at)).toISOString();
  return Math.max(0, prefsOf(db).newCards - (db.get("SELECT count(DISTINCT card_id) n FROM card_reviews r WHERE r.created_at>=? AND NOT EXISTS (SELECT 1 FROM card_reviews o WHERE o.card_id=r.card_id AND o.created_at<?)", since, since)!.n as number));
}
export function cardCounts(db: Db, at = new Date()) {
  const byTopic: Record<number, { due: number; fresh: number }> = {};
  for (const c of db.all("SELECT c.topic_id, sum(c.reps>0 AND c.due_at<=?) due, sum(c.reps=0) fresh FROM cards c JOIN topics t ON t.id=c.topic_id WHERE c.state='active' AND t.state<>'archived' GROUP BY c.topic_id", at.toISOString())) byTopic[c.topic_id] = { due: c.due, fresh: c.fresh };
  const left = room(db, at), all = Object.values(byTopic);
  return { byTopic, due: all.reduce((n, c) => n + c.due, 0), fresh: Math.min(left, all.reduce((n, c) => n + c.fresh, 0)) };
}

/** Today's round: what is due, the most forgotten first, with new cards mixed in. */
function round(db: Db, topicId: number | null, at: Date) {
  const { retention } = prefsOf(db), hidden = coveredTopics(db), where = "c.state='active' AND t.state<>'archived' AND (?1 IS NULL OR c.topic_id=?1)";
  const due = db.all(`${LIST} WHERE ${where} AND c.reps>0 AND c.due_at<=?2 ORDER BY c.due_at LIMIT 300`, topicId, at.toISOString()), fresh = db.all(`${LIST} WHERE ${where} AND c.reps=0 ORDER BY c.id LIMIT ?2`, topicId, room(db, at));
  const all = [...due], every = Math.max(1, Math.floor(due.length / Math.max(1, fresh.length)));
  fresh.forEach((c, i) => all.splice(Math.min(all.length, (i + 1) * (every + 1) - 1), 0, c));
  const open = all.filter((c) => !hidden.has(c.topic_id));
  return { cards: open.map((c) => cardView(c, at, retention / 100)), covered: all.length - open.length };
}

export function rate(db: Db, id: number, rating: Rating, at = new Date()) {
  const c = db.get("SELECT * FROM cards WHERE id=?", id);
  if (!c) throw new Refused("This card doesn't exist any more.");
  const p = plan(stateOf(c), rating, at, prefsOf(db).retention / 100);
  db.tx(() => {
    db.insert("card_reviews", { card_id: id, rating, days: p.days, created_at: at.toISOString(), before: JSON.stringify({ stability: c.stability, difficulty: c.difficulty, due_at: c.due_at, last_at: c.last_at, reps: c.reps, lapses: c.lapses }) });
    db.update("cards", id, { stability: p.stability, difficulty: p.difficulty, due_at: p.dueAt, last_at: at.toISOString(), reps: c.reps + 1, lapses: c.lapses + (rating === 1 && c.reps ? 1 : 0) });
    // The back of a card was in view, so a review question that follows soon isn't from memory.
    db.update("topics", c.topic_id, { read_at: now() });
  });
  return cardView({ ...c, ...db.get(`${LIST} WHERE c.id=?`, id)! }, at, prefsOf(db).retention / 100);
}
/** Takes the last answer back. */
export function unrate(db: Db): number {
  const last = db.get("SELECT * FROM card_reviews ORDER BY id DESC LIMIT 1");
  if (!last || Date.now() - Date.parse(last.created_at) > 3600_000) throw new Refused("There is nothing to take back.");
  db.tx(() => { db.update("cards", last.card_id, JSON.parse(last.before)); db.run("DELETE FROM card_reviews WHERE id=?", last.id); });
  return last.card_id;
}

export function cardRoutes(r: Router, app: App) {
  const { db } = app;
  const card = (v: string): Row => { const c = db.get("SELECT * FROM cards WHERE id=?", idOf(v)); if (!c) throw new Refused("This card doesn't exist any more."); return c; };
  const changed = (topicId: number) => { app.topicChanged(topicId); };
  r.on("GET", "/api/cards", ({ query }) => {
    const { retention } = prefsOf(db), hidden = coveredTopics(db), at = new Date();
    return db.all(`${LIST} WHERE c.state<>'gone' AND (?1 IS NULL OR c.topic_id=?1) ORDER BY c.id DESC LIMIT 2000`, Number(query.get("topic")) || null).filter((c) => !hidden.has(c.topic_id)).map((c) => cardView(c, at, retention / 100));
  });
  r.on("GET", "/api/cards/round", ({ query }) => round(db, Number(query.get("topic")) || null, new Date()));
  r.on("POST", "/api/topics/:id/cards", ({ params, body }) => { const t = topicBy(db, params[0]), id = addCard(db, t.id, { front: String(body.front ?? ""), back: String(body.back ?? "") }); changed(t.id); return { id }; });
  r.on("PATCH", "/api/cards/:id", ({ params, body }) => {
    const c = card(params[0]), row: Row = { updated_at: now() };
    if (c.note_id && (body.front !== undefined || body.back !== undefined)) throw new Refused("This card stands in a note. Change it there.");
    if (typeof body.front === "string" && body.front.trim()) row.front = body.front.trim();
    if (typeof body.back === "string" && body.back.trim()) row.back = body.back.trim();
    if (["active", "paused"].includes(body.state)) row.state = body.state;
    db.update("cards", c.id, row);
    changed(c.topic_id);
    return {};
  });
  r.on("DELETE", "/api/cards/:id", ({ params }) => { const c = card(params[0]); if (c.note_id) throw new Refused("This card stands in a note. Remove its line there."); db.run("DELETE FROM cards WHERE id=?", c.id); changed(c.topic_id); return {}; });
  r.on("POST", "/api/cards/:id/rate", ({ params, body }) => {
    const c = card(params[0]), rating = Number(body.rating);
    if (![1, 2, 3, 4].includes(rating)) throw new Refused("Choose one of the four answers.");
    const next = rate(db, c.id, rating as Rating);
    app.emit({ type: "topics" });
    return next;
  });
  /** What the learner typed, compared with the back. They still judge it themselves; this only spares them the obvious. */
  r.on("POST", "/api/cards/:id/check", async ({ params, body }) => {
    const c = card(params[0]), answer = String(body.answer ?? "").trim().slice(0, 4000);
    if (!answer) throw new Refused("Write something first.");
    return { match: sameAnswer(answer, c.back) ? "right" : await app.jev.compare(c.front, c.back, answer) };
  });
  r.on("POST", "/api/cards/undo", () => { const id = unrate(db); app.emit({ type: "topics" }); return { id }; });
}
