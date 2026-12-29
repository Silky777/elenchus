import { useEffect, useMemo, useRef, useState } from "react";
import { get, patch, post } from "./api.ts";
import { commandsFor } from "./additions.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { WORDS } from "./markdown.tsx";
import { openChat } from "./chats.tsx";
import { attempt, chatOf, chatPath, closeTab, go, goTopic, keyOf, narrow, peek, set, topicOf, useStore } from "./store.ts";
import type { Hit } from "./types.ts";
import { act, ago, Dialog, goBeside, openSource, paneKey, plural, showIn, showSkill, sourceIcon } from "./ui.tsx";
import { openEntry, type Entry } from "./vault.ts";

interface Line { key: string; icon: IconName; title: string; text?: string; group: string; keys?: string; run: () => void }
const close = () => set({ over: "" });

/** How well a name fits what was typed: the beginning counts most, then a word, then anywhere, then the letters in order. */
export function fit(name: string, q: string): number {
  const n = name.toLowerCase(), at = n.indexOf(q);
  if (at === 0) return 100 - n.length / 100;
  if (at > 0) return (/[\s\-/(]/.test(n[at - 1]) ? 80 : 60) - n.length / 100;
  const words = q.split(/\s+/);
  if (words.length > 1 && words.every((w) => n.includes(w))) return 50 - n.length / 100;
  let i = 0;
  for (const c of n) if (c === q[i]) i++;
  return q.length > 2 && i === q.length ? 20 - n.length / 100 : 0;
}

const TYPES: Record<Hit["type"], [string, IconName]> = { topic: ["Topics", "today"], skill: ["Skills", "map"], note: ["Notes", "notebook"], card: ["Cards", "cards"], source: ["In your sources", "reader"], message: ["What was said", "quote"] };
const ENTRY: Record<Entry["type"], IconName> = { note: "notebook", source: "reader", skill: "map", unit: "map", topic: "today" };

/** One box for going anywhere, doing anything and finding anything that was ever written or said. */
export function Palette() {
  const [q, setQ] = useState(""), [found, setFound] = useState<{ q: string; hits: Hit[]; covered: string[] }>({ q: "", hits: [], covered: [] }), [at, setAt] = useState(0), list = useRef<HTMLDivElement>(null);
  const app = useStore((s) => s.app)!, index = useStore((s) => s.index), route = useStore((s) => s.route), additions = useStore((s) => s.additions?.list), here = useStore((s) => s.topics[keyOf(topicOf(s.route) ?? 0, chatOf(s.route))]);
  const words = q.trim().toLowerCase(), current = topicOf(route);
  useEffect(() => { const before = document.activeElement as HTMLElement | null; return () => { if (document.activeElement === document.body) before?.focus(); }; }, []);
  useEffect(() => {
    if (words.length < 2) return;
    let on = true;
    const t = setTimeout(() => void get(`/api/search?q=${encodeURIComponent(words)}`).then((r) => { if (on) setFound({ q: words, ...r }); }, () => {}), 130);
    return () => { on = false; clearTimeout(t); };
  }, [words]);

  const actions = useMemo((): Line[] => {
    const to = (icon: IconName, title: string, path: string, keys?: string): Line => ({ key: path, icon, title, group: "Go to", keys, run: () => go(path) });
    const does = (icon: IconName, title: string, run: () => void, keys?: string): Line => ({ key: title, icon, title, group: "Do", keys, run });
    const agreed = !!here && (here.plan.ok || here.plan.state === "none"), free = agreed && !here.busy && !here.mode, home = current ?? app.topics.find((t) => t.state !== "archived")?.id;
    const start = (mode: "review" | "learn") => void act(here!.id, { type: "start", mode }).then((ok) => { if (ok) go(chatPath(here!.id)); });
    const light = getComputedStyle(document.documentElement).colorScheme === "light";
    return [
      ...(here && free ? [...(here.due ? [does("undo", `Review ${here.title}`, () => start("review"))] : []), does("spark", `Continue learning ${here.title}`, () => start("learn"))] : []),
      ...(agreed && here.skills > 0 && here.mode !== "assessment" ? [does("chat", `New chat in ${here.title}`, () => void openChat(here.id, { kind: "talk" }), "Alt+Enter"), does("teach", "Teach something to the tutor", () => setTimeout(() => set({ over: "teach" })))] : []),
      ...(here ? commandsFor(additions, here.id, here.question?.state === "open").filter(() => !here.live.busy && here.mode !== "assessment" && !here.held).map((c) => does("bolt", c.name, () => void act(here.id, { type: "command", id: c.id }))) : []),
      ...(home ? [does("notebook", "New note", () => void attempt(async () => { const n = await post(`/api/topics/${home}/notes`, { title: "Untitled" }); go(`/notebook/${n.id}?new`); }))] : []),
      ...(here ? ([["map", "Map", "map"], ["reader", "Reader", "reader"], ["library", "Library of this topic", "library"], ["notes", "Notes of this topic", "notebook"], ["tools", "Tools", "tool"]] as const).map(([tab, name, icon], i) => does(icon, `Show: ${name}`, () => { showIn(here.id, tab); goBeside(here.id); }, `Alt+${i + 1}`)) : []),
      ...(here && here.stages.length > 0 && !["none", "asking"].includes(here.plan.state) && here.mode !== "assessment" ? [does("map", `Question the plan of ${here.title}`, () => void openChat(here.id, { kind: "plan" }))] : []),
      ...(here?.plan.ok ? [does("map", "Show: Plan", () => go(`/topic/${here.id}/plan`)), does("graph", "Show: What builds on what", () => go(`/topic/${here.id}/plan?graph`))] : []),
      to("today", "Today", "/today", "Alt+T"), to("plus", "Learn something new", "/new", "Alt+N"), to("teach", "Learn a textbook, chapter by chapter", "/new?book"), to("cards", "Memory cards", "/cards", "Alt+C"), to("notebook", "Notebook", "/notebook", "Alt+B"), to("library", "Library", "/library"), to("chart", "Progress", "/progress"), to("workshop", "Workshop", "/workshop"), to("settings", "Settings", "/settings"), to("spark", "Settings: models the app may use", "/settings?models"),
      does("today", "Show all topics", () => setTimeout(topicMenu), "Alt+O"), does("edit", "Tell the app about yourself", () => setTimeout(() => set({ over: "about" }))), does("cards", "Bring cards in from Anki, or take them there", () => go("/cards?list")),
      does("eye", light ? "Dark colours" : "Light colours", () => void attempt(() => patch("/api/prefs", { theme: light ? "dark" : "light" }))),
      does("keys", "Keyboard shortcuts", () => setTimeout(() => set({ over: "keys" })), "?"),
    ];
  }, [here, additions, app.topics, current]);

  const lines = useMemo((): Line[] => {
    if (!words) {
      const topics = app.topics.filter((t) => t.state !== "archived" && t.id !== current).slice(0, 5);
      return [...topics.map((t): Line => ({ key: `t${t.id}`, icon: "today", title: t.title, text: t.waiting ? "A question is waiting" : t.due ? `${plural(t.due, "review")} due` : "", group: "Topics", run: () => goTopic(t.id) })), ...actions];
    }
    const score = <T,>(list: T[], name: (x: T) => string, most: number) => list.map((x) => ({ x, n: fit(name(x), words) })).filter((s) => s.n > 0).sort((a, b) => b.n - a.n).slice(0, most).map((s) => s.x);
    const names = score((index ?? []).filter((e) => e.type !== "unit" || app.topics.some((t) => t.id === e.topicId)), (e) => e.title, 9), known = new Set(names.map((e) => `${e.type}${e.id}`));
    const hits = (found.q && words.startsWith(found.q.slice(0, 2)) ? found.hits : []).filter((h) => !known.has(`${h.type}${h.id}`));
    return [
      ...names.map((e): Line => ({ key: `${e.type}${e.id}`, icon: ENTRY[e.type], title: e.title, text: `${WORDS[e.type]}${e.topic && e.type !== "topic" ? ` in ${e.topic}` : ""}`, group: "Names", run: () => openEntry(e) })),
      ...score(actions, (a) => a.title, 6),
      ...hits.map((h): Line => ({ key: `${h.type}${h.id}h`, icon: h.type === "source" ? sourceIcon("") : TYPES[h.type][1], title: h.type === "message" ? h.text : h.title, text: h.type === "message" ? `${h.title}, ${h.at ? ago(h.at) : ""} · ${h.topic}` : [h.text, h.topic].filter(Boolean).join(" · "), group: TYPES[h.type][0], run: () => openHit(h) })),
      { key: "learn", icon: "plus", title: `Learn “${q.trim()}”`, group: "Or", run: () => go(`/new?title=${encodeURIComponent(q.trim())}`) },
      { key: "make", icon: "workshop", title: `Change the app: “${q.trim()}”`, group: "Or", run: () => go(`/workshop?wish=${encodeURIComponent(q.trim())}`) },
    ];
  }, [words, index, actions, found]);
  useEffect(() => setAt(0), [words]);
  useEffect(() => { list.current?.querySelector(".on")?.scrollIntoView({ block: "nearest" }); }, [at]);
  const pick = (l: Line | undefined) => { if (!l) return; close(); l.run(); };
  let group = "";
  return (
    <div className="shade high" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search and commands">
        <div className="row find"><Icon name="search" /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search everything, or say what to do" aria-label="Search everything, or say what to do" role="combobox" aria-expanded="true" aria-controls="palette" aria-activedescendant={`p${at}`}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) { e.preventDefault(); setAt((at + 1) % lines.length); }
            else if (e.key === "ArrowUp" || e.key === "Tab") { e.preventDefault(); setAt((at + lines.length - 1) % lines.length); }
            else if (e.key === "Enter") { e.preventDefault(); pick(lines[at]); }
            else if (e.key === "Escape") { e.preventDefault(); if (q) setQ(""); else close(); }
          }} /></div>
        <div className="hits" ref={list} id="palette" role="listbox">
          {lines.map((l, i) => { const head = l.group !== group; group = l.group; return [head && <div className="group" key={`g${l.group}${i}`}>{l.group}</div>,
            <button key={l.key} id={`p${i}`} role="option" aria-selected={i === at} tabIndex={-1} className={i === at ? "on" : ""} onPointerMove={() => { if (at !== i) setAt(i); }} onClick={() => pick(l)}><Icon name={l.icon} size={15} /><span className="cut">{l.title}</span>{l.text && <span className="small faint cut">{l.text}</span>}{l.keys && <kbd>{l.keys}</kbd>}</button>]; })}
          {found.covered.length > 0 && words.length > 1 && <p className="small faint">Notes, sources and lessons of {found.covered.join(", ")} aren't searched, because a question is waiting there.</p>}
        </div>
      </div>
    </div>
  );
}
function openHit(h: Hit) {
  if (h.type === "topic") goTopic(h.id);
  else if (h.type === "skill") showSkill(h.topicId, h.id);
  else if (h.type === "note") go(`/notebook/${h.id}`);
  else if (h.type === "source") openSource(h.topicId, h.id, h.anchor);
  else if (h.type === "card") go(`/cards?topic=${h.topicId}&list`);
  else go(`${chatPath(h.topicId, h.chat)}?m=${h.id}`);
}
const topicMenu = () => document.querySelector<HTMLElement>('[data-menu="topics"]')?.click();

