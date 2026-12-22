import type { SessionActivity, SessionActivityEvent, TaskEntry } from "../rpc.ts";

import { isRecord } from "../parse.ts";

/** Task changes shown in the panel. Older ones are counted, not listed. */
export const RECEIPT_LIMIT = 25;
/** How often an open panel asks for the cached activity again. */
export const RECEIPT_POLL_MS = 60_000;
/** Why a change has no title: the board read does not hold its stored ID. */
export const NOT_ON_BOARD = "not on the board";

export type ReceiptTask = Pick<TaskEntry, "id" | "key" | "title" | "column" | "columnCategory">;

/**
 * The board row for one stored task ID. Return undefined when the board does not
 * hold the ID. A task that holds the same key is a different task when its id differs.
 */
export type ReceiptLookup = (entityId: string) => ReceiptTask | undefined;

export type ReceiptGroup = {
  entityId: string;
  key: string;
  title: string;
  column: string;
  columnCategory: string | null;
  events: Array<SessionActivityEvent>;
};

export type ReceiptGroups = {
  groups: Array<ReceiptGroup>;
  hidden: number;
};

const asRecord = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

const columnName = (value: unknown): string => {
  if (typeof value === "string") {
    return value;
  }
  if (isRecord(value) && typeof value["name"] === "string") {
    return value["name"];
  }
  return "";
};

const labelWords = (value: unknown): string => {
  if (!isRecord(value)) {
    return "";
  }
  const names = (key: string): Array<string> => {
    const list = value[key];
    return Array.isArray(list)
      ? list.filter((item): item is string => typeof item === "string")
      : [];
  };
  return [
    ...names("added").map((name) => `+${name}`),
    ...names("removed").map((name) => `−${name}`),
  ].join(" ");
};

const EDIT_FIELD_WORDS: Readonly<Record<string, string>> = {
  title: "title",
  description: "description",
  priority: "priority",
  due_at: "due date",
};

const ACTION_WORDS: Readonly<Record<string, string>> = {
  archive: "archived",
  unarchive: "unarchived",
  delete: "deleted",
  order: "reordered",
  relation_create: "added a relation",
  relation_delete: "removed a relation",
  comment_create: "commented",
  comment_edit: "edited a comment",
  comment_delete: "deleted a comment",
  claim: "claimed",
  claim_take: "took over the claim",
  claim_heartbeat: "renewed its claim",
  claim_release: "released its claim",
  upgrade: "upgraded",
};

/** One line for a recorded change, worded from the row's own changes. */
export function describeEvent(action: string, changes: unknown): string {
  const payload = asRecord(changes);

  if (action === "create") {
    const column = columnName(payload["column"]);
    return column === "" ? "created" : `created in ${column}`;
  }

  if (action === "move") {
    const columns = payload["column"];
    const from = Array.isArray(columns) ? columnName(columns[0]) : "";
    const to = Array.isArray(columns) ? columnName(columns[1]) : "";
    return from === "" || to === "" ? "moved" : `moved ${from} → ${to}`;
  }

  if (action === "edit") {
    const labels = labelWords(payload["labels"]);
    const fields = Object.keys(EDIT_FIELD_WORDS)
      .filter((field) => field in payload)
      .map((field) => EDIT_FIELD_WORDS[field] ?? field);
    if (fields.length === 0) {
      return labels === "" ? "edited" : labels;
    }
    return labels === "" ? `edited ${fields.join(", ")}` : `edited ${fields.join(", ")}, ${labels}`;
  }

  return ACTION_WORDS[action] ?? action.replaceAll("_", " ");
}

/** Groups by stored task ID, in the order each group's newest change appears. */
export function receiptGroups(
  events: ReadonlyArray<SessionActivityEvent>,
  lookup: ReceiptLookup,
  limit = RECEIPT_LIMIT,
): ReceiptGroups {
  const shown = events.slice(0, Math.max(0, limit));
  const groups: Array<ReceiptGroup> = [];

  for (const event of shown) {
    let group = groups.find((item) => item.entityId === event.entityId);
    if (group === undefined) {
      const task = lookup(event.entityId);
      group = {
        entityId: event.entityId,
        key: task?.key ?? event.taskKey ?? "",
        title: task?.title ?? NOT_ON_BOARD,
        column: task?.column ?? "",
        columnCategory: task?.columnCategory ?? null,
        events: [],
      };
      groups.push(group);
    }
    group.events.push(event);
  }

  return { groups, hidden: events.length - shown.length };
}

export type ReceiptState = {
  session: string;
  request: number;
  loading: boolean;
  events: ReadonlyArray<SessionActivityEvent>;
  board: ReadonlyMap<string, TaskEntry>;
  readAt: number;
  error: string;
};

export const EMPTY_RECEIPT: ReceiptState = {
  session: "",
  request: 0,
  loading: false,
  events: [],
  board: new Map(),
  readAt: 0,
  error: "",
};

/** Starts a read. A new session drops the previous session's rows before the read lands. */
export function beginReceipt(state: ReceiptState, session: string, request: number): ReceiptState {
  if (session === state.session) {
    return { ...state, request, loading: true };
  }
  return { session, request, loading: true, events: [], board: new Map(), readAt: 0, error: "" };
}

export type ReceiptAnswer = {
  activity: SessionActivity;
  board: ReadonlyMap<string, TaskEntry> | undefined;
};

/** Keeps an answer only for the session and request that are still current. */
export function settleReceipt(
  state: ReceiptState,
  session: string,
  request: number,
  answer: ReceiptAnswer,
): ReceiptState {
  if (session !== state.session || request !== state.request) {
    return state;
  }
  return {
    session,
    request,
    loading: false,
    events: answer.activity.events,
    board: answer.board ?? state.board,
    readAt: answer.activity.readAt,
    error: answer.activity.error,
  };
}
