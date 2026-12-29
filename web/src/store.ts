import { useState, useSyncExternalStore } from "react";
import { get } from "./api.ts";
import type { Additions, AppState, Live, TopicView, WorkshopView } from "./types.ts";
import type { Index } from "./vault.ts";

/** One small store. The server says what changed, and only that is fetched again. */
interface Store {
  app: AppState | null;
  /** One for each chat that was opened, as "topic/chat". */
  topics: Record<string, TopicView>;
  /** What the tutor is writing now. Kept apart, so that a new word doesn't draw the whole topic again. */
  live: Record<string, Live>;
  workshop: WorkshopView | null;
  additions: Additions | null;
  /** Everything a [[link]] can lead to. */
  index: Index | null;
  /** Kept with the page: which topics have a tab, and the one that was in view last. */
  tabs: number[];
  last: number;
  route: string;
  /** In a narrow window: the topic whose side pane covers its chat. */
  side: number;
  online: boolean;
  toast: { text: string; bad: boolean; at: number; act?: { name: string; run: () => void } } | null;
  /** What lies over the page. */
  over: "" | "search" | "keys" | "teach" | "about";
}
let store: Store = {
  app: null, topics: {}, live: {}, workshop: null, additions: null, index: null, tabs: JSON.parse(localStorage.getItem("tabs") ?? "[]"), last: Number(localStorage.getItem("last")) || 0, route: location.hash.slice(1) || "/today", side: 0, online: true, toast: null, over: "",
};
const listeners = new Set<() => void>();
export function set(more: Partial<Store>) { store = { ...store, ...more }; for (const l of listeners) l(); }
export const peek = () => store;
export function useStore<T>(pick: (s: Store) => T): T {
  return useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, () => pick(store));
}
const IDLE: Live = { busy: false, text: "", status: "", steps: [] };
export const keyOf = (topicId: number, chat = 0) => `${topicId}/${chat}`;
export const useLive = (id: number, chat: number) => useStore((s) => s.live[keyOf(id, chat)] ?? IDLE);

let clock: ReturnType<typeof setTimeout>;
/** `act` puts a button beside it, such as Undo or Open. */
export function toast(text: string, bad = false, act?: { name: string; run: () => void }) {
  clearTimeout(clock);
  set({ toast: { text, bad, at: Date.now(), act } });
  clock = setTimeout(() => set({ toast: null }), bad || act ? 9000 : 4000);
}
/** Runs something the user asked for and says so when it fails. */
export async function attempt<T>(work: () => Promise<T>): Promise<T | undefined> {
  try { return await work(); } catch (e) { toast(e instanceof Error ? e.message : String(e), true); return undefined; }
}

export function go(path: string) { location.hash = path; }
addEventListener("hashchange", () => { const route = location.hash.slice(1) || "/today", id = topicOf(route); set({ route, over: "", side: id && id !== topicOf(store.route) && id === store.side ? id : 0 }); opened(route); });
export const narrow = () => innerWidth <= 800;
export const topicOf = (route: string) => Number(/^\/topic\/(\d+)/.exec(route)?.[1]) || null;
/** The chat in view. 0 stands for the lessons. */
export const chatOf = (route: string) => Number(/^\/topic\/\d+\/chat\/(\d+)/.exec(route)?.[1]) || 0;
export const chatPath = (topicId: number, chat = 0) => `/topic/${topicId}${chat ? `/chat/${chat}` : ""}`;
/** A topic opens where it was left. */
export const goTopic = (id: number) => { const chat = Number(localStorage.getItem(`chat.${id}`)) || 0; go(chatPath(id, store.app?.topics.find((t) => t.id === id)?.chats.some((c) => c.id === chat && c.state === "open") ? chat : 0)); };
/** The chat of a topic that something on the page belongs to: the one in view. */
export const chatHere = (topicId: number) => (topicOf(store.route) === topicId ? chatOf(store.route) : 0);
function opened(route: string) {
  const id = topicOf(route);
  if (!id) return;
  localStorage.setItem(`chat.${id}`, String(chatOf(route)));
  if (id !== store.last) { localStorage.setItem("last", String(id)); set({ last: id }); }
  if (!store.tabs.includes(id)) keepTabs([...store.tabs, id].slice(-12));
}
export function keepTabs(tabs: number[]) { localStorage.setItem("tabs", JSON.stringify(tabs)); set({ tabs }); }
export function closeTab(id: number) {
  const at = store.tabs.indexOf(id), tabs = store.tabs.filter((t) => t !== id);
  keepTabs(tabs);
  if (topicOf(store.route) === id) { if (tabs.length) goTopic(tabs[Math.max(0, at - 1)]); else go("/today"); }
}