// ── Keys ──────────────────────────────────────────────────────────────────

export function Keys() {
  const quick = peek().app?.prefs.enter === "send";
  const groups: [string, [string, string][]][] = [
    ["Anywhere", [["Ctrl+K", "Search everything, or do something"], ["?", "These shortcuts"], ["Alt+T", "Today"], ["Alt+O", "All topics"], ["Alt+N", "Learn something new"], ["Alt+C", "Memory cards"], ["Alt+B", "Notebook"], ["Alt+W", "Close the open topic"]]],
    ["In a chat", [["Alt+Enter", "New chat in this topic"], ["/", "Write to the tutor"], ...(quick ? [["Enter", "Send"], ["Shift+Enter", "New line"]] : [["Enter", "New line"], ["Ctrl+Enter", "Send"]]) as [string, string][], ["Alt+1 to 5", "Map, reader, library, notes, tools"], ["Alt+0", "Show or hide the side pane"], ["Left, Right", "Turn a part of a book, in the reader"]]],
    ["While you write", [["[[", "Link to a note, source, skill or unit"], ["/", "Commands, at the start of a line"], ["\\", "Signs for formulas, inside $ $"], ["Ctrl+B, Ctrl+I", "Bold, italic"], ["Ctrl+E", "Code"], ["Ctrl+Shift+M", "Formula"], ["Ctrl+Shift+H", "Highlight"], ["Ctrl+Shift+L", "Link"], ["Tab, Shift+Tab", "Move a list item in or out"], ["Ctrl+click", "Follow a link"]]],
    ["Cards", [["Space", "Show the answer"], ["1 to 4", "Forgotten, hard, good, easy"], ["U", "Take the last one back"]]],
  ];
  return <Dialog title="Keyboard shortcuts" wide onClose={close}><div className="keylist">{groups.map(([name, keys]) => <section key={name}><h3>{name}</h3><dl>{keys.map(([k, what]) => <div key={k + what}><dt>{k.split(", ").map((x) => <kbd key={x}>{x}</kbd>)}</dt><dd>{what}</dd></div>)}</dl></section>)}</div></Dialog>;
}

