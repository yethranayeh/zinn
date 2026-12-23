import type { TaskClaim as RpcTaskClaim, TaskEntry } from "./rpc.ts";
import type { Views } from "./views-parse.ts";
import type { Plugin } from "@opencode/plugin/tui";

export type Ctx = Plugin.Context;
export type TaskClaim = RpcTaskClaim;
export type TaskSummary = TaskEntry;
export type Relation = {
  type: string;
  /** Null for a symmetric relation. */
  direction: string | null;
  task: {
    key: string;
    title: string;
    status: string;
    column: string;
    columnCategory: string | null;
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
  columnCategory: string | null;
  priority: string | null;
  dueAt: number | null;
  labels: Array<string>;
  claim: TaskClaim | null;
  /** Who holds the claim, as the CLI names them. */
  claimHolder: { name: string; kind: string | null } | null;
  relations: Array<Relation>;
  comments: Array<TaskComment>;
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
      changedFields?: Array<string>;
    };
export type Mention = {
  key: string;
  count: number;
};
export type Scan = {
  known: Array<Mention>;
  unknown: Array<Mention>;
  deleted: Array<Mention>;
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

export type DetailRead =
  | { kind: "ready"; error: string; views: Views; task: TaskDetail }
  | { kind: "incompatible" | "missing" | "error"; error: string; views: Views | null; task: null };

export type ViewsRead =
  | { kind: "ready"; error: string; views: Views }
  | { kind: "incompatible" | "error"; error: string; views: null };
