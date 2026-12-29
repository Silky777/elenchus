import { createContext, memo, useContext, useEffect, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { get } from "./api.ts";
import { Icon, type IconName } from "./icons.tsx";
import { obsidian, prepare, type Node } from "./obsidian.ts";
import { toast, useStore } from "./store.ts";
import { find, follow, type Entry } from "./vault.ts";

/** Where a text stands: links look in this topic first, and a note shown inside another one stops at some depth. */
export const Place = createContext<{ topicId: number | null; depth: number }>({ topicId: null, depth: 0 });

export const CALLOUT_ICONS: Record<string, IconName> = {
  note: "edit", info: "info", tip: "bulb", abstract: "doc", success: "check", question: "help", warning: "flag", failure: "close", danger: "bolt", example: "list", quote: "quote",
};
export const PICTURE = /\.(png|jpe?g|gif|webp)$/i;

const raw = (n: Node | undefined): string => (n?.type === "text" ? n.value! : (n?.children ?? []).map(raw).join(""));

interface TitleProps { "data-kind"?: string; children?: ReactNode }
const titleIcon = (p: object) => <Icon name={CALLOUT_ICONS[(p as TitleProps)["data-kind"] ?? ""] ?? "edit"} size={15} />;
const parts = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
  // Only pictures the learner put in. A picture from elsewhere would tell its server that it was looked at.
  img: ({ src, alt }) => (typeof src === "string" && src.startsWith("/api/images/") ? <img src={src} alt={alt ?? ""} loading="lazy" /> : <a href={typeof src === "string" ? src : undefined} target="_blank" rel="noopener noreferrer">{alt || "Picture"}</a>),
  pre: ({ node, children }) => {
    const code = (node as unknown as Node)?.children?.[0], language = String((code?.properties?.className as string[] | undefined)?.find((c) => c.startsWith("language-")) ?? "").slice(9);
    return language === "mermaid" ? <Diagram code={raw(code)} /> : <Code language={language} text={raw(code)}>{children}</Code>;
  },
  div: ({ node: _, ...p }) => (p.className === "callout-title" ? <div className="callout-title">{titleIcon(p)}<span>{p.children}</span></div> : <div {...p} />),
  summary: ({ node: _, ...p }) => (p.className === "callout-title" ? <summary className="callout-title">{titleIcon(p)}<span>{p.children}</span><span className="turn"><Icon name="chevron" size={12} /></span></summary> : <summary {...p} />),
  "wiki-link": WikiLink, "tag-link": TagLink,
} as Components;

const REMARK = [remarkGfm, remarkMath, obsidian] as any[];
const REHYPE = [[rehypeKatex, { throwOnError: false, strict: false }], [rehypeHighlight, { detect: false }]] as any[];

/** Text from tutors, sources and the learner, written the way Obsidian writes it. HTML in it stays text. */
export const Markdown = memo(({ text }: { text: string }) => (
  <div className="md"><ReactMarkdown remarkPlugins={REMARK} rehypePlugins={REHYPE} components={parts}>{prepare(text)}</ReactMarkdown></div>
));

function Code({ language, text, children }: { language: string; text: string; children: ReactNode }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1500); return () => clearTimeout(t); }, [done]);
  const copy = () => navigator.clipboard.writeText(text.replace(/\n$/, "")).then(() => setDone(true), () => toast("The browser didn't allow copying.", true));
  return <div className="codebox"><div className="codebar"><span>{language}</span><button type="button" onClick={() => void copy()}>{done ? "Copied" : "Copy"}</button></div><pre>{children}</pre></div>;
}

// ── [[Links]] and #tags ───────────────────────────────────────────────────

