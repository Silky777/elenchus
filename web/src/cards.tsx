import { useEffect, useMemo, useState } from "react";
import { del, get, patch, post } from "./api.ts";
import { Editor } from "./editor/editor.tsx";
import { Icon } from "./icons.tsx";
import { Markdown, Place } from "./markdown.tsx";
import { attempt, go, toast, useStore } from "./store.ts";
import type { CardView } from "./types.ts";
import { Dialog, IconButton, Item, inDays, plural, Popup, Select, Sure, wait } from "./ui.tsx";

const RATINGS: [string, string, string][] = [["Forgotten", "red", "1"], ["Hard", "amber", "2"], ["Good", "mint", "3"], ["Easy", "blue", "4"]];

export function CardsPage() {
  const route = useStore((s) => s.route), params = new URLSearchParams(route.split("?")[1]), topicId = Number(params.get("topic")) || null, list = params.has("list");
  const app = useStore((s) => s.app)!, topic = app.topics.find((t) => t.id === topicId), [making, setMaking] = useState(false);
  const to = (view: string) => go(`/cards?${[topicId && `topic=${topicId}`, view === "list" && "list"].filter(Boolean).join("&")}`);
  const target = topicId ?? app.topics.find((t) => t.state !== "archived")?.id;
  return (
    <div className="pagewrap"><div className="sheet" style={{ gap: 20 }}>
      <div className="row wrap"><h1>Memory cards</h1>{topic && <button className="chip" title="All topics" onClick={() => go(`/cards${list ? "?list" : ""}`)}><span>{topic.title}</span><Icon name="close" size={11} /></button>}<span className="gap" /><Select label="What to show" value={list ? "list" : "round"} options={[["round", "Today"], ["list", "All cards"]]} onChange={to} />{target && <button className="btn sm" onClick={() => setMaking(true)}><Icon name="plus" size={13} />Card</button>}</div>
      {list ? <All topicId={topicId} /> : <Round topicId={topicId} />}
      {making && target && <CardDialog topicId={target} choose onClose={() => setMaking(false)} />}
    </div></div>
  );
}

// ── Today's round ─────────────────────────────────────────────────────────

interface Queue { cards: CardView[]; covered: number }
function Round({ topicId }: { topicId: number | null }) {
  const [queue, setQueue] = useState<Queue | null>(null), [shown, setShown] = useState(false), [busy, setBusy] = useState(false), [done, setDone] = useState({ n: 0, missed: 0 }), [edit, setEdit] = useState(false);
  const load = () => attempt(async () => { setQueue(await get(`/api/cards/round${topicId ? `?topic=${topicId}` : ""}`)); setShown(false); });
  useEffect(() => { setDone({ n: 0, missed: 0 }); void load(); }, [topicId]);
  const card = queue?.cards[0];
  const rate = (rating: number) => {
    if (!card || !shown || busy) return;
    setBusy(true);
    void attempt(async () => {
      const next = await post(`/api/cards/${card.id}/rate`, { rating }) as CardView;
      // What was forgotten comes back later in the same round.
      setQueue((q) => { const rest = q!.cards.slice(1); if (rating === 1) rest.splice(Math.min(rest.length, 6), 0, next); return { ...q!, cards: rest }; });
      setDone((d) => ({ n: d.n + 1, missed: d.missed + Number(rating === 1) }));
      setShown(false);
    }).finally(() => setBusy(false));
  };
  const undo = () => attempt(async () => { await post("/api/cards/undo"); await load(); setDone((d) => ({ ...d, n: Math.max(0, d.n - 1) })); setShown(true); });
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (edit || e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest?.("input, textarea, select, [contenteditable=true], .dialog")) return;
      if ((e.key === " " || e.key === "Enter") && !(e.target as Element).closest?.("button")) { e.preventDefault(); if (shown) rate(3); else setShown(true); }
      else if (/^[1-4]$/.test(e.key) && shown) rate(Number(e.key));
      else if (e.key === "z" || e.key === "u") void undo();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });
  if (!queue) return null;
  const covered = queue.covered > 0 && <p className="small faint">{plural(queue.covered, "card")} {queue.covered === 1 ? "is" : "are"} held back, because a question is waiting in {queue.covered === 1 ? "its topic" : "their topics"}.</p>;
  if (!card) return (
    <div className="empty" style={{ padding: "60px 0" }}><Icon name={done.n ? "check" : "cards"} size={28} /><h2>{done.n ? "That was all for now" : "Nothing is due"}</h2>
      <p>{done.n ? `${plural(done.n, "answer")}, ${done.missed ? `${done.missed} forgotten and seen again` : "nothing forgotten"}.` : "Cards are for what has to be known by heart: words, names, notation. Understanding is what the lessons are for."}</p>
      {covered}
      {!done.n && <p className="small faint">Make one here, from marked text in a lesson, or in a note with a line like <span className="mono">front :: back</span>.</p>}
      {done.n > 0 && <button className="btn sm plain" onClick={() => void undo()}>Take the last one back</button>}</div>
  );
  return (
    <Place.Provider value={{ topicId: card.topicId, depth: 0 }}>
      <div className="flash-card">
        <div className="row small faint"><span className="cut">{card.topic}{card.note && ` · ${card.note}`}</span>{card.fresh && <span className="chip mint">New</span>}<span className="gap" /><span>{queue.cards.length} left</span>
          <Popup className="down right" button={(open) => <IconButton name="dots" label="More" onClick={open} />}>{(close) => <>
            {card.noteId ? <Item icon="edit" onClick={() => go(`/notebook/${card.noteId}`)}>Change it in its note</Item> : <Item icon="edit" onClick={() => { setEdit(true); close(); }}>Edit</Item>}
            <Item icon="stop" onClick={() => { close(); void attempt(async () => { await patch(`/api/cards/${card.id}`, { state: "paused" }); await load(); toast("Paused. You find it under all cards."); }); }}>Pause this card</Item>
            {done.n > 0 && <Item icon="undo" onClick={() => { close(); void undo(); }}>Take the last one back</Item>}
          </>}</Popup></div>
        <div className="face"><Markdown text={card.front} /></div>
        {shown ? <div className="face back"><Markdown text={card.back} /></div> : <button className="btn turn-it" autoFocus onClick={() => setShown(true)}>Show the answer <kbd>Space</kbd></button>}
        {shown && <div className="rates">{RATINGS.map(([name, tone, k], i) => <button key={k} disabled={busy} className={tone} onClick={() => rate(i + 1)}><b>{name}</b><span>{wait(card.choices[i].days)}</span><kbd>{k}</kbd></button>)}</div>}
      </div>
      {covered}
      {edit && <CardDialog topicId={card.topicId} card={card} onClose={() => { setEdit(false); void load(); }} />}
    </Place.Provider>
  );
}

