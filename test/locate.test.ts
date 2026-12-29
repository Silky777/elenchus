import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fromNpm } from "../server/providers/locate.ts";

test("finds the programs inside packages that npm installed", () => {
  const dir = mkdtempSync(join(tmpdir(), "elenchus-npm-"));
  try {
    assert.equal(fromNpm(dir, "claude"), null);
    const [cpu, build] = process.arch === "arm64" ? ["arm64", "aarch64"] : ["x64", "x86_64"];
    const claude = join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
    const codex = join(dir, "node_modules", "@openai", "codex", "node_modules", "@openai", `codex-win32-${cpu}`, "vendor", `${build}-pc-windows-msvc`, "bin", "codex.exe");
    for (const f of [claude, codex]) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, ""); }
    assert.equal(fromNpm(dir, "claude"), claude);
    assert.equal(fromNpm(dir, "codex"), codex);
    assert.equal(fromNpm(dir, "agy"), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
