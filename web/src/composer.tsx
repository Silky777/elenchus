import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { patch, post, upload } from "./api.ts";
import { commandsFor } from "./additions.tsx";
import { Editor, type EditorHandle } from "./editor/editor.tsx";
import type { Slash } from "./editor/keys.ts";
import { Icon, type IconName } from "./icons.tsx";
import { attempt, go, useStore } from "./store.ts";
import type { TopicView } from "./types.ts";
import { act, IconButton, Item, ModelPicker, Popup, Select, Sure } from "./ui.tsx";

export interface ComposerHandle { quote: (text: string) => void; write: (text: string) => void }
const small = () => innerWidth <= 800;

/** What can be put into an answer without knowing how Markdown writes it. */
const PARTS: [string, IconName, string, string][] = [
  ["Formula", "bolt", "$$\n\n$$\n", "$x$ writes one inside a line"], ["Code", "doc", "```\n\n```\n", "```"], ["Table", "tool", "|  |  |\n| --- | --- |\n|  |  |\n", ""], ["List", "list", "- ", "-"], ["Task", "check", "- [ ] ", "- [ ]"],
  ["Box", "info", "> [!note] \n> ", "> [!note]"], ["Diagram", "map", "```mermaid\nflowchart LR\n  A --> B\n```\n", "mermaid"], ["Link to a note", "link", "[[", "[["],
];

