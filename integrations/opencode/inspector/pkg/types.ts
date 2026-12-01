import type { Plugin } from "@opencode/plugin/tui";
import type { Views } from "./views.ts";

export type Ctx = Plugin.Context;
export type TaskClaim = {
  state: "live" | "expired";
  sessionId: string | null;
  threadId: string | null;
  renewedAt: number | null;
  leaseMs: number | null;
  expiresAt: number | null;
};
export type TaskSummary = {
  key: string;
  title: string;
  status: string;
  column: string;
  columnCategory: string | null;
  priority: string | null;
  labels: string[];
  claim: TaskClaim | null;
};
export type Relation = {
  type: string;
  /** Null for a symmetric relation. */
  direction: string | null;
  task: {
    key: string;
    title: string;
    status: string;
    column: string;
  };
};
export type TaskComment = {
  key: string;
  text: string;
  createdAt: number | null;
};
export type TaskDetail = {
  key: string;
  title: string;
  status: string;
  column: string;
  priority: string | null;
  dueAt: number | null;
  labels: string[];
  claim: TaskClaim | null;
  /** Who holds the claim, as the CLI names them. */
  claimHolder: { name: string; kind: string | null } | null;
  relations: Relation[];
  comments: TaskComment[];
  description: string;
  createdAt: number | null;
  updatedAt: number | null;
};
export type Excerpt = {
  before: string;
  match: string;
  after: string;
};
export type Loaded<T> =
  | {
      ok: true;
      value: T;
    }
  | {
      ok: false;
      error: string;
      code?: string;
      reason?: string;
    };
export type Mention = {
  key: string;
  count: number;
};
export type Scan = {
  known: Mention[];
  unknown: Mention[];
  tokens: number;
  textParts: number;
  streamingParts: number;
  zinnCommands: number;
  ms: number;
};
export type DetailState =
  | {
      kind: "loading";
    }
  | {
      kind: "ready";
      detail: TaskDetail;
      views: Views;
    }
  | {
      kind: "error";
      error: string;
    }
  | {
      kind: "incompatible";
      error: string;
    };
