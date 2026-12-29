import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, insertNewlineAndIndent } from "@codemirror/commands";
import { commonmarkLanguage, insertNewlineContinueMarkup, markdown, markdownKeymap } from "@codemirror/lang-markdown";
import { bracketMatching, indentUnit } from "@codemirror/language";
import { openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { drawSelection, dropCursor, EditorView, keymap, placeholder as hint, tooltips } from "@codemirror/view";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from "react";
import { upload } from "../api.ts";
import { attempt, peek } from "../store.ts";
import { follow } from "../vault.ts";
import { OBSIDIAN } from "./grammar.ts";
import { choosing, inBlock, linkSource, markdownKeys, slashSource, tabKeys, texSource, wrapping, type Slash } from "./keys.ts";
import { livePreview, setTopic } from "./preview.tsx";

export interface EditorHandle { focus: () => void; insert: (text: string) => void; find: () => void }
interface Props {
  value: string;
  onChange: (value: string) => void;
  /** Ctrl+Enter, and Enter too when the setting says so and `quick` is on. */
  onSend?: () => void;
  quick?: boolean;
  label: string;
  placeholder?: string;
  /** The whole text is code. */
  code?: boolean;
  autoFocus?: boolean;
  topicId?: number | null;
  /** Pictures that are pasted or dropped. Without this they are put into the text. */
  onFiles?: (files: File[]) => void;
  slash?: Slash[];
  className?: string;
  /** Looks like the other fields of a form. */
  field?: boolean;
  /** Lines shown when it is empty. */
  rows?: number;
  id?: string;
  /** A long text, with its own search. */
  long?: boolean;
  onBlur?: () => void;
  handle?: Ref<EditorHandle>;
}

/** The one place to write in: grows with the text, takes as many lines as needed and shows Markdown the way Obsidian does. */
export function Editor(p: Props) {
  const box = useRef<HTMLDivElement>(null), view = useRef<EditorView>(null), now = useRef(p), told = useRef(p.value);
  now.current = p;
  const kind = useRef(new Compartment()), words = useRef(new Compartment());

  useLayoutEffect(() => {
    const send = () => { if (!now.current.onSend) return false; now.current.onSend(); return true; };
    const v = new EditorView({
      parent: box.current!,
      state: EditorState.create({
        doc: p.value,
        extensions: [
          Prec.highest(keymap.of([
            { key: "Mod-Enter", run: send },
            { key: "Enter", run: (w) => (now.current.quick && peek().app?.prefs.enter === "send" && !now.current.code && !choosing(w) && !inBlock(w.state) ? send() : false) },
            { key: "Shift-Enter", run: (w) => (now.current.code ? insertNewlineAndIndent(w) : insertNewlineContinueMarkup(w) || insertNewlineAndIndent(w)) },
          ])),
          history(), drawSelection(), dropCursor(), closeBrackets(), bracketMatching({ afterCursor: false }), indentUnit.of("  "), EditorView.lineWrapping, tooltips({ position: "fixed" }), ...(p.long ? [search({ top: true }), keymap.of(searchKeymap)] : []),
          keymap.of([...closeBracketsKeymap, ...historyKeymap, ...completionKeymap, ...defaultKeymap.filter((k) => k.key !== "Mod-/" && k.key !== "Mod-Enter")]),
          kind.current.of(modeOf(!!p.code)), words.current.of(attributes(p)),
          EditorView.updateListener.of((u) => { if (u.docChanged) { told.current = u.state.doc.toString(); now.current.onChange(told.current); } if (u.focusChanged && !u.view.hasFocus) now.current.onBlur?.(); }),
          EditorView.domEventHandlers({
            paste: (e, w) => files(e.clipboardData, w), drop: (e, w) => files(e.dataTransfer, w),
            mousedown: (e, w) => click(e, w),
          }),
        ],
      }),
    });
    function modeOf(code: boolean) {
      return code ? [autocompletion({ override: [] }), Prec.high(keymap.of(tabKeys(true)))]
        : [markdown({ base: commonmarkLanguage, extensions: OBSIDIAN, completeHTMLTags: false, addKeymap: false }), livePreview, wrapping, Prec.high(keymap.of([...markdownKeys, ...markdownKeymap, ...tabKeys(false)])),
          autocompletion({ override: [linkSource, texSource, slashSource(() => now.current.slash ?? [])], icons: false })];
    }
    function files(data: DataTransfer | null, w: EditorView) {
      const list = [...(data?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (!list.length) return false;
      if (now.current.onFiles) now.current.onFiles(list);
      else void attempt(async () => { for (const f of list) { const { name } = await upload("/api/images", f); w.dispatch(w.state.replaceSelection(`![[${name}]]\n`)); } });
      return true;
    }
    /** Ctrl+click follows a link. In the middle of writing, a plain click has to place the cursor. */
    function click(e: MouseEvent, _: EditorView) {
      if (!(e.ctrlKey || e.metaKey) || e.button !== 0) return false;
      const at = (e.target as Element).closest<HTMLElement>("[data-wiki], [data-href], [data-tag]");
      if (!at) return false;
      const { wiki, href, tag } = at.dataset;
      if (wiki !== undefined) { const [target, heading] = wiki.split("#"); void follow(target.trim(), heading?.trim() ?? "", now.current.topicId ?? null, at); }
      else if (tag) location.hash = `/notebook?q=${encodeURIComponent(`#${tag}`)}`;
      else if (href && /^https?:/.test(href)) open(href, "_blank", "noopener,noreferrer");
      return true;
    }
    change.current = { mode: modeOf };
    view.current = v;
    if (p.autoFocus) { v.focus(); v.dispatch({ selection: { anchor: v.state.doc.length } }); }
    return () => { v.destroy(); view.current = null; };
  }, []);
  const change = useRef<{ mode: (code: boolean) => any }>(null);

  // A text that was changed from outside: a draft that was sent, another note.
  useLayoutEffect(() => { const v = view.current; if (v && p.value !== told.current && p.value !== v.state.doc.toString()) { told.current = p.value; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: p.value }, selection: { anchor: p.value.length } }); } }, [p.value]);
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } view.current?.dispatch({ effects: kind.current.reconfigure(change.current!.mode(!!p.code)) }); }, [p.code]);
  useEffect(() => { view.current?.dispatch({ effects: words.current.reconfigure(attributes(p)) }); }, [p.placeholder, p.label, p.code]);
  useEffect(() => { if (!p.code) view.current?.dispatch({ effects: setTopic.of(p.topicId ?? null) }); }, [p.topicId, p.code]);
  useImperativeHandle(p.handle, () => ({
    focus: () => view.current?.focus(), find: () => { if (view.current) openSearchPanel(view.current); },
    insert: (text) => { const v = view.current; if (!v) return; v.dispatch(v.state.replaceSelection(text), { scrollIntoView: true, userEvent: "input" }); v.focus(); },
  }), []);
  return <div ref={box} id={p.id} className={`editor ${p.field ? "input" : ""} ${p.code ? "code" : ""} ${p.className ?? ""}`} style={p.rows ? { "--rows": p.rows } as React.CSSProperties : undefined} />;
}
const attributes = (p: Props) => [hint(p.placeholder ?? ""), EditorView.contentAttributes.of({ "aria-label": p.label, spellcheck: p.code ? "false" : "true", autocapitalize: p.code ? "off" : "sentences" })];
