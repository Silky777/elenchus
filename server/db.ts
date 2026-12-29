import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { dataFolder, dataPath } from "./config.ts";

/**
 * Migrations only ever add. Each entry runs once, in order, and is never edited afterwards,
 * so an older copy of the app can still open the database after a rollback.
 */
const MIGRATIONS = [
  `
  CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE accounts(id TEXT PRIMARY KEY, provider TEXT NOT NULL, name TEXT NOT NULL, home TEXT, position INTEGER NOT NULL DEFAULT 0);

  CREATE TABLE topics(
    id INTEGER PRIMARY KEY, title TEXT NOT NULL, goal TEXT NOT NULL DEFAULT '', background TEXT NOT NULL DEFAULT '',
    target INTEGER NOT NULL DEFAULT 4, state TEXT NOT NULL DEFAULT 'active', focus_skill INTEGER,
    account_id TEXT, model TEXT, effort TEXT, draft TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, touched_at TEXT NOT NULL, mastered_at TEXT);
  CREATE TABLE units(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE,
    title TEXT NOT NULL, position INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'open');
  CREATE TABLE skills(
    id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, unit_id INTEGER NOT NULL REFERENCES units ON DELETE CASCADE,
    title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL,
    level INTEGER NOT NULL DEFAULT 0, held INTEGER NOT NULL DEFAULT 0, step INTEGER NOT NULL DEFAULT 0, due_at TEXT,
    retired INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE sessions(
    id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, mode TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'open', started_at TEXT NOT NULL, ended_at TEXT, handoff TEXT NOT NULL DEFAULT '', result TEXT, pending TEXT);
  CREATE TABLE messages(
    id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, session_id INTEGER NOT NULL REFERENCES sessions ON DELETE CASCADE,
    role TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
  CREATE INDEX messages_topic ON messages(topic_id, id);
  CREATE TABLE questions(
    id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, session_id INTEGER NOT NULL REFERENCES sessions ON DELETE CASCADE,
    skills TEXT NOT NULL, purpose TEXT NOT NULL, kind TEXT NOT NULL, prompt TEXT NOT NULL, format TEXT NOT NULL DEFAULT 'text',
    aided INTEGER NOT NULL DEFAULT 0, opened_book INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'open',
    answer_id INTEGER, confidence TEXT, created_at TEXT NOT NULL);
  CREATE INDEX questions_topic ON questions(topic_id, id);
  CREATE TABLE checks(
    id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, skill_id INTEGER NOT NULL REFERENCES skills ON DELETE CASCADE,
    session_id INTEGER NOT NULL, question_id INTEGER NOT NULL, answer_id INTEGER NOT NULL, verdict TEXT NOT NULL, kind TEXT NOT NULL, purpose TEXT NOT NULL,
    aided INTEGER NOT NULL, open_book INTEGER NOT NULL, confidence TEXT, quote TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
    level_before INTEGER NOT NULL, level_after INTEGER NOT NULL, created_at TEXT NOT NULL);
  CREATE INDEX checks_skill ON checks(skill_id, id);
  CREATE TABLE tellings(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, skill_id INTEGER NOT NULL, session_id INTEGER NOT NULL,
    reason TEXT NOT NULL, what TEXT NOT NULL, after_answer INTEGER NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE misconceptions(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, skill_id INTEGER, belief TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'open', resolution TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, resolved_at TEXT);
  CREATE TABLE profile(id INTEGER PRIMARY KEY, text TEXT NOT NULL, created_at TEXT NOT NULL);

  CREATE TABLE sources(
    id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, kind TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL DEFAULT '',
    byline TEXT NOT NULL DEFAULT '', why TEXT NOT NULL DEFAULT '', state TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', html TEXT NOT NULL DEFAULT '',
    file TEXT NOT NULL DEFAULT '', words INTEGER NOT NULL DEFAULT 0, outline TEXT NOT NULL DEFAULT '[]', added_by TEXT NOT NULL DEFAULT 'learner',
    created_at TEXT NOT NULL, opened_at TEXT, place TEXT NOT NULL DEFAULT '');
  CREATE INDEX sources_topic ON sources(topic_id);
  CREATE TABLE passages(id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL REFERENCES sources ON DELETE CASCADE, topic_id INTEGER NOT NULL,
    anchor TEXT NOT NULL, heading TEXT NOT NULL, text TEXT NOT NULL);
  CREATE INDEX passages_source ON passages(source_id, id);
  CREATE VIRTUAL TABLE passages_fts USING fts5(heading, text, content='passages', content_rowid='id', tokenize='porter unicode61');
  CREATE TRIGGER passages_in AFTER INSERT ON passages BEGIN INSERT INTO passages_fts(rowid, heading, text) VALUES (new.id, new.heading, new.text); END;
  CREATE TRIGGER passages_out AFTER DELETE ON passages BEGIN INSERT INTO passages_fts(passages_fts, rowid, heading, text) VALUES ('delete', old.id, old.heading, old.text); END;
  CREATE TABLE readings(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, source_id INTEGER NOT NULL REFERENCES sources ON DELETE CASCADE,
    anchor TEXT NOT NULL DEFAULT '', heading TEXT NOT NULL DEFAULT '', purpose TEXT NOT NULL, skill_id INTEGER, state TEXT NOT NULL DEFAULT 'assigned', created_at TEXT NOT NULL);
  CREATE TABLE notes(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'note', text TEXT NOT NULL DEFAULT '',
    quote TEXT NOT NULL DEFAULT '', source_id INTEGER, anchor TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

  CREATE TABLE proposals(
    id INTEGER PRIMARY KEY, title TEXT NOT NULL, problem TEXT NOT NULL DEFAULT '', idea TEXT NOT NULL DEFAULT '', origin TEXT NOT NULL, topic_id INTEGER,
    state TEXT NOT NULL DEFAULT 'suggested', branch TEXT NOT NULL DEFAULT '', base TEXT NOT NULL DEFAULT '', merged TEXT NOT NULL DEFAULT '',
    account_id TEXT, model TEXT, effort TEXT, report TEXT NOT NULL DEFAULT '', checks TEXT NOT NULL DEFAULT '[]', files TEXT NOT NULL DEFAULT '[]',
    problem_now TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE proposal_log(id INTEGER PRIMARY KEY, proposal_id INTEGER NOT NULL REFERENCES proposals ON DELETE CASCADE, role TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE events(id INTEGER PRIMARY KEY, name TEXT NOT NULL, topic_id INTEGER, detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
  CREATE INDEX events_name ON events(name, id);
  `,
  // When the learner last had a source or the notebook in front of them.
  "ALTER TABLE topics ADD COLUMN read_at TEXT",
  // The learning plan: stages hold units, units hold skills, skills hold steps.
  `
  CREATE TABLE stages(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE,
    title TEXT NOT NULL, outcome TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'open', passed_at TEXT);
  CREATE TABLE steps(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, skill_id INTEGER NOT NULL REFERENCES skills ON DELETE CASCADE,
    title TEXT NOT NULL, position INTEGER NOT NULL, shown_at TEXT, answer_id INTEGER);
  CREATE INDEX steps_skill ON steps(skill_id, position);
  CREATE INDEX steps_topic ON steps(topic_id);
  ALTER TABLE units ADD COLUMN stage_id INTEGER;
  ALTER TABLE units ADD COLUMN aim TEXT NOT NULL DEFAULT '';
  ALTER TABLE units ADD COLUMN journal TEXT NOT NULL DEFAULT '';
  ALTER TABLE questions ADD COLUMN step_id INTEGER;
  ALTER TABLE sessions ADD COLUMN stage_id INTEGER;
  ALTER TABLE sessions ADD COLUMN scope TEXT;
  ALTER TABLE topics ADD COLUMN plan_state TEXT NOT NULL DEFAULT 'none';
  ALTER TABLE topics ADD COLUMN plan_ok INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE topics ADD COLUMN plan TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE topics ADD COLUMN hours_week REAL;
  `,
  // For topics that run over years.
  `
  CREATE INDEX messages_session ON messages(session_id);
  CREATE INDEX checks_topic ON checks(topic_id, id);
  CREATE INDEX checks_session ON checks(session_id);
  CREATE INDEX skills_topic ON skills(topic_id);
  `,
  // The notebook with titles, memory cards, time spent, and what the learner adds to the app without changing its code.
  `
  ALTER TABLE notes ADD COLUMN title TEXT NOT NULL DEFAULT '';
  ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX notes_topic ON notes(topic_id, id);
  ALTER TABLE topics ADD COLUMN manner TEXT NOT NULL DEFAULT '';
  ALTER TABLE sessions ADD COLUMN minutes INTEGER;
  ALTER TABLE checks ADD COLUMN state_before TEXT;
  CREATE TABLE cards(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, skill_id INTEGER, note_id INTEGER,
    front TEXT NOT NULL, back TEXT NOT NULL, origin TEXT NOT NULL DEFAULT 'learner', state TEXT NOT NULL DEFAULT 'active',
    stability REAL, difficulty REAL, due_at TEXT, last_at TEXT, reps INTEGER NOT NULL DEFAULT 0, lapses INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX cards_topic ON cards(topic_id, state, due_at);
  CREATE INDEX cards_note ON cards(note_id);
  CREATE TABLE card_reviews(id INTEGER PRIMARY KEY, card_id INTEGER NOT NULL REFERENCES cards ON DELETE CASCADE, rating INTEGER NOT NULL, before TEXT NOT NULL, days REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
  CREATE INDEX card_reviews_card ON card_reviews(card_id, id);
  CREATE TABLE activity(day TEXT NOT NULL, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, seconds INTEGER NOT NULL, PRIMARY KEY(day, topic_id));
  CREATE TABLE additions(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', topic_id INTEGER REFERENCES topics ON DELETE CASCADE,
    body TEXT NOT NULL, settings TEXT NOT NULL DEFAULT '{}', state TEXT NOT NULL DEFAULT 'on', kept TEXT NOT NULL DEFAULT '', problem TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE addition_history(id INTEGER PRIMARY KEY, addition_id INTEGER NOT NULL REFERENCES additions ON DELETE CASCADE, name TEXT NOT NULL, description TEXT NOT NULL, body TEXT NOT NULL, settings TEXT NOT NULL, created_at TEXT NOT NULL);
  `,
  // Several chats in a topic (a session without one belongs to the lessons), books in parts, marks in what is read, books the tutor asks for,
  // what a skill builds on, a date to be done by, and how each model did its work.
  `
  CREATE TABLE chats(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, title TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'talk',
    state TEXT NOT NULL DEFAULT 'open', focus_skill INTEGER, draft TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, touched_at TEXT NOT NULL);
  CREATE INDEX chats_topic ON chats(topic_id, state);
  ALTER TABLE sessions ADD COLUMN chat_id INTEGER;
  CREATE INDEX sessions_topic ON sessions(topic_id, state);
  ALTER TABLE units ADD COLUMN demand INTEGER NOT NULL DEFAULT 2;
  ALTER TABLE units ADD COLUMN reading TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE topics ADD COLUMN until TEXT;
  CREATE TABLE skill_needs(skill_id INTEGER NOT NULL REFERENCES skills ON DELETE CASCADE, needs_id INTEGER NOT NULL REFERENCES skills ON DELETE CASCADE, PRIMARY KEY(skill_id, needs_id)) WITHOUT ROWID;
  CREATE INDEX skill_needs_back ON skill_needs(needs_id);
  CREATE TABLE parts(source_id INTEGER NOT NULL REFERENCES sources ON DELETE CASCADE, position INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', html TEXT NOT NULL, PRIMARY KEY(source_id, position)) WITHOUT ROWID;
  CREATE TABLE marks(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, source_id INTEGER NOT NULL REFERENCES sources ON DELETE CASCADE,
    anchor TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL DEFAULT -1, quote TEXT NOT NULL, colour TEXT NOT NULL DEFAULT 'yellow', note TEXT NOT NULL DEFAULT '', by TEXT NOT NULL DEFAULT 'learner', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX marks_source ON marks(source_id, id);
  CREATE TABLE wants(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, title TEXT NOT NULL, author TEXT NOT NULL DEFAULT '', edition TEXT NOT NULL DEFAULT '', why TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'open', source_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX wants_topic ON wants(topic_id, state);
  CREATE TABLE runs(id INTEGER PRIMARY KEY, role TEXT NOT NULL, topic_id INTEGER, account_id TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL DEFAULT '', power INTEGER NOT NULL DEFAULT 0, why TEXT NOT NULL DEFAULT '',
    seconds REAL, ok INTEGER, reason TEXT NOT NULL DEFAULT '', refused INTEGER NOT NULL DEFAULT 0, question_id INTEGER, overturned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
  CREATE INDEX runs_model ON runs(account_id, model, id);
  CREATE INDEX runs_question ON runs(question_id);
  `,
  // What a unit teaches of a book that the plan follows: [{source, section, title}].
  "ALTER TABLE units ADD COLUMN covers TEXT NOT NULL DEFAULT '[]'",
  // What was proposed while the plan was talked over. Nothing of it happens before the learner agrees.
  `
  CREATE TABLE plan_changes(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics ON DELETE CASCADE, chat_id INTEGER NOT NULL, title TEXT NOT NULL, why TEXT NOT NULL DEFAULT '', hours REAL NOT NULL DEFAULT 0,
    ops TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, decided_at TEXT);
  CREATE INDEX plan_changes_topic ON plan_changes(topic_id, state);
  `,
];

