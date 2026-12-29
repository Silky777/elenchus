import type { App } from "./app.ts";
import type { Db } from "./db.ts";
import type { Router } from "./http.ts";
import { coveredTopics } from "./params.ts";
import { noteTitle } from "../shared/markup.ts";

/** One search over everything: topics, skills, notes, sources, cards and what was said, also years ago. */
export interface Hit { type: "topic" | "skill" | "note" | "source" | "message" | "card"; id: number; topicId: number; topic: string; title: string; text: string; anchor?: string; at?: string; /** The chat in which it was said. 0 stands for the lessons. */ chat?: number }

const EACH = 8;
export function searchAll(db: Db, q: string): { hits: Hit[]; covered: string[] } {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length || q.trim().length < 2) return { hits: [], covered: [] };
  const like = words.map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`), all = (column: string) => words.map(() => `${column} LIKE ? ESCAPE '\\'`).join(" AND ");
  const hidden = coveredTopics(db), open = (r: { topic_id: number }) => !hidden.has(r.topic_id);
  const around = (t: string) => { const flat = t.replace(/\s+/g, " "), at = Math.max(0, flat.toLowerCase().indexOf(words[0]) - 50); return `${at ? "…" : ""}${flat.slice(at, at + 170)}${flat.length > at + 170 ? "…" : ""}`; };
  const hits: Hit[] = [];
  for (const t of db.all(`SELECT id, title, goal FROM topics WHERE ${all("title || ' ' || goal")} ORDER BY touched_at DESC LIMIT ?`, ...like, EACH)) hits.push({ type: "topic", id: t.id, topicId: t.id, topic: "", title: t.title, text: around(t.goal) });
  for (const s of db.all(`SELECT s.id, s.topic_id, s.title, s.description, t.title topic FROM skills s JOIN topics t ON t.id=s.topic_id WHERE s.retired=0 AND ${all("s.title || ' ' || s.description")} LIMIT ?`, ...like, EACH)) hits.push({ type: "skill", id: s.id, topicId: s.topic_id, topic: s.topic, title: s.title, text: around(s.description) });
  for (const n of db.all(`SELECT n.*, t.title topic FROM notes n JOIN topics t ON t.id=n.topic_id WHERE ${all("n.title || ' ' || n.text || ' ' || n.quote")} ORDER BY n.updated_at DESC LIMIT 60`, ...like).filter((n) => open(n as { topic_id: number })).slice(0, EACH)) hits.push({ type: "note", id: n.id, topicId: n.topic_id, topic: n.topic, title: noteTitle(n as { text: string }), text: around(n.text || n.quote), at: n.updated_at });
  for (const c of db.all(`SELECT c.*, t.title topic FROM cards c JOIN topics t ON t.id=c.topic_id WHERE c.state<>'gone' AND c.note_id IS NULL AND ${all("c.front || ' ' || c.back")} ORDER BY c.id DESC LIMIT 60`, ...like).filter((c) => open(c as { topic_id: number })).slice(0, 5)) hits.push({ type: "card", id: c.id, topicId: c.topic_id, topic: c.topic, title: c.front.slice(0, 120), text: around(c.back) });
  // The full text of sources has an index of its own.
  const match = (q.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8).map((w) => `"${w}"*`).join(" ");
  if (match) {
    const seen = new Set<number>();
    for (const p of db.all(`SELECT p.source_id, p.topic_id, p.anchor, p.heading, p.text, s.title, t.title topic FROM passages_fts f JOIN passages p ON p.id=f.rowid JOIN sources s ON s.id=p.source_id JOIN topics t ON t.id=p.topic_id WHERE passages_fts MATCH ? AND s.state='ready' ORDER BY rank LIMIT 60`, match).filter((p) => open(p as { topic_id: number }))) {
      if (seen.has(p.source_id) || seen.size >= EACH) continue;
      seen.add(p.source_id);
      hits.push({ type: "source", id: p.source_id, topicId: p.topic_id, topic: p.topic, title: p.title, text: `${p.heading && p.heading !== p.title ? `${p.heading}: ` : ""}${around(p.text)}`, anchor: p.anchor });
    }
  }
  const said = db.all(`SELECT m.id, m.topic_id, m.role, m.text, m.created_at, t.title topic, x.chat_id chat FROM messages m JOIN topics t ON t.id=m.topic_id LEFT JOIN sessions x ON x.id=m.session_id WHERE m.role IN ('learner','tutor') AND ${all("m.text")} ORDER BY m.id DESC LIMIT 60`, ...like);
  const asked = db.all(`SELECT m.id, m.topic_id, 'tutor' role, q.prompt text, m.created_at, t.title topic, x.chat_id chat FROM questions q JOIN messages m ON m.session_id=q.session_id AND m.role='tutor' AND json_extract(m.data,'$.questionId')=q.id JOIN topics t ON t.id=q.topic_id LEFT JOIN sessions x ON x.id=q.session_id WHERE ${all("q.prompt")} ORDER BY q.id DESC LIMIT 60`, ...like);
  const messages = new Map([...said, ...asked].filter((m) => open(m as { topic_id: number })).map((m) => [m.id as number, m]));
  for (const m of [...messages.values()].sort((a, b) => b.id - a.id).slice(0, 12)) hits.push({ type: "message", id: m.id, topicId: m.topic_id, topic: m.topic, title: m.role === "tutor" ? "Tutor" : "You", text: around(m.text), at: m.created_at, chat: m.chat ?? 0 });
  return { hits, covered: db.all("SELECT id, title FROM topics").filter((t) => hidden.has(t.id)).map((t) => t.title as string) };
}
export const searchRoutes = (r: Router, app: App) => r.on("GET", "/api/search", ({ query }) => searchAll(app.db, query.get("q") ?? ""));
