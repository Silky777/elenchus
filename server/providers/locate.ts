import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { TOOL_DIRS } from "../config.ts";
import { run } from "./process.ts";
import type { ProviderId } from "./types.ts";

const EXE: Record<ProviderId, string> = { claude: "claude", codex: "codex", antigravity: "agy", omp: "omp" };
const found = new Map<ProviderId, string>();

/** On Windows npm puts only a script beside the programs, which can't be started directly. The program itself is inside the package. */
export function fromNpm(dir: string, name: string): string | null {
  const cpu = process.arch === "arm64" ? "arm64" : "x64", build = `${cpu === "arm64" ? "aarch64" : "x86_64"}-pc-windows-msvc`;
  const packages = join(dir, "node_modules"), inCodex = [`codex-win32-${cpu}`, "vendor", build, "bin", "codex.exe"];
  const places = name === "claude" ? [join(packages, "@anthropic-ai", "claude-code", "bin", "claude.exe")]
    : name === "codex" ? [join(packages, "@openai", "codex", "node_modules", "@openai", ...inCodex), join(packages, "@openai", ...inCodex)] : [];
  return places.find((p) => existsSync(p)) ?? null;
}

function onDisk(name: string): string | null {
  const file = process.platform === "win32" ? `${name}.exe` : name;
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const dirs = [...TOOL_DIRS, ...(process.env.PATH ?? "").split(delimiter), join(home, ".local", "bin")];
  for (const dir of dirs) if (dir && existsSync(join(dir, file))) return join(dir, file);
  if (process.platform === "win32") for (const dir of dirs) { const exe = dir && fromNpm(dir, name); if (exe) return exe; }
  return null;
}

/** The Codex desktop app from the Store holds the command line tool. Its folder changes with every update. */
async function storeCodex(): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "(Get-AppxPackage OpenAI.Codex | Sort-Object Version | Select-Object -Last 1).InstallLocation"], { timeout: 20_000 });
  const exe = join(r.out.trim(), "app", "resources", "codex.exe");
  return r.out.trim() && existsSync(exe) ? exe : null;
}

/** The path of a provider's command line tool, or null when it isn't installed. */
export async function locate(provider: ProviderId): Promise<string | null> {
  const known = found.get(provider);
  if (known && existsSync(known)) return known;
  const path = onDisk(EXE[provider]) ?? (provider === "codex" ? await storeCodex() : null);
  if (path) found.set(provider, path);
  else found.delete(provider);
  return path;
}
