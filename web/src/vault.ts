import { sameTitle } from "../../shared/markup.ts";
import { post } from "./api.ts";
import { attempt, go, peek, toast } from "./store.ts";

/** Everything that has a name and can be linked to: notes, sources, skills, units and topics. */
export interface Entry { type: "note" | "source" | "skill" | "unit" | "topic"; id: number; topicId: number; title: string; topic: string }
export type Index = Entry[];

const ORDER = ["note", "source", "skill", "unit", "topic"];
const maps = new WeakMap<Index, Map<string, Entry[]>>();
/** What a [[title]] means. The own topic comes first, and there a note before anything else. */
export function find(index: Index | null, title: string, topicId: number | null): Entry | null {
  if (!index) return null;
  if (!maps.has(index)) maps.set(index, Map.groupBy(index, (e) => e.title.trim().toLowerCase()));
  const hits = maps.get(index)!.get(title.trim().toLowerCase()) ?? [];
  return hits.toSorted((a, b) => Number(b.topicId === topicId) - Number(a.topicId === topicId) || ORDER.indexOf(a.type) - ORDER.indexOf(b.type))[0] ?? null;
}

const beside = (topicId: number, tab: string) => { localStorage.setItem(`pane.${topicId}`, tab); localStorage.setItem("pane.open", "1"); go(`/topic/${topicId}`); };
export function openEntry(e: Entry, heading = "") {
  if (e.type === "note") go(`/notebook/${e.id}${heading ? `?at=${encodeURIComponent(heading)}` : ""}`);
  else if (e.type === "topic") go(`/topic/${e.id}`);
  else if (e.type === "unit") go(`/topic/${e.topicId}/plan`);
  else if (e.type === "source") { localStorage.setItem(`reader.${e.topicId}`, `${e.id}#${heading ? `=${heading}` : ""}`); beside(e.topicId, "reader"); }
  else { localStorage.setItem(`map.${e.topicId}`, String(e.id)); beside(e.topicId, "map"); }
}

/** Follows a link. One that leads nowhere yet becomes a new note, as in Obsidian. */
export async function follow(title: string, heading: string, topicId: number | null, from?: HTMLElement) {
  if (!title) { jumpTo(from?.closest(".md, .cm-content") ?? document, heading); return; }
  const e = find(peek().index, title, topicId);
  if (e) { openEntry(e, heading); return; }
  if (!topicId) { toast("There is no note with this title."); return; }
  await attempt(async () => { const n = await post(`/api/topics/${topicId}/notes`, { title, text: "" }); go(`/notebook/${n.id}`); });
}
export function jumpTo(box: ParentNode, heading: string) {
  const h = [...box.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6,.cm-h")].find((x) => sameTitle(x.textContent!.replace(/^#+\s*/, ""), heading));
  if (!h) return;
  h.scrollIntoView({ block: "start", behavior: "smooth" });
  h.classList.remove("flash");
  requestAnimationFrame(() => h.classList.add("flash"));
}