// ── All cards ─────────────────────────────────────────────────────────────

function All({ topicId }: { topicId: number | null }) {
  const [list, setList] = useState<CardView[] | null>(null), [find, setFind] = useState(""), [edit, setEdit] = useState<CardView | null>(null), [most, setMost] = useState(60);
  const load = () => attempt(async () => setList(await get(`/api/cards${topicId ? `?topic=${topicId}` : ""}`)));
  useEffect(() => { void load(); }, [topicId]);
  const shown = useMemo(() => (list ?? []).filter((c) => `${c.front} ${c.back} ${c.note} ${c.topic}`.toLowerCase().includes(find.toLowerCase())), [list, find]);
  if (!list) return null;
  return (
    <section>
      {list.length > 0 && <input className="input" value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Search ${plural(list.length, "card")}`} aria-label="Search cards" />}
      <div className="cardlist">{shown.slice(0, most).map((c) => (
        <Place.Provider key={c.id} value={{ topicId: c.topicId, depth: 0 }}><div className={c.state === "paused" ? "paused" : ""}>
          <Markdown text={c.front} /><Markdown text={c.back} />
          <div className="row small faint"><span className="cut">{c.state === "paused" ? "Paused" : c.fresh ? "New" : `Due ${inDays(c.dueAt!)}`}{c.lapses > 2 ? ` · forgotten ${c.lapses} times` : ""}{topicId ? "" : ` · ${c.topic}`}</span><span className="gap" />
            {c.noteId ? <button className="btn sm plain" onClick={() => go(`/notebook/${c.noteId}`)}>In a note</button> : <><button className="btn sm plain" onClick={() => setEdit(c)}>Edit</button><Sure label="Delete" ask="Delete?" className="btn sm plain" onYes={() => void attempt(async () => { await del(`/api/cards/${c.id}`); await load(); })} /></>}
            <button className="btn sm plain" onClick={() => void attempt(async () => { await patch(`/api/cards/${c.id}`, { state: c.state === "paused" ? "active" : "paused" }); await load(); })}>{c.state === "paused" ? "Go on" : "Pause"}</button></div>
        </div></Place.Provider>
      ))}</div>
      {shown.length > most && <button className="btn sm plain" style={{ justifySelf: "center" }} onClick={() => setMost(most + 120)}>Show more</button>}
      {!shown.length && <p className="dim">{list.length ? "Nothing matches." : "No cards yet."}</p>}
      {edit && <CardDialog topicId={edit.topicId} card={edit} onClose={() => { setEdit(null); void load(); }} />}
    </section>
  );
}

/** Makes or changes one card. */
export function CardDialog({ topicId, card, front = "", back = "", choose, onClose }: { topicId: number; card?: CardView; front?: string; back?: string; choose?: boolean; onClose: (done: boolean) => void }) {
  const [form, setForm] = useState({ front: card?.front ?? front, back: card?.back ?? back }), [at, setAt] = useState(topicId), topics = useStore((s) => s.app)!.topics.filter((t) => t.state !== "archived");
  const [made, setMade] = useState(0);
  const save = (more: boolean) => attempt(async () => {
    if (card) await patch(`/api/cards/${card.id}`, form); else await post(`/api/topics/${at}/cards`, form);
    if (more) { setForm({ front: "", back: "" }); setMade(made + 1); } else { if (!card) toast("The card is in your next round."); onClose(true); }
  });
  const ready = !!form.front.trim() && !!form.back.trim();
  return (
    <Dialog title={card ? "Change the card" : "New card"} onClose={() => onClose(made > 0)}>
      {choose && topics.length > 1 && <label className="field"><span>Topic</span><select className="input" value={at} onChange={(e) => setAt(Number(e.target.value))}>{topics.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select></label>}
      <div className="field"><span>Front: what you are asked</span><Editor key={`f${made}`} field autoFocus={!form.front} rows={2} topicId={at} value={form.front} onChange={(v) => setForm((f) => ({ ...f, front: v }))} onSend={() => { if (ready) void save(false); }} label="Front" placeholder="One thing only" /></div>
      <div className="field"><span>Back: what you should know</span><Editor key={`b${made}`} field rows={2} topicId={at} value={form.back} onChange={(v) => setForm((f) => ({ ...f, back: v }))} onSend={() => { if (ready) void save(false); }} label="Back" placeholder="As short as it can be" /></div>
      <div className="ends"><button className="btn plain" onClick={() => onClose(made > 0)}>{made ? "Done" : "Cancel"}</button>{!card && choose && <button className="btn" disabled={!ready} onClick={() => void save(true)}>Save and make another</button>}<button className="btn go" disabled={!ready} onClick={() => void save(false)}>Save</button></div>
    </Dialog>
  );
}