export const WORDS: Record<Entry["type"], string> = { note: "Note", source: "Source", skill: "Skill", unit: "Unit", topic: "Topic" };
function WikiLink(p: Record<string, any>) {
  const place = useContext(Place), index = useStore((s) => s.index);
  const target = p["data-target"] as string, heading = p["data-heading"] as string, label = p["data-label"] as string;
  if (p["data-embed"] && PICTURE.test(target)) return <img src={`/api/images/${encodeURIComponent(target)}`} alt={label && !/^\d+$/.test(label) ? label : ""} width={/^\d+$/.test(label) ? Number(label) : undefined} loading="lazy" />;
  const entry = target ? find(index, target, place.topicId) : null;
  if (p["data-embed"] && entry?.type === "note" && place.depth < 3) return <Embed entry={entry} />;
  const words = entry ? `${WORDS[entry.type]}${entry.topicId !== place.topicId && entry.topic ? ` in ${entry.topic}` : ""}` : "There is no note with this title yet. Click to write it";
  return <button type="button" className={`wiki ${entry || !target ? "" : "none"}`} title={target ? words : undefined} onClick={(e) => { e.stopPropagation(); void follow(target, heading, place.topicId, e.currentTarget); }}>{p.children}</button>;
}

/** A note inside a note. */
function Embed({ entry }: { entry: Entry }) {
  const place = useContext(Place), [text, setText] = useState<string | null>(null), index = useStore((s) => s.index);
  useEffect(() => {
    let on = true;
    get(`/api/notes/${entry.id}`).then((n) => { if (on) setText(n.text); }, (e: Error) => { if (on) setText(e.message); });
    return () => { on = false; };
  }, [entry.id, index]);
  return <span className="embed"><button type="button" className="wiki" onClick={() => void follow(entry.title, "", place.topicId)}>{entry.title}</button><Place.Provider value={{ topicId: entry.topicId, depth: place.depth + 1 }}><Markdown text={text ?? ""} /></Place.Provider></span>;
}

function TagLink(p: Record<string, any>) {
  return <button type="button" className="tag" onClick={(e) => { e.stopPropagation(); location.hash = `/notebook?q=${encodeURIComponent(`#${p["data-tag"]}`)}`; }}>{p.children}</button>;
}

// ── Diagrams ──────────────────────────────────────────────────────────────

let engine: Promise<(typeof import("mermaid"))["default"]> | undefined, count = 0;
const drawn = new Map<string, string>();
/** The drawing library is large, so it is loaded with the first diagram. */
async function draw(code: string): Promise<string> {
  const css = getComputedStyle(document.body), color = (n: string) => css.getPropertyValue(n).trim(), key = color("--bg") + code;
  if (drawn.has(key)) return drawn.get(key)!;
  const mermaid = await (engine ??= import("mermaid").then((m) => m.default));
  mermaid.initialize({
    startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, theme: "base", fontFamily: css.fontFamily, darkMode: css.colorScheme !== "light",
    themeVariables: { background: color("--bg"), primaryColor: color("--field"), primaryTextColor: color("--txt"), primaryBorderColor: color("--purple"), lineColor: color("--dim"), secondaryColor: color("--sel"), tertiaryColor: color("--top"), textColor: color("--txt"), noteBkgColor: color("--sel"), noteTextColor: color("--txt"), fontSize: "14px" },
  });
  const { svg } = await mermaid.render(`diagram-${++count}`, code);
  drawn.set(key, svg);
  return svg;
}
export function Diagram({ code, onDrawn }: { code: string; onDrawn?: () => void }) {
  const [svg, setSvg] = useState(""), [wrong, setWrong] = useState("");
  useEffect(() => {
    let on = true;
    // While a tutor is still writing it, the text changes many times a second.
    const t = setTimeout(() => draw(code.trim()).then((s) => { if (on) { setSvg(s); setWrong(""); } }, (e) => { if (on) setWrong(e instanceof Error ? e.message.split("\n")[0] : "It can't be drawn."); }).finally(() => onDrawn?.()), 150);
    return () => { on = false; clearTimeout(t); };
  }, [code]);
  if (!svg) return <Code language="mermaid" text={code}><code>{code}{wrong && `\n\n${wrong}`}</code></Code>;
  return <div className="diagram" role="img" aria-label="Diagram" dangerouslySetInnerHTML={{ __html: svg }} />;
}