export type Row = Record<string, any>;

export class Db {
  raw: DatabaseSync;
  #statements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  #depth = 0;

  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    this.raw.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA synchronous=NORMAL;");
    const at = Number(this.get("PRAGMA user_version")!.user_version);
    for (let i = at; i < MIGRATIONS.length; i++) this.tx(() => { this.raw.exec(MIGRATIONS[i]); this.raw.exec(`PRAGMA user_version=${i + 1}`); });
  }
  #prepare(sql: string) {
    let s = this.#statements.get(sql);
    if (!s) this.#statements.set(sql, (s = this.raw.prepare(sql)));
    return s;
  }
  all<T = Row>(sql: string, ...args: SQLInputValue[]): T[] { return this.#prepare(sql).all(...args) as T[]; }
  get<T = Row>(sql: string, ...args: SQLInputValue[]): T | undefined { return this.#prepare(sql).get(...args) as T | undefined; }
  run(sql: string, ...args: SQLInputValue[]) { return this.#prepare(sql).run(...args); }
  insert(table: string, row: Record<string, SQLInputValue>): number {
    const keys = Object.keys(row);
    return Number(this.run(`INSERT INTO ${table}(${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`, ...Object.values(row)).lastInsertRowid);
  }
  update(table: string, id: number | string, row: Record<string, SQLInputValue>) {
    const keys = Object.keys(row);
    if (keys.length) this.run(`UPDATE ${table} SET ${keys.map((k) => `${k}=?`).join(",")} WHERE id=?`, ...Object.values(row), id);
  }
  /** All or nothing. Nested calls join the outer one. */
  tx<T>(work: () => T): T {
    if (this.#depth) return work();
    this.raw.exec("BEGIN IMMEDIATE");
    this.#depth++;
    try { const r = work(); this.raw.exec("COMMIT"); return r; }
    catch (e) { this.raw.exec("ROLLBACK"); throw e; }
    finally { this.#depth--; }
  }
  setting(key: string): string | null { return this.get<{ value: string }>("SELECT value FROM settings WHERE key=?", key)?.value ?? null; }
  setSetting(key: string, value: string) { this.run("INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key, value); }
  event(name: string, topicId: number | null = null, detail = "") {
    this.run("INSERT INTO events(name,topic_id,detail,created_at) VALUES (?,?,?,?)", name, topicId, detail.slice(0, 500), now());
  }
  close() { this.#statements.clear(); this.raw.close(); }
}

export const now = () => new Date().toISOString();

/** A complete copy of the database under data/backups. Keeps the newest ones of each kind. */
export function backup(db: Db, label: "daily" | "before-update", keep = 14): string {
  const dir = dataFolder("backups");
  const name = `${label}-${label === "daily" ? now().slice(0, 10) : now().replace(/[:.]/g, "-")}.db`;
  const path = join(dir, name);
  if (!existsSync(path)) db.raw.prepare("VACUUM INTO ?").run(path);
  const old = readdirSync(dir).filter((f) => f.startsWith(label) && f.endsWith(".db")).sort().slice(0, -keep);
  for (const f of old) rmSync(join(dir, f), { force: true });
  return path;
}

export const openDb = () => new Db(dataPath("learning.db"));
