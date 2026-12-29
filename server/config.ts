import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

/** The folder that holds the app's own source. */
export const ROOT = resolve(import.meta.dirname, "..");
/** Everything the learner owns: database, documents, backups. Never part of the source. */
export const DATA_DIR = resolve(process.env.ELENCHUS_DATA || join(ROOT, "data"));

interface Settings { port?: number; toolDirs?: string[] }
const read = (name: string): Settings => (existsSync(join(ROOT, name)) ? JSON.parse(readFileSync(join(ROOT, name), "utf8")) : {});
/** What belongs to this computer only stands in config.local.json, which git ignores. */
const shared = read("config.json"), local = read("config.local.json"), file: Settings = { ...shared, ...local };

export const PORT = Number(process.env.ELENCHUS_PORT || file.port || 4317);
export const TOOL_DIRS = [...(shared.toolDirs ?? ["tools"]), ...(local.toolDirs ?? [])].map((d) => (isAbsolute(d) ? d : join(ROOT, d)));
/** A preview of a proposed change: it runs on copied data and cannot change the app itself. */
export const PREVIEW = process.env.ELENCHUS_PREVIEW === "1";

export function dataPath(...parts: string[]): string {
  const dir = join(DATA_DIR, ...parts.slice(0, -1));
  mkdirSync(dir, { recursive: true });
  return join(DATA_DIR, ...parts);
}
export function dataFolder(...parts: string[]): string {
  const dir = join(DATA_DIR, ...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
}
