import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { post } from "./api.ts";
import { Icon, Logo, type IconName } from "./icons.tsx";
import { attempt, go, set, useStore } from "./store.ts";
import type { AccountView, Choice } from "./types.ts";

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

/** A button with a panel that closes on a click elsewhere or Escape. */
export function Popup({ button, className = "", children }: { button: (open: () => void, isOpen: boolean) => ReactNode; className?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false), at = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!at.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    addEventListener("mousedown", away);
    addEventListener("keydown", key);
    return () => { removeEventListener("mousedown", away); removeEventListener("keydown", key); };
  }, [open]);
  return <div className="anchor" ref={at}>{button(() => setOpen(!open), open)}{open && <div className={`pop ${className}`}>{children(() => setOpen(false))}</div>}</div>;
}
export const Item = ({ icon, children, onClick, danger }: { icon: IconName; children: ReactNode; onClick: () => void; danger?: boolean }) => (
  <button className={`item ${danger ? "red" : ""}`} onClick={onClick}><Icon name={icon} />{children}</button>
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
/** What the learner has marked inside a part of the page, and where a small bar for it fits. */
export function usePicked(box: RefObject<HTMLElement | null>) {
  const [picked, set] = useState<Picked | null>(null);
  const look = () => setTimeout(() => {
    const s = getSelection();
    if (!s || s.isCollapsed || !box.current?.contains(s.anchorNode) || !box.current.contains(s.focusNode)) { set(null); return; }
    const range = s.getRangeAt(0), text = marked(range), at = range.getBoundingClientRect();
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
export function useChoiceNames(c: Choice) {
  const accounts = useStore((s) => s.app?.accounts) ?? [];
  const account = accounts.find((a) => a.id === c.accountId) ?? accounts[0];
  const model = account?.models.find((m) => m.id === c.model) ?? null;
  return { account, model: c.model ? model?.name ?? c.model : "Default model", effort: c.effort ? effortName(c.effort) : "" };
}

/** One popup for account, model and effort. */
export function ModelPicker({ choice, onPick, up, right, onReset, resetLabel }: { choice: Choice; onPick: (c: Choice) => void; up?: boolean; right?: boolean; onReset?: () => void; resetLabel?: string }) {
  const accounts = useStore((s) => s.app?.accounts) ?? [];
  const names = useChoiceNames(choice);
  const [show, setShow] = useState("");
  const shown = accounts.find((a) => a.id === show) ?? names.account;
  if (!shown || !names.account) return null;
  const mine = shown.id === names.account.id, line = accountLine(shown);
  const efforts = shown.models.find((m) => m.id === choice.model)?.efforts ?? shown.models.find((m) => m.isDefault)?.efforts ?? [];
  return (
    <Popup className={`models ${up ? "up" : "down"} ${right ? "right" : ""}`} button={(open) => (
      <button type="button" className="pick" onClick={() => { setShow(names.account!.id); open(); }} title="Account, model and effort">
        <Logo provider={names.account!.provider} /><span>{names.model}{names.effort && <span className="dim"> · {names.effort}</span>}</span><Icon name="down" size={12} />
      </button>
    )}>
      {(close) => <>
        <div className="chips" style={{ padding: "6px 8px" }}>
          {accounts.map((a) => <button type="button" key={a.id} className={`chip ${a.id === shown.id ? "on" : ""}`} onClick={() => setShow(a.id)}><Logo provider={a.provider} size={12} /><span>{a.name}</span></button>)}
        </div>
        <div className={`small ${line.tone || "faint"}`} style={{ padding: "2px 10px 6px" }}>{line.text}</div>
        {shown.signedIn === false && !shown.busy && shown.installed && <div style={{ padding: "0 10px 8px" }}><button type="button" className="btn sm" onClick={() => void attempt(() => post(`/api/accounts/${shown.id}/signin`))}>Sign in</button></div>}
        {[{ id: "", name: "Default model", efforts: [] as string[] }, ...shown.models].map((m) => {
          const on = mine && m.id === choice.model;
          return <button type="button" key={m.id} className={`item ${on ? "on" : ""}`} onClick={() => { onPick({ accountId: shown.id, model: m.id, effort: m.efforts.includes(choice.effort) ? choice.effort : "" }); if (!m.efforts.length) close(); }}>
            <span style={{ flex: 1 }}>{m.name}</span>{on && <span className="purple"><Icon name="check" size={14} /></span>}
          </button>;
        })}
        {mine && efforts.length > 0 && <>
          <div className="family">Effort</div>
          <div className="efforts" style={{ paddingLeft: 10 }}>{["", ...efforts].map((e) => <button type="button" key={e} className={`chip ${e === choice.effort ? "on" : ""}`} onClick={() => { onPick({ ...choice, accountId: shown.id, effort: e }); close(); }}>{e ? effortName(e) : "Default"}</button>)}</div>
        </>}
        {onReset && <button type="button" className="item" style={{ borderTop: "1px solid var(--line)" }} onClick={() => { onReset(); close(); }}><Icon name="undo" size={14} />{resetLabel}</button>}
      </>}
    </Popup>
  );
}

// ── Going to places ───────────────────────────────────────────────────────

/** The pane beside a topic remembers what it showed. */
export function showIn(topicId: number, tab: "map" | "reader" | "library" | "notes" | "tools") {
  localStorage.setItem(`pane.${topicId}`, tab);
  localStorage.setItem("pane.open", "1");
  set({});
}
export function openSource(topicId: number, sourceId: number, anchor = "") {
  localStorage.setItem(`reader.${topicId}`, `${sourceId}#${anchor}`);
  showIn(topicId, "reader");
  go(`/topic/${topicId}`);
}
/** Opens one skill in the map of its topic. */
export function showSkill(topicId: number, skillId: number) {
  localStorage.setItem(`map.${topicId}`, String(skillId));
  showIn(topicId, "map");
  go(`/topic/${topicId}`);
}
export const act = (topicId: number, body: Record<string, unknown>) => attempt(async () => { await post(`/api/topics/${topicId}/act`, body); return true; });

export const sourceIcon = (kind: string): IconName => (kind === "video" ? "video" : kind === "pdf" ? "doc" : "reader");
export const site = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
