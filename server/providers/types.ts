export type ProviderId = "claude" | "codex" | "antigravity" | "omp";
export const PROVIDERS: ProviderId[] = ["claude", "codex", "antigravity", "omp"];

/** A signed-in account. `home` is a separate profile folder, or null for the tool's own default sign-in. */
export interface Account {
  id: string;
  provider: ProviderId;
  name: string;
  home: string | null;
}

/**
 * What an agent may do.
 *  tutor    only the app's own tools
 *  research the app's tools plus web search
 *  read     the app's tools plus reading files in its folder
 *  build    the app's tools plus editing files in its folder
 */
export type Access = "tutor" | "research" | "read" | "build";

export interface AgentOptions {
  account: Account;
  model: string;
  effort: string;
  access: Access;
  system: string;
  cwd: string;
  /** Where the bridge finds the app, and the key to this conversation's tools. */
  tools: { url: string; token: string };
  catalog: { name: string; description: string; inputSchema: Record<string, unknown> }[];
}

export interface TurnInput {
  text: string;
  /** Absolute paths of images to attach. */
  images?: string[];
}

export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "status"; text: string }
  | { type: "tool"; id: string; name: string; detail: string; state: "running" | "done" | "failed" }
  | { type: "model"; model: string };

export type FailureKind = "limit" | "signin" | "stopped" | "missing" | "error";
export type TurnResult = { ok: true; text: string } | { ok: false; kind: FailureKind; message: string; text: string };

/** One running CLI conversation. It can take several turns and ends when closed. */
export interface AgentProcess {
  readonly alive: boolean;
  turn(input: TurnInput, on: (e: AgentEvent) => void): Promise<TurnResult>;
  interrupt(): void;
  close(): void;
}

export interface ModelOffer {
  id: string;
  name: string;
  efforts: string[];
  isDefault?: boolean;
  /** What its maker says about it. */
  about?: string;
  /** Kept by its maker for those who still want it. */
  old?: boolean;
  /** False when it can't read pictures. */
  sees?: boolean;
}

export interface UsageWindow {
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  /** It only counts for models with one of these words in their id. */
  part?: string;
}

const LIMIT = [
  "usage limit", "rate limit", "hit your limit", "limit reached", "reached your limit", "quota", "out of credits", "usage credits",
  "too many requests", "resource_exhausted", "resource exhausted", "insufficient credits", "exceeded your current",
  "usage_limit_reached", "weekly limit", "5-hour limit", "session limit",
];
const SIGN_IN = [
  "not logged in", "please run /login", "log in again", "sign in again", "invalid authentication", "authentication_error",
  "unauthorized", "401", "oauth token has expired", "login required", "not signed in", "authentication required", "refresh token",
];

export function classify(message: string): FailureKind {
  const low = message.toLowerCase();
  if (LIMIT.some((p) => low.includes(p))) return "limit";
  if (SIGN_IN.some((p) => low.includes(p))) return "signin";
  return "error";
}
