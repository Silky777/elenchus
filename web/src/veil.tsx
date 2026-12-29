import { useEffect, type ReactNode } from "react";
import { post } from "./api.ts";
import { Icon } from "./icons.tsx";
import { attempt } from "./store.ts";
import type { TopicView } from "./types.ts";

/** While a question waits, sources and notes are covered. Opening them is allowed and gets recorded. */
export function Veil({ t, children, what }: { t: TopicView; children: ReactNode; what: string }) {
  if (t.mode === "assessment") return <div className="veil" style={{ position: "static", minHeight: 260 }}><Icon name="lock" size={26} /><p>{what} stays closed during the assessment.</p></div>;
  const elsewhere = t.question?.state !== "open" || t.question.openedBook;
  if (t.covered) return (
    <div className="veil" style={{ position: "static", minHeight: 300 }}>
      <Icon name="eye" size={26} />
      <p>A question is waiting{elsewhere ? " in another chat of this topic" : ""}. Try it from memory first: struggling to recall is the part that teaches.</p>
      <button className="btn" onClick={() => void attempt(() => post(`/api/topics/${t.id}/opened`))}>Open it anyway</button>
      <p className="small faint">Your answer still counts. It just won't show that you know it from memory.</p>
    </div>
  );
  if (t.live.busy && t.session?.mode === "review") return <div className="veil" style={{ position: "static", minHeight: 260 }}><Icon name="eye" size={26} /><p>{what} stays covered until the next review question is here.</p></div>;
  return <><InView id={t.id} />{children}</>;
}
/** Tells the app that something to read is in view, but not for a passing glance. */
function InView({ id }: { id: number }) {
  useEffect(() => {
    const tell = () => { if (document.visibilityState === "visible") void post(`/api/topics/${id}/reading`).catch(() => {}); };
    const first = setTimeout(tell, 8000), each = setInterval(tell, 60_000);
    return () => { clearTimeout(first); clearInterval(each); };
  }, [id]);
  return null;
}
