import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Tests never see the learner's data. */
const folder = mkdtempSync(join(tmpdir(), "elenchus-test-"));
process.env.ELENCHUS_DATA = folder;
process.on("exit", () => { try { rmSync(folder, { recursive: true, force: true, maxRetries: 3 }); } catch { /* a file is still open; the system clears its temp folder */ } });
