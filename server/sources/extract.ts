import { Worker } from "node:worker_threads";

/** `part`: the chapter file of a book it stands in. */
import type { Section } from "../../shared/book.ts";
export type { Section };
export interface Passage { anchor: string; heading: string; text: string }
export interface Extracted { title: string; byline: string; html: string; sections: Section[]; passages: Passage[]; words: number; /** A book comes in parts, each with a text of its own. */ parts?: { title: string; html: string }[] }

/**
 * Pages come from strangers, so they are taken apart in a thread of their own.
 * One that is built to hang or to eat memory ends that thread and nothing else.
 */
export function extract(job: { kind: "html"; html: string; url: string; whole?: boolean } | { kind: "pdf" | "epub" | "docx"; data: Uint8Array } | { kind: "text"; text: string }, minutes = 1): Promise<Extracted> {
  return new Promise((done, fail) => {
    const w = new Worker(new URL("./extract-worker.ts", import.meta.url), { workerData: job, resourceLimits: { maxOldGenerationSizeMb: minutes > 1 ? 3072 : 1024 } });
    const clock = setTimeout(() => { w.terminate(); fail(new Error("This document takes too long to read.")); }, minutes * 60_000);
    w.once("message", (m) => { clearTimeout(clock); m.error ? fail(new Error(m.error)) : done(m.value); w.terminate(); });
    w.once("error", () => { clearTimeout(clock); fail(new Error("This document can't be read.")); });
    w.once("exit", () => { clearTimeout(clock); fail(new Error("This document can't be read.")); });
  });
}
