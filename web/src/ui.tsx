import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKey, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { post } from "./api.ts";
import { Icon, Logo, type IconName } from "./icons.tsx";
import { attempt, chatHere, chatOf, go, goTopic, keyOf, narrow, peek, set, topicOf, useStore } from "./store.ts";
import type { AccountView, Choice, ModelView } from "./types.ts";
import { AUTO, POWERS, type Power } from "../../shared/pick.ts";

// ── Words for times and levels ────────────────────────────────────────────

export function ago(iso: string): string {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
/** Counted in calendar days, because reviews fall due in the night. */
export function inDays(iso: string): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const n = Math.round((day(new Date(iso)) - day(new Date())) / 86400_000);
  return n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
}
/** When a plan's window starts again. Claude says it in words, the others as a time. */
export function resets(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at.replace(/\s*\(.*\)$/, "");
  const far = d.getTime() - Date.now() > 6 * 86400_000;
  return d.toLocaleString(undefined, far ? { day: "numeric", month: "short" } : { weekday: "short", hour: "2-digit", minute: "2-digit" });
}
/** How long a card stays away. */
export const wait = (days: number) => (!days ? "today" : days < 31 ? `${days}d` : days < 365 ? `${Math.round(days / 30.4)}mo` : `${(days / 365).toFixed(1).replace(".0", "")}y`);
export const minutes = (n: number) => (n < 60 ? `${n} min` : `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ""}`);
export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
export const modeName = (mode: string, checkpoint: boolean) => (checkpoint && mode === "assessment" ? "Checkpoint" : MODES[mode]);
const MODES: Record<string, string> = { diagnostic: "Diagnostic", learn: "Lesson", review: "Review", assessment: "Final assessment" };
export const KIND_WORDS: Record<string, string> = {
  recall: "Recall", predict: "Predict", why: "Why", find_flaw: "Find the flaw", apply: "Apply it", connect: "Connect", practice: "Practice", edge_case: "Edge case", teach_back: "Teach it back",
};
export const VERDICTS: Record<string, [string, string]> = { correct: ["Right", "mint"], partial: ["Partly", "amber"], incorrect: ["Not yet", "red"], stuck: ["Stuck", ""] };

// ── Small parts ───────────────────────────────────────────────────────────

export function Meter({ level, target }: { level: number; target: number }) {
  return <span className={`meter ${level >= target ? "done" : ""}`} role="img" aria-label={`Level ${level} of 5`} title={`Level ${level} of 5, goal ${target}`}>{[1, 2, 3, 4, 5].map((n) => <i key={n} className={`${n <= level ? "f" : ""} ${n === target ? "t" : ""}`} />)}</span>;
}
export const IconButton = ({ name, label, on, onClick }: { name: IconName; label: string; on?: boolean; onClick: () => void }) => (
  <button className={`iconbtn ${on ? "on" : ""}`} title={label} aria-label={label} onClick={onClick}><Icon name={name} /></button>
);

