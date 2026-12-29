import { Worker } from "node:worker_threads";

export interface Section { anchor: string; heading: string; depth: number }
export interface Passage { anchor: string; heading: string; text: string }
export interface Extracted { title: string; byline: string; html: string; sections: Section[]; passages: Passage[]; words: number }

/**
 * Pages come from strangers, so they are taken apart in a thread of their own.
 * One that is built to hang or to eat memory ends that thread and nothing else.
 */
export function extract(job: { kind: "html"; html: string; url: string } | { kind: "pdf"; data: Uint8Array } | { kind: "text"; text: string }): Promise<Extracted> {
  return new Promise((done, fail) => {
    const w = new Worker(new URL("./extract-worker.ts", import.meta.url), { workerData: job, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    const clock = setTimeout(() => { w.terminate(); fail(new Error("This document takes too long to read.")); }, 60_000);
    w.once("message", (m) => { clearTimeout(clock); m.error ? fail(new Error(m.error)) : done(m.value); w.terminate(); });
    w.once("error", () => { clearTimeout(clock); fail(new Error("This document can't be read.")); });
    w.once("exit", () => { clearTimeout(clock); fail(new Error("This document can't be read.")); });
  });
}
