import { useEffect, useRef, useState } from "react";
import { languageOf, spoken } from "../../shared/language.ts";
import { Icon } from "./icons.tsx";
import { toast } from "./store.ts";
import { IconButton, Popup } from "./ui.tsx";

// ── Reading out ───────────────────────────────────────────────────────────

let reading: ((on: boolean) => void) | null = null;
function hush() { speechSynthesis.cancel(); reading?.(false); reading = null; }
/** The voice comes from the system. Long texts are read in pieces, because some voices stop after a while. */
function read(text: string, lang: string, on: (on: boolean) => void) {
  hush();
  const voices = speechSynthesis.getVoices(), voice = lang ? voices.find((v) => v.lang.toLowerCase().startsWith(lang) && v.localService) ?? voices.find((v) => v.lang.toLowerCase().startsWith(lang)) : undefined;
  const parts = spoken(text).match(/[^.!?。！？\n]+[.!?。！？\n]*/g)?.map((p) => p.trim()).filter(Boolean) ?? [];
  if (!parts.length) return;
  reading = on;
  on(true);
  for (const [i, p] of parts.entries()) {
    const u = new SpeechSynthesisUtterance(p);
    if (voice) u.voice = voice;
    if (lang) u.lang = voice?.lang ?? lang;
    if (i === parts.length - 1) u.onend = () => { if (reading === on) { on(false); reading = null; } };
    speechSynthesis.speak(u);
  }
}
export function SpeakButton({ text, label = "Read it out" }: { text: string; label?: string }) {
  const [on, setOn] = useState(false), mine = useRef(false);
  useEffect(() => () => { if (mine.current) hush(); }, []);
  if (!("speechSynthesis" in window) || !text.trim()) return null;
  return <button className={`whyb speak ${on ? "on" : ""}`} title={on ? "Stop reading" : label} aria-label={on ? "Stop reading" : label} onClick={(e) => { e.stopPropagation(); if (on) hush(); else read(text, languageOf(text), (x) => { mine.current = x; setOn(x); }); }}><Icon name={on ? "stop" : "speak"} size={13} /></button>;
}

// ── Speaking an answer ────────────────────────────────────────────────────

interface Heard { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }
interface Listener { lang: string; continuous: boolean; interimResults: boolean; start: () => void; stop: () => void; onresult: (e: Heard) => void; onend: () => void; onerror: (e: { error: string }) => void }
const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition as (new () => Listener) | undefined;
const LANGS: [string, string][] = [["en-US", "English"], ["de-DE", "German"], ["fr-FR", "French"], ["es-ES", "Spanish"], ["it-IT", "Italian"], ["pt-BR", "Portuguese"], ["nl-NL", "Dutch"], ["pl-PL", "Polish"], ["sv-SE", "Swedish"], ["ru-RU", "Russian"], ["uk-UA", "Ukrainian"], ["ja-JP", "Japanese"], ["ko-KR", "Korean"], ["zh-CN", "Chinese"], ["ar-EG", "Arabic"], ["hi-IN", "Hindi"]];
const WRONG: Record<string, string> = { "not-allowed": "The browser may not use the microphone here. You can change that beside the address.", "audio-capture": "There is no microphone.", network: "The browser couldn't reach its speech service.", "language-not-supported": "The browser doesn't know this language." };

/** Speaking instead of writing. The browser does it, and says nothing about where the sound goes, so the page does. */
export function Dictate({ onText }: { onText: (text: string) => void }) {
  const [on, setOn] = useState(false), [half, setHalf] = useState(""), [lang, setLang] = useState(() => localStorage.getItem("speech.lang") || LANGS.find(([l]) => l.slice(0, 2) === navigator.language.slice(0, 2))?.[0] || "en-US");
  const it = useRef<Listener | null>(null), put = useRef(onText);
  put.current = onText;
  useEffect(() => () => it.current?.stop(), []);
  if (!Recognition) return null;
  const start = () => {
    const l: Listener = new Recognition();
    Object.assign(l, { lang, continuous: true, interimResults: true });
    l.onresult = (e) => { let open = ""; for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) put.current(r[0].transcript.trim()); else open += r[0].transcript; } setHalf(open); };
    l.onend = () => { setOn(false); setHalf(""); it.current = null; };
    l.onerror = (e) => { if (WRONG[e.error]) toast(WRONG[e.error], true); };
    it.current = l;
    try { l.start(); setOn(true); } catch { it.current = null; }
  };
  if (on) return <span className="row listening"><IconButton name="mic" label="Stop listening" on onClick={() => it.current?.stop()} /><span className="small dim cut">{half || "Listening"}</span></span>;
  return (
    <Popup className="up speaks" button={(open) => <IconButton name="mic" label="Speak your answer" onClick={() => { if (localStorage.getItem("speech.ok")) start(); else open(); }} />}>{(close) => (
      <div style={{ display: "grid", gap: 10, padding: 8 }}>
        <p className="small">Your browser turns speech into text. Chrome and Edge usually send the sound to Google or Microsoft for that. The app itself gets only the text and keeps no sound.</p>
        <label className="row"><span className="small dim">You speak</span><select className="input" value={lang} onChange={(e) => { setLang(e.target.value); localStorage.setItem("speech.lang", e.target.value); }}>{LANGS.map(([l, name]) => <option key={l} value={l}>{name}</option>)}</select></label>
        <div className="row"><button className="btn sm go" onClick={() => { localStorage.setItem("speech.ok", "1"); close(); start(); }}>Start</button><button className="btn sm plain" onClick={close}>Cancel</button></div>
      </div>)}</Popup>
  );
}
/** Asks again about the language and where the sound goes. */
export const forgetSpeech = () => localStorage.removeItem("speech.ok");