/** Many changes in a row become one request, and a late answer never replaces a newer one. */
function loader(load: () => Promise<void>, after = 40) {
  let wait: ReturnType<typeof setTimeout> | null = null, busy = false, again = false;
  const run = async () => {
    wait = null;
    if (busy) { again = true; return; }
    busy = true;
    try { await load(); } catch {} finally { busy = false; if (again) { again = false; void run(); } }
  };
  return () => { wait ??= setTimeout(run, after); };
}
/** Keeps the old object where nothing changed, so that what shows it stays as it is. */
const same = <T>(old: T | null | undefined, fresh: T): T => (old && JSON.stringify(old) === JSON.stringify(fresh) ? old : fresh);

export const loadApp = loader(async () => {
  const app = await get("/api/state") as AppState, old = store.app;
  const tabs = store.tabs.filter((id) => app.topics.some((t) => t.id === id));
  if (tabs.length !== store.tabs.length) keepTabs(tabs);
  app.topics = app.topics.map((t) => same(old?.topics.find((o) => o.id === t.id), t));
  app.accounts = same(old?.accounts, app.accounts);
  app.prefs = same(old?.prefs, app.prefs);
  set({ app });
  if (old) for (const t of app.topics) {
    const was = old.topics.find((o) => o.id === t.id);
    for (const c of t.chats) if (was?.chats.find((o) => o.id === c.id)?.busy && !c.busy) finished(c.problem ? "The tutor was interrupted" : "The tutor has answered", c.id && c.title ? `${t.title}: ${c.title}` : t.title, chatPath(t.id, c.id));
    if (was?.plan.busy && !t.plan.busy && t.plan.state !== "drafting" && !was.plan.ok) finished(t.plan.state === "asking" ? "The planner has questions" : "The plan is ready", t.title, `/topic/${t.id}/plan`);
  }
});
export const loadWorkshop = loader(async () => set({ workshop: await get("/api/workshop") }));
export const loadAdditions = loader(async () => {
  const fresh = await get("/api/additions") as Additions, old = store.additions;
  set({ additions: { list: same(old?.list, fresh.list.map((a) => same(old?.list.find((o) => o.id === a.id), a))), maker: fresh.maker } });
});
export const loadIndex = loader(async () => { const index = same(store.index, await get("/api/index") as Index); if (index !== store.index) set({ index }); }, 700);
const topicLoaders = new Map<string, () => void>();
export function loadTopic(id: number, chat = 0) {
  const key = keyOf(id, chat);
  if (!topicLoaders.has(key)) topicLoaders.set(key, loader(async () => {
    // The plan is the same in every chat of a topic, so it is sent only once.
    const old = store.topics[key], plan = old ?? Object.entries(store.topics).find(([k]) => k.startsWith(`${id}/`))?.[1];
    const fresh = await get(`/api/topics/${id}?chat=${chat}${plan ? `&known=${plan.mark}` : ""}`) as TopicView;
    if (plan && fresh.mark === plan.mark) Object.assign(fresh, { stages: plan.stages, units: plan.units, skillList: plan.skillList });
    // Older messages that were scrolled into view stay.
    const have = new Map(old?.messages.map((m) => [m.id, m])), first = fresh.messages[0]?.id, before = old && first ? old.messages.filter((m) => m.id < first) : [];
    const t: TopicView = { ...fresh, messages: [...before, ...fresh.messages.map((m) => same(have.get(m.id), m))], more: before.length ? old!.more : fresh.more, notes: same(old?.notes, fresh.notes), sources: same(old?.sources, fresh.sources) };
    // Words may have come in while this was on its way.
    const now = store.live[key], live = now?.busy && fresh.live.busy && now.text.startsWith(fresh.live.text) ? { ...fresh.live, text: now.text } : fresh.live;
    set({ topics: { ...store.topics, [key]: t }, live: { ...store.live, [key]: live } });
  }));
  topicLoaders.get(key)!();
}
/** Whatever is open of a topic. */
function loadOpen(id?: number) { for (const key of Object.keys(store.topics)) { const [t, chat] = key.split("/").map(Number); if (id === undefined || t === id) loadTopic(t, chat); } }
/** A chat that was closed or deleted needn't be kept. */
export function forget(id: number, chat: number) { const topics = { ...store.topics }; delete topics[keyOf(id, chat)]; set({ topics }); }
export function addOlder(id: number, chat: number, messages: TopicView["messages"], more: boolean) {
  const key = keyOf(id, chat), t = store.topics[key];
  if (t) set({ topics: { ...store.topics, [key]: { ...t, messages: [...messages.filter((m) => m.id < t.messages[0].id), ...t.messages], more } } });
}

// ── News from the server ──────────────────────────────────────────────────