export function Composer({ t, handle, onFinish }: { t: TopicView; handle: Ref<ComposerHandle>; onFinish: () => void }) {
  const [text, setText] = useState(t.draft), [sure, setSure] = useState(""), [images, setImages] = useState<string[]>([]), [drop, setDrop] = useState(false);
  const editor = useRef<EditorHandle>(null), file = useRef<HTMLInputElement>(null), save = useRef<ReturnType<typeof setTimeout>>(undefined), latest = useRef(text);
  const q = t.question?.state === "open" ? t.question : null, busy = t.live.busy, mode = t.session?.mode, code = q?.format === "code", math = q?.format === "math", testing = mode === "assessment";
  const quick = useStore((s) => s.app?.prefs.enter) === "send", additions = useStore((s) => s.additions?.list);
  const own = useMemo(() => (testing ? [] : commandsFor(additions, t.id, !!q)), [additions, t.id, !!q, testing]);

  useEffect(() => { setSure(""); if (q && !small() && document.activeElement === document.body) editor.current?.focus(); }, [q?.id]);
  // The draft is kept in the database, so that a closed window loses nothing.
  const change = (v: string) => { latest.current = v; setText(v); clearTimeout(save.current); save.current = setTimeout(keep, 500); };
  const keep = () => { clearTimeout(save.current); if (save.current === undefined) return; save.current = undefined; void patch(`/api/topics/${t.id}`, { draft: latest.current }).catch(() => {}); };
  useEffect(() => { addEventListener("pagehide", keep); return () => { removeEventListener("pagehide", keep); keep(); }; }, []);
  useImperativeHandle(handle, () => ({
    quote: (s) => { editor.current?.insert(`${latest.current && !latest.current.endsWith("\n") ? "\n" : ""}> ${s.replace(/\n/g, "\n> ")}\n\n`); },
    write: (s) => { editor.current?.insert(`${latest.current.trim() && !latest.current.endsWith("\n") ? "\n" : ""}${s}`); },
  }), []);

  const clear = () => { setText(""); latest.current = ""; setImages([]); setSure(""); };
  const send = async () => {
    if (busy || (!text.trim() && !images.length)) return;
    // A command of the learner's own may be written out with more behind it.
    const named = own.find((c) => text.toLowerCase().startsWith(`/${c.name.toLowerCase()}`));
    clearTimeout(save.current);
    save.current = undefined;
    if (await act(t.id, named ? { type: "command", id: named.id, text: text.slice(named.name.length + 1).trim() } : { type: "answer", text, images, confidence: q && sure ? sure : undefined })) clear();
  };
  const command = (id: number) => attempt(async () => { await post(`/api/topics/${t.id}/act`, { type: "command", id, text: latest.current.trim() }); clear(); });
  const back = () => attempt(async () => { const r = await post(`/api/topics/${t.id}/takeback`); setText(r.text); latest.current = r.text; setImages(r.images); setSure(r.confidence); editor.current?.focus(); });
  const add = (files: Iterable<File>) => attempt(async () => {
    for (const f of files) if (f.type.startsWith("image/")) { const { name } = await upload("/api/images", f); setImages((x) => [...x, name].slice(0, 6)); }
  });

  // In a test this lowers a level, so a slip of the mouse must not be enough.
  const miss = <Sure key={q?.id} className="chip" label="I don't remember" ask="Count it as a miss?" onYes={() => void act(t.id, { type: "stuck" })} />;
  const hint = (type: string, label: string, title: string) => <button className="chip" title={title} onClick={() => void act(t.id, { type })}>{label}</button>;
  const slash = useMemo((): Slash[] => {
    const does = (name: string, hint: string, type: string): Slash => ({ name, hint, run: () => void act(t.id, { type }) });
    return [
      ...own.map((c): Slash => ({ name: c.name, hint: c.description, run: () => void command(c.id) })),
      ...(q && !testing && mode !== "diagnostic" ? [does("stuck", "The tutor gives a smaller step", "stuck"), does("easier", "Another question, one step down", "easier"), does("harder", "Another question, one step up", "harder"), ...(q.purpose !== "review" ? [does("tell", "The tutor explains", "tell")] : [])] : []),
      ...(t.session && !testing && mode !== "diagnostic" ? [{ name: "finish", hint: "Finish this session", run: onFinish }] : []),
      { name: "cards", hint: "Go over your memory cards", run: () => go(`/cards?topic=${t.id}`) }, ...(t.plan.ok ? [{ name: "plan", hint: "Look at the plan", run: () => go(`/topic/${t.id}/plan`) }] : []),
      { name: "new command", hint: "Make one of your own", run: () => go("/workshop?wish=") },
    ];
  }, [own, q?.id, mode, t.plan.ok]);

  const keys = quick && !code ? "Enter" : "Ctrl+Enter";
  return (
    <div className="composer-wrap"><div className="column">
      {(q || own.length > 0 || busy) && <div className="hints">
        {q && !busy && (mode === "diagnostic" ? <>{hint("stuck", "I don't know", "The diagnostic goes on with something else")}{hint("skip_diagnostic", "I'm new to this, start at the beginning", "Skips the diagnostic")}</>
          : testing ? miss
          : q.purpose === "review" ? <>{miss}{hint("easier", "Easier", "Another question, one step down")}{hint("harder", "Harder", "Another question, one step up")}</>
          : <>{hint("stuck", "I'm stuck", "The tutor gives a smaller step")}{hint("easier", "Easier", "Another question, one step down")}{hint("harder", "Harder", "Another question, one step up")}{hint("tell", "Just tell me", "The tutor explains. Your next answers on this count as helped.")}</>)}
        {!busy && own.slice(0, 4).map((c) => <button key={c.id} className="chip own" title={c.description} onClick={() => void command(c.id)}><Icon name="bolt" size={11} />{c.name}</button>)}
        {!busy && own.length > 4 && <Popup className="up" button={(open) => <button className="chip own" onClick={open}>{own.length - 4} more</button>}>{(close) => own.slice(4).map((c) => <Item key={c.id} icon="bolt" onClick={() => { void command(c.id); close(); }}>{c.name}</Item>)}</Popup>}
        {busy && t.canTakeBack && <button className="chip" title="Works until the tutor has judged it" onClick={() => void back()}><Icon name="undo" size={12} />Take my answer back</button>}
      </div>}
      <div className={`composer ${drop ? "drop" : ""}`} onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDrop(true); } }} onDragLeave={() => setDrop(false)} onDrop={() => setDrop(false)}>
        <Editor handle={editor} value={text} onChange={change} onSend={() => void send()} quick code={code} topicId={t.id} onFiles={(f) => void add(f)} slash={slash} label="Your answer" rows={3}
          placeholder={`${q ? (code ? "Write your code." : math ? "Your answer. Formulas go between dollar signs, like $x^2$." : "Your answer, in your own words.") : t.session ? "Write to the tutor." : "Say what you want to work on."} ${keys} sends it.`} />
        {images.length > 0 && <div className="shots" style={{ margin: "0 14px 6px" }}>{images.map((f) => <button key={f} title="Remove this picture" onClick={() => setImages(images.filter((x) => x !== f))}><img src={`/api/images/${f}`} alt="Attached picture" style={{ maxHeight: 70 }} /></button>)}</div>}
        <div className="foot">
          <IconButton name="image" label="Add a picture, for example of something you worked out on paper" onClick={() => file.current?.click()} />
          <input ref={file} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ""; }} />
          {!code && <Insert onPick={(s) => editor.current?.insert(s)} />}
          {q && mode !== "diagnostic" && <Select label="How sure are you?" value={sure} options={[["a guess", "A guess"], ["fairly sure", "Fairly sure"], ["certain", "Certain"]]} onChange={(v) => setSure(v === sure ? "" : v)} />}
          <span className="gap" />
          <ModelPicker choice={t.choice} up right onPick={(choice) => void attempt(() => patch(`/api/topics/${t.id}`, { choice }))}
            onReset={t.ownChoice ? () => void attempt(() => patch(`/api/topics/${t.id}`, { choice: null })) : undefined} resetLabel="Use the tutor account from the settings" />
          {busy ? <button className="send stop" title="Stop" aria-label="Stop" onClick={() => void attempt(() => post(`/api/topics/${t.id}/stop`))}><Icon name="stop" size={15} /></button>
            : <button className="send" title={`Send (${keys})`} aria-label="Send" disabled={!text.trim() && !images.length} onClick={() => void send()}><Icon name="up" size={17} /></button>}
        </div>
      </div>
    </div></div>
  );
}

/** Used wherever something longer is written. */
export function Insert({ onPick, down }: { onPick: (text: string) => void; down?: boolean }) {
  return (
    <Popup className={`insert ${down ? "down" : "up"}`} button={(open) => <IconButton name="format" label="Put in a formula, code, a table or a link" onClick={open} />}>
      {(close) => <>{PARTS.map(([name, icon, put, sign]) => <button key={name} className="item" onClick={() => { close(); onPick(put); }}><Icon name={icon} size={14} /><span style={{ flex: 1 }}>{name}</span><span className="mono faint">{sign}</span></button>)}
        <div className="keys small faint"><span><kbd>Ctrl B</kbd> bold</span><span><kbd>Ctrl I</kbd> italic</span><span><kbd>Ctrl E</kbd> code</span><span><kbd>Ctrl Shift M</kbd> formula</span><span><kbd>Ctrl Shift H</kbd> highlight</span></div></>}
    </Popup>
  );
}
