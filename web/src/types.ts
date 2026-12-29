import type { AdditionView } from "../../server/additions/additions.ts";
import type { Maker } from "../../server/additions/maker.ts";
import type { Choice } from "../../server/app.ts";
import type { cardCounts, CardView } from "../../server/cards.ts";
import type { NoteRow, NoteView } from "../../server/notes.ts";
import type { Prefs } from "../../server/prefs.ts";
import type { Progress } from "../../server/progress.ts";
import type { ModelOffer, ProviderId, UsageWindow } from "../../server/providers/types.ts";
import type { Hit } from "../../server/search.ts";
import type { Search } from "../../server/sources/librarian.ts";
import type { MessageView, TopicRow, TopicView as Topic } from "../../server/view.ts";
import type { Workshop } from "../../server/workshop/workshop.ts";
import type { skillEvidence } from "../../server/view.ts";
import type { SkillView } from "../../server/tutor/state.ts";

export type { AdditionView, CardView, Choice, Hit, MessageView, ModelOffer, NoteRow, NoteView, Prefs, Progress, ProviderId, SkillView, TopicRow };
/** `mark` stands for the state of the plan, which is only sent when it has changed. */
export type TopicView = Topic & { search: Search; mark: string };
export type Live = Topic["live"];
export type SkillDetail = NonNullable<ReturnType<typeof skillEvidence>>;
export type WorkshopView = ReturnType<Workshop["view"]> & { last: string };
export type Proposal = WorkshopView["proposals"][number];
export interface Additions { list: AdditionView[]; maker: ReturnType<Maker["view"]> }
export interface AccountView {
  id: string; provider: ProviderId; providerName: string; name: string; own: boolean;
  installed: boolean; signedIn: boolean | null; usage: UsageWindow[]; models: ModelOffer[]; checked: number; busy: string; error: string;
}
export interface AppState {
  boot: string; preview: boolean; accounts: AccountView[]; topics: TopicRow[]; prefs: Prefs; cards: ReturnType<typeof cardCounts>;
  choices: Record<"tutor" | "planner" | "librarian" | "builder", Choice>;
  ownChoices: { planner: boolean; librarian: boolean; builder: boolean };
  workshop: { ideas: number; ready: number; building: number };
}
export interface Source {
  id: number; topic_id: number; kind: string; title: string; url: string; byline: string; why: string; state: string; words: number;
  added_by: string; opened_at: string | null; created_at: string; topic?: string;
}
export interface SourceDoc extends Source { html: string; hasFile: boolean; place: string; outline: { anchor: string; heading: string; depth: number }[] }