export function Dialog({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null), now = useRef(onClose);
  now.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
    // An open list of suggestions inside it closes first.
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) now.current(); };
    addEventListener("keydown", key);
    return () => { removeEventListener("keydown", key); before?.focus(); };
  }, []);
  return (
    <div className="shade" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`dialog ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={box}><h2>{title}</h2>{children}</div>
    </div>
  );
}

const EDGE = 8;
/**
 * A button with a panel that closes on a click elsewhere or Escape. The panel lies above the whole page, so nothing cuts it off:
 * it opens to the side where it fits, and is never taller than the room there. `up` and `right` say what it prefers.
 */
export function Popup({ button, className = "", children }: { button: (open: () => void, isOpen: boolean) => ReactNode; className?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false), at = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const b = box.current!, wants = className.split(" "), before = document.activeElement as HTMLElement | null;
    let up: boolean | null = null;
    const put = () => {
      const a = at.current!.getBoundingClientRect(), above = a.top - 6 - EDGE, below = innerHeight - a.bottom - 6 - EDGE;
      if (a.bottom < 0 || a.top > innerHeight) { setOpen(false); return; }
      if (up === null) { b.style.maxHeight = "none"; const tall = Math.min(b.offsetHeight, 560), fits = wants.includes("up") ? above >= tall : below >= tall; up = fits ? wants.includes("up") : above > below; }
      b.style.maxHeight = `${Math.max(120, Math.min(560, up ? above : below))}px`;
      Object.assign(b.style, up ? { bottom: `${innerHeight - a.top + 6}px`, top: "auto" } : { top: `${a.bottom + 6}px`, bottom: "auto" });
      b.style.left = `${Math.max(EDGE, Math.min(innerWidth - b.offsetWidth - EDGE, wants.includes("right") ? a.right - b.offsetWidth : a.left))}px`;
    };
    put();
    b.focus({ preventScroll: true });
    const away = (e: MouseEvent) => { const t = e.target as Node; if (!at.current?.contains(t) && !b.contains(t) && !later(t)) setOpen(false); };
    // A popup that was opened from this one lies after it in the page.
    const later = (t: Node) => { const p = (t instanceof Element ? t : t.parentElement)?.closest(".pop"); return !!p && !!(b.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING); };
    // What lies under it, like a dialog, stays open.
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); before?.focus({ preventScroll: true }); } };
    const scrolled = (e: Event) => { if (!b.contains(e.target as Node)) put(); };
    const grown = new ResizeObserver(put);
    grown.observe(b);
    addEventListener("mousedown", away);
    addEventListener("keydown", key, true);
    addEventListener("scroll", scrolled, true);
    addEventListener("resize", put);
    return () => { grown.disconnect(); removeEventListener("mousedown", away); removeEventListener("keydown", key, true); removeEventListener("scroll", scrolled, true); removeEventListener("resize", put); };
  }, [open]);
  const arrows = (e: ReactKey) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const all = [...box.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")], now = all.indexOf(document.activeElement as HTMLElement);
    if (!all.length || (e.target as Element).closest("input, textarea")) return;
    e.preventDefault();
    all[(now + (e.key === "ArrowDown" ? 1 : now < 0 ? 0 : -1) + all.length) % all.length].focus();
  };
  return <div className="anchor" ref={at}>{button(() => setOpen(!open), open)}{open && createPortal(<div className={`pop ${className}`} ref={box} tabIndex={-1} onKeyDown={arrows}>{children(() => setOpen(false))}</div>, document.body)}</div>;
}
export const Item = ({ icon, children, onClick, danger }: { icon: IconName; children: ReactNode; onClick: () => void; danger?: boolean }) => (
  <button className={`item ${danger ? "red" : ""}`} onClick={onClick}><Icon name={icon} />{children}</button>
);

/** A day by which something should be done. */
export const Until = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
  <label className="row"><span className="dim small">Done by</span><input className="input" style={{ width: 150 }} type="date" min={new Date().toISOString().slice(0, 10)} value={value} onChange={(e) => onChange(e.target.value)} /></label>
);

/** Asks once more in place before something is lost. */
export function Sure({ label, ask, onYes, className = "btn sm plain danger" }: { label: string; ask: string; onYes: () => void; className?: string }) {
  const [armed, arm] = useState(false);
  useEffect(() => { if (!armed) return; const t = setTimeout(() => arm(false), 5000); return () => clearTimeout(t); }, [armed]);
  return <button className={className} onClick={() => { if (armed) onYes(); arm(!armed); }}>{armed ? ask : label}</button>;
}

export function Select({ value, options, onChange, label }: { value: string; options: [string, string][]; onChange: (v: string) => void; label: string }) {
  return <div className="sure" role="radiogroup" aria-label={label}>{options.map(([v, name]) => <button key={v} type="button" role="radio" aria-checked={v === value} className={v === value ? "on" : ""} onClick={() => onChange(v)}>{name}</button>)}</div>;
}

export function Switch({ on, onChange, children }: { on: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  return <label className="switch"><input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} /><span>{children}</span></label>;
}

// ── Marked text ───────────────────────────────────────────────────────────

/** The marked text as Markdown: formulas come back as the TeX they were made from. */
function marked(range: Range): string {
  const r = range.cloneRange(), whole = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest(".katex");
  const a = whole(r.startContainer), b = whole(r.endContainer), box = document.createElement("div");
  if (a) r.setStartBefore(a);
  if (b) r.setEndAfter(b);
  box.append(r.cloneContents());
  for (const k of box.querySelectorAll(".katex")) { const tex = k.querySelector("annotation")?.textContent ?? ""; k.replaceWith(k.parentElement?.classList.contains("katex-display") ? `\n$$${tex}$$\n` : `$${tex}$`); }
  for (const e of box.querySelectorAll("p, li, div, h1, h2, h3, h4, tr, blockquote, pre, br")) e.append("\n");
  return box.textContent!.replace(/[ \t]*\n\s*\n\s*/g, "\n\n").trim();
}
export interface Picked { x: number; y: number; text: string; range: Range }
const LETTER = /[\p{L}\p{M}\p{N}]/u, UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** Of several words, the first and the last are taken whole. A part of a single word stays: an ending can be what matters. */
function whole(r: Range): Range {
  if (!/\s/.test(r.toString().trim())) return r;
  const inside = (t: string, at: number) => at > 0 && at < t.length && [t[at - 1], t[at]].every((c) => LETTER.test(c) && !UNSPACED.test(c));
  const a = r.startContainer, b = r.endContainer;
  if (a instanceof Text) while (inside(a.data, r.startOffset)) r.setStart(a, r.startOffset - 1);
  if (b instanceof Text) while (inside(b.data, r.endOffset)) r.setEnd(b, r.endOffset + 1);
  return r;
}
/** What the learner has marked inside a part of the page, and where a small bar for it fits. */
export function usePicked(box: RefObject<HTMLElement | null>) {
  const [picked, set] = useState<Picked | null>(null);
  const look = () => setTimeout(() => {
    const s = getSelection();
    if (!s || s.isCollapsed || !box.current?.contains(s.anchorNode) || !box.current.contains(s.focusNode)) { set(null); return; }
    const range = whole(s.getRangeAt(0)), text = marked(range), at = range.getBoundingClientRect();
    set(text.length < 2 ? null : { x: Math.min(innerWidth - 150, Math.max(150, at.left + at.width / 2)), y: Math.max(60, at.top - 8), text: text.slice(0, 4000), range });
  });
  useEffect(() => {
    const gone = () => { if (getSelection()?.isCollapsed) set(null); };
    document.addEventListener("selectionchange", gone);
    return () => document.removeEventListener("selectionchange", gone);
  }, []);
  return { picked, look, clear: () => { set(null); getSelection()?.removeAllRanges(); } };
}
export const PickedBar = ({ at, children }: { at: Picked; children: ReactNode }) => <div className="select-pop" style={{ left: at.x, top: at.y }} onMouseDown={(e) => e.preventDefault()}>{children}</div>;

// ── Accounts and models ───────────────────────────────────────────────────

const EFFORTS: Record<string, string> = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
export const effortName = (e: string) => EFFORTS[e] ?? (e ? e[0].toUpperCase() + e.slice(1) : "Default effort");
export function usageOf(a: AccountView) { return a.usage.reduce((m, u) => Math.max(m, u.usedPercent), 0); }
export function accountLine(a: AccountView): { text: string; tone: string } {
  if (a.busy) return { text: a.busy, tone: "purple" };
  if (!a.installed) return { text: "Not installed", tone: "" };
  if (a.signedIn === false) return { text: a.error || "Not signed in", tone: "amber" };
  if (a.error) return { text: a.error, tone: "red" };
  if (!a.usage.length) return { text: a.signedIn ? "Signed in" : "Not checked yet", tone: "" };
  const top = a.usage.filter((u) => u.usedPercent >= 99.5).sort((x, y) => (y.resetsAt ?? "").localeCompare(x.resetsAt ?? ""))[0];
  if (top) return { text: `Limit reached${top.resetsAt ? `, back ${resets(top.resetsAt)}` : ""}`, tone: "red" };
  return { text: a.usage.slice(0, 2).map((u) => `${u.label} ${Math.round(u.usedPercent)}%`).join(" · "), tone: "" };
}
/** How a choice is called. Without an account it is the automatic one. */
export function useChoiceNames(c: Choice) {
  const accounts = useStore((s) => s.app?.accounts) ?? [];
  if (c.accountId === AUTO) return { account: undefined, model: "Automatic", effort: "" };
  const account = accounts.find((a) => a.id === c.accountId) ?? accounts[0], model = account?.models.find((m) => m.id === c.model);
  return { account, model: c.model ? model?.name ?? c.model : "Default model", effort: c.effort ? effortName(c.effort) : "" };
}
export const powerName = (n: number) => (n ? POWERS[n as Power] : "Only when you choose it");

/**
 * One popup for account, model and effort. The accounts stay at the top and the effort at the bottom, and only the models between them scroll.
 * `now`: what the automatic choice takes for this job at the moment. `files`: the job changes files, which not every account can do.
 */
export function ModelPicker({ choice, onPick, up, right, now, files, onReset, resetLabel }: { choice: Choice; onPick: (c: Choice) => void; up?: boolean; right?: boolean; now?: Choice; files?: boolean; onReset?: () => void; resetLabel?: string }) {
  const all = useStore((s) => s.app?.accounts) ?? [], accounts = files ? all.filter((a) => a.provider !== "omp") : all;
  const names = useChoiceNames(choice), takes = useChoiceNames(now ?? choice), auto = choice.accountId === AUTO;
  const [show, setShow] = useState("");
  const shown = show === AUTO ? undefined : accounts.find((a) => a.id === show) ?? names.account;
  const mine = !!shown && shown.id === names.account?.id, line = shown && accountLine(shown);
  const model = shown?.models.find((m) => (choice.model ? m.id === choice.model : m.isDefault)), fresh = shown?.models.filter((m) => m.auto || (mine && m.id === choice.model)) ?? [], older = shown?.models.filter((m) => !fresh.includes(m)) ?? [];
  const pick = (m: Pick<ModelView, "id" | "efforts">) => onPick({ accountId: shown!.id, model: m.id, effort: m.efforts.includes(choice.effort) ? choice.effort : "" });
  const row = (m: Pick<ModelView, "id" | "efforts" | "name"> & { power?: number }) => {
    const on = mine && m.id === choice.model;
    return <button type="button" key={m.id} className={`item ${on ? "on" : ""}`} aria-pressed={on} onClick={() => pick(m)}><span className="cut" style={{ flex: 1 }}>{m.name}</span>{!!m.power && <span className="small faint">{powerName(m.power)}</span>}<span className="tick">{on && <Icon name="check" size={14} />}</span></button>;
  };
  return (
    <Popup className={`models ${up ? "up" : "down"} ${right ? "right" : ""}`} button={(open) => (
      <button type="button" className="pick" onClick={() => { setShow(auto ? AUTO : names.account?.id ?? ""); open(); }} title={auto && takes.account ? `Automatic. Now it would take ${takes.model} from ${takes.account.name}` : "Account, model and effort"}>
        {names.account ? <Logo provider={names.account.provider} /> : <Icon name="spark" size={14} />}<span>{names.model}{auto ? takes.account && <span className="dim"> · {takes.model}</span> : names.effort && <span className="dim"> · {names.effort}</span>}</span><Icon name="down" size={12} />
      </button>
    )}>
      {(close) => <>
        <div className="models-top">
          <div className="chips"><button type="button" className={`chip ${shown ? "" : "on"}`} onClick={() => { setShow(AUTO); if (!auto) onPick({ accountId: AUTO, model: "", effort: "" }); }}><Icon name="spark" size={12} /><span>Automatic</span></button>
            {accounts.map((a) => <button type="button" key={a.id} className={`chip ${a.id === shown?.id ? "on" : ""}`} onClick={() => setShow(a.id)}><Logo provider={a.provider} size={12} /><span>{a.name}</span></button>)}</div>
          {shown && <div className="row"><span className={`small cut ${line!.tone || "faint"}`} style={{ flex: 1 }}>{line!.text}</span>{shown.signedIn === false && !shown.busy && shown.installed && <button type="button" className="btn sm" onClick={() => void attempt(() => post(`/api/accounts/${shown.id}/signin`))}>Sign in</button>}</div>}
        </div>
        {shown ? <div className="models-list" key={shown.id}>
          {row({ id: "", name: "Default model", efforts: [] })}
          {fresh.map(row)}
          {older.length > 0 && <details><summary className="small">Other models · {older.length}</summary>{older.map(row)}</details>}
        </div> : <div className="models-auto">
          <p>For every {files ? "job" : "turn"} the app takes the model that fits: by how hard the {files ? "job" : "turn"} is, by what is left of each plan, and by how each model has done so far. If an account gives out, the next one goes on.</p>
          {takes.account && <p className="row"><span className="dim">Now it would take</span><Logo provider={takes.account.provider} /><span>{takes.model}{takes.effort && <span className="dim"> · {takes.effort}</span>}</span></p>}
          <button type="button" className="link small" onClick={() => { close(); go("/settings?models"); }}>What it may use</button>
        </div>}
        {(mine && !!model?.efforts.length || onReset) && <div className="models-foot">
          {mine && !!model?.efforts.length && <div className="chips"><span className="small dim">Effort</span>{["", ...model.efforts].map((e) => <button type="button" key={e} className={`chip ${e === choice.effort ? "on" : ""}`} onClick={() => { onPick({ ...choice, accountId: shown!.id, effort: e }); close(); }}>{e ? effortName(e) : "Default"}</button>)}</div>}
          {onReset && <button type="button" className="item" onClick={() => { onReset(); close(); }}><Icon name="undo" size={14} />{resetLabel}</button>}
        </div>}
      </>}
    </Popup>
  );
}

// ── Going to places ───────────────────────────────────────────────────────

/** The pane beside a chat remembers what it showed. */
export function showIn(topicId: number, tab: "map" | "reader" | "library" | "notes" | "tools") {
  localStorage.setItem(`pane.${topicId}`, tab);
  if (!narrow()) localStorage.setItem(paneKey(topicId), "1");
  set({ side: narrow() ? topicId : 0 });
}
/** Beside a plan the pane is opened and closed apart from the one beside the chats. */
export function paneKey(topicId: number) {
  const s = peek(), t = s.topics[keyOf(topicId, chatOf(s.route))];
  return topicOf(s.route) === topicId && t && t.chatKind !== "plan" && t.plan.state !== "none" && (!t.plan.ok || /\/plan\b/.test(s.route)) ? "pane.plan" : "pane.open";
}
export function openSource(topicId: number, sourceId: number, anchor = "") {
  localStorage.setItem(`reader.${topicId}`, `${sourceId}#${anchor}`);
  showIn(topicId, "reader");
  goBeside(topicId);
}
/** Opens one skill in the map of its topic. */
export function showSkill(topicId: number, skillId: number) {
  localStorage.setItem(`map.${topicId}`, String(skillId));
  showIn(topicId, "map");
  goBeside(topicId);
}
/** To the pane beside the chat that is open, or beside the one that was open last. */
export function goBeside(topicId: number) { if (topicOf(peek().route) !== topicId) goTopic(topicId); }

/** Sessions, units and tests belong to the lessons. Everything else happens in the chat in view. */
const LESSONS_ONLY = ["start", "unit", "skip_diagnostic", "finish"];
export const act = (topicId: number, body: Record<string, unknown> & { type: string }) => attempt(async () => { await post(`/api/topics/${topicId}/act`, { ...body, chat: LESSONS_ONLY.includes(body.type) ? 0 : chatHere(topicId) }); return true; });

export const sourceIcon = (kind: string): IconName => (kind === "video" ? "video" : kind === "pdf" ? "doc" : kind === "book" ? "book" : "reader");
export const site = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