const coming = new Map<string, Partial<Live>>();
let flush: ReturnType<typeof setTimeout> | undefined;
/** Words come in faster than anyone reads, so they are drawn in small batches. */
function hearLive(e: { topicId: number; chat: number; delta?: string; from?: number; text?: string; status?: string; steps?: Live["steps"] }) {
  const key = keyOf(e.topicId, e.chat);
  if (!store.topics[key]) return;
  const next = { ...coming.get(key) }, text = next.text ?? store.live[key]?.text ?? "";
  if (e.delta !== undefined) {
    const from = e.from ?? text.length;
    if (from > text.length) { loadTopic(e.topicId, e.chat); return; } // something was missed
    next.text = text.slice(0, from) + e.delta;
    next.status = "Writing";
  }
  if (e.text !== undefined) next.text = e.text;
  if (e.status) next.status = e.status;
  if (e.steps) next.steps = e.steps;
  coming.set(key, next);
  flush ??= setTimeout(() => {
    flush = undefined;
    const live = { ...store.live };
    for (const [id, more] of coming) live[id] = { ...(live[id] ?? IDLE), ...more, busy: true };
    coming.clear();
    set({ live });
  }, 45);
}

/** Says so when something is done and the page isn't in view. */
function finished(what: string, topic: string, path: string) {
  if (document.visibilityState === "visible" && document.hasFocus()) return;
  document.title = `(1) ${document.title.replace(/^\(\d+\) /, "")}`;
  if (!store.app?.prefs.notify || !("Notification" in window) || Notification.permission !== "granted") return;
  const n = new Notification(what, { body: topic, icon: "/icon.svg", tag: path });
  n.onclick = () => { focus(); go(path); n.close(); };
}
addEventListener("focus", () => { document.title = document.title.replace(/^\(\d+\) /, ""); });

const fresh = () => {
  loadApp(); loadIndex(); loadAdditions();
  loadOpen();
  if (store.workshop) loadWorkshop();
};
let boot = "";
function hear(e: any) {
  boot ||= store.app?.boot ?? "";
  if (e.type === "open") { set({ online: true }); fresh(); }
  if (e.type === "lost") set({ online: false });
  // After an update of the app this page is the old one.
  if (e.type === "hello") { if (boot && boot !== e.boot) location.reload(); boot = e.boot; }
  if (e.type === "topics" || e.type === "accounts") loadApp();
  if (e.type === "topics" || e.type === "topic" || e.type === "index") loadIndex();
  if (e.type === "topic") { loadOpen(e.id); loadApp(); }
  if (e.type === "search") loadOpen(e.topicId);
  if (e.type === "plan") { const topics = { ...store.topics }; for (const [key, t] of Object.entries(topics)) if (t.id === e.topicId) topics[key] = { ...t, planner: { ...t.planner, ...e.plan } }; set({ topics }); }
  if (e.type === "workshop") { loadApp(); if (store.workshop) loadWorkshop(); }
  if (e.type === "additions") loadAdditions();
  if (e.type === "restarting") toast("The app is starting again with the change.");
  if (e.type === "live") hearLive(e);
}

/** A browser allows six connections to one address, and listening takes one for good. So only one window listens
    and tells the others. When it closes, the next one takes over. */
function listen(line: BroadcastChannel) {
  const waiting = new AbortController();
  let es: EventSource | undefined, release = () => {};
  const say = (e: object) => { hear(e); line.postMessage(e); };
  navigator.locks.request("events", { signal: waiting.signal }, () => new Promise<void>((done) => {
    release = done;
    es = new EventSource("/api/events");
    es.onopen = () => say({ type: "open" });
    es.onerror = () => say({ type: "lost" });
    es.onmessage = (m) => say(JSON.parse(m.data));
  })).catch(() => {});
  addEventListener("pagehide", () => { waiting.abort(); es?.close(); release(); }, { once: true });
}
export function connect() {
  const line = new BroadcastChannel("events");
  line.onmessage = (m) => hear(m.data);
  fresh();
  listen(line);
  addEventListener("pageshow", (e) => { if (e.persisted) { fresh(); listen(line); } });
  addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") fresh(); });
  opened(store.route);
}

/** Something half written stays when another page is opened in between. */
export function useKept<T extends object>(key: string, start: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => { try { return { ...start, ...JSON.parse(sessionStorage.getItem(key) ?? "{}") }; } catch { return start; } });
  return [v, (next) => { setV(next); sessionStorage.setItem(key, JSON.stringify(next)); }];
}
/** The app is one tutor's desk: the reader, map and notes beside the conversation remember their place. */
export function useLocal(key: string, start: string): [string, (v: string) => void] {
  const value = useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, () => localStorage.getItem(key) ?? start);
  return [value, (v) => { localStorage.setItem(key, v); set({}); }];
}