/** The keys that work everywhere. They stay quiet while a letter belongs to a text. */
export function useKeys() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      const ctrl = e.ctrlKey || e.metaKey, typing = !!(e.target as Element | null)?.closest?.("input, textarea, select, [contenteditable=true]"), open = document.querySelector(".dialog, .palette");
      if (ctrl && !e.altKey && !e.shiftKey && (e.key === "k" || e.key === "p")) { e.preventDefault(); set({ over: peek().over === "search" ? "" : "search" }); return; }
      if (open) return;
      const id = topicOf(peek().route);
      // On keyboards where Ctrl+Alt or AltGr types a sign, Ctrl is reported as well.
      if (e.altKey && !ctrl) {
        const to = { KeyT: "/today", KeyN: "/new", KeyC: "/cards", KeyB: "/notebook" }[e.code], tab = (["map", "reader", "library", "notes", "tools"] as const)[Number(/^Digit([1-5])$/.exec(e.code)?.[1] ?? 0) - 1];
        if (to) { e.preventDefault(); go(to); }
        else if (e.code === "KeyO") { e.preventDefault(); topicMenu(); }
        else if (e.key === "Enter" && id) { e.preventDefault(); void openChat(id, { kind: "talk" }); }
        else if (e.code === "KeyW" && id) { e.preventDefault(); closeTab(id); }
        else if (id && tab) { e.preventDefault(); showIn(id, tab); }
        else if (id && e.code === "Digit0") { e.preventDefault(); if (narrow()) { set({ side: peek().side ? 0 : id }); return; } const key = paneKey(id), open = (localStorage.getItem(key) ?? (key === "pane.open" ? "1" : "0")) === "1"; localStorage.setItem(key, open ? "0" : "1"); set({}); }
        return;
      }
      if (typing || ctrl) return;
      if (e.key === "?") { e.preventDefault(); set({ over: "keys" }); }
      if (e.key === "/" && id) { e.preventDefault(); document.querySelector<HTMLElement>(".composer .cm-content")?.focus(); }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
}
