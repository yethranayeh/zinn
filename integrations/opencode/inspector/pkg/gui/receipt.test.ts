import type { SessionActivity, SessionActivityEvent, TaskEntry } from "../rpc.ts";
import type { ReceiptState } from "./receipt.ts";

import { describe, expect, test } from "bun:test";

import {
  EMPTY_RECEIPT,
  NOT_ON_BOARD,
  RECEIPT_LIMIT,
  beginReceipt,
  describeEvent,
  receiptGroups,
  settleReceipt,
} from "./receipt.ts";

const event = (patch: Partial<SessionActivityEvent> = {}): SessionActivityEvent => ({
  id: "event-1",
  at: 1_000,
  action: "edit",
  entityId: "task-1",
  taskKey: "APP-1",
  changes: null,
  ...patch,
});

const task = (patch: Partial<TaskEntry> = {}): TaskEntry => ({
  id: "task-1",
  key: "APP-1",
  title: "One",
  status: "Active",
  column: "Doing",
  columnCategory: "in_progress",
  priority: null,
  labels: [],
  claim: null,
  ...patch,
});

const byId = (...tasks: Array<TaskEntry>) => {
  const map = new Map<string, TaskEntry>(tasks.map((item) => [item.id, item] as const));
  return { map, lookup: (entityId: string) => map.get(entityId) };
};

const activity = (
  events: Array<SessionActivityEvent>,
  error = "",
  readAt = 1_000,
): SessionActivity => ({
  events,
  readAt,
  error,
});

const seeded = (): ReceiptState => ({
  ...EMPTY_RECEIPT,
  session: "session-1",
  request: 1,
  events: [event({ id: "old" })],
  board: byId(task()).map,
  readAt: 50,
  error: "old",
});

describe("describeEvent", () => {
  test("words a move from two column records", () => {
    expect(describeEvent("move", { column: [{ name: "Backlog" }, { name: "Done" }] })).toBe(
      "moved Backlog → Done",
    );
  });

  test("words a move from two column names", () => {
    expect(describeEvent("move", { column: ["Backlog", "Done"] })).toBe("moved Backlog → Done");
  });

  test("words a move without columns", () => {
    expect(describeEvent("move", null)).toBe("moved");
  });

  test("words a create with a column", () => {
    expect(describeEvent("create", { column: { name: "Backlog" } })).toBe("created in Backlog");
  });

  test("words a create without changes", () => {
    expect(describeEvent("create", null)).toBe("created");
  });

  test("lists the edited fields", () => {
    expect(describeEvent("edit", { title: "New", description: "Body" })).toBe(
      "edited title, description",
    );
  });

  test("words every label change", () => {
    expect(describeEvent("edit", { labels: { added: ["bug"], removed: ["ui"] } })).toBe("+bug −ui");
  });

  test("joins edited fields and label changes", () => {
    expect(describeEvent("edit", { title: "New", labels: { added: ["bug"] } })).toBe(
      "edited title, +bug",
    );
  });

  test("words a priority edit", () => {
    expect(describeEvent("edit", { priority: "high" })).toBe("edited priority");
  });

  test("words an edit without changes", () => {
    expect(describeEvent("edit", null)).toBe("edited");
  });

  test("words an action from the table", () => {
    expect(describeEvent("comment_create", null)).toBe("commented");
    expect(describeEvent("archive", null)).toBe("archived");
    expect(describeEvent("claim_heartbeat", null)).toBe("renewed its claim");
  });

  test("reads an unknown action as words", () => {
    expect(describeEvent("something_new", null)).toBe("something new");
  });
});

describe("receiptGroups", () => {
  test("orders groups by their newest change and keeps events newest first", () => {
    const result = receiptGroups(
      [
        event({ id: "event-30", entityId: "a", at: 30 }),
        event({ id: "event-20", entityId: "b", at: 20 }),
        event({ id: "event-10", entityId: "a", at: 10 }),
      ],
      () => undefined,
    );

    expect(result.groups.map((group) => group.entityId)).toEqual(["a", "b"]);
    expect(result.groups[0]?.events.map((item) => item.at)).toEqual([30, 10]);
  });

  test("keeps two stored IDs apart even when they share a key", () => {
    const board = byId(task());
    const result = receiptGroups(
      [event({ id: "event-1", entityId: "task-1" }), event({ id: "event-2", entityId: "task-2" })],
      board.lookup,
    );

    expect(result.groups).toHaveLength(2);
    expect(result.groups.map((group) => group.key)).toEqual(["APP-1", "APP-1"]);
    expect(result.groups[0]?.title).toBe("One");
    expect(result.groups[0]?.columnCategory).toBe("in_progress");
    expect(result.groups[1]?.title).toBe(NOT_ON_BOARD);
    expect(result.groups[1]?.columnCategory).toBeNull();
  });

  test("reads a change without a key or board row as not on the board", () => {
    const result = receiptGroups([event({ entityId: "task-9", taskKey: null })], () => undefined);

    expect(result.groups[0]?.key).toBe("");
    expect(result.groups[0]?.title).toBe(NOT_ON_BOARD);
  });

  test("counts the changes past the limit", () => {
    const events = Array.from({ length: 30 }, (_, index) =>
      event({ id: `event-${index}`, entityId: `task-${index}`, at: index }),
    );
    const result = receiptGroups(events, () => undefined);

    expect(result.hidden).toBe(5);
    expect(result.groups).toHaveLength(RECEIPT_LIMIT);
    expect(result.groups[0]?.entityId).toBe("task-0");
  });
});

describe("receipt state", () => {
  test("a new session drops the previous rows before the read lands", () => {
    const next = beginReceipt(seeded(), "session-2", 2);

    expect(next.session).toBe("session-2");
    expect(next.request).toBe(2);
    expect(next.loading).toBe(true);
    expect(next.events).toEqual([]);
    expect(next.board.size).toBe(0);
    expect(next.readAt).toBe(0);
    expect(next.error).toBe("");
  });

  test("a late answer for the previous session and request is ignored", () => {
    const state = beginReceipt(seeded(), "session-2", 2);
    const late = settleReceipt(state, "session-1", 1, {
      activity: activity([event()]),
      board: undefined,
    });

    expect(late).toBe(state);
  });

  test("the same session keeps its rows while the next read runs", () => {
    const state = seeded();
    const next = beginReceipt(state, "session-1", 2);

    expect(next.events).toBe(state.events);
    expect(next.request).toBe(2);
    expect(next.loading).toBe(true);
  });

  test("only the current request settles", () => {
    const state = beginReceipt(seeded(), "session-1", 2);
    const stale = settleReceipt(state, "session-1", 1, {
      activity: activity([event({ id: "new" })]),
      board: undefined,
    });
    const fresh = settleReceipt(state, "session-1", 2, {
      activity: activity([event({ id: "new" })], "", 99),
      board: undefined,
    });

    expect(stale).toBe(state);
    expect(fresh.loading).toBe(false);
    expect(fresh.events.map((item) => item.id)).toEqual(["new"]);
    expect(fresh.readAt).toBe(99);
  });

  test("a failed answer keeps the previous board", () => {
    const state = beginReceipt(seeded(), "session-1", 2);
    const board = state.board;
    const next = settleReceipt(state, "session-1", 2, {
      activity: activity([], "boom", 0),
      board: undefined,
    });

    expect(next.error).toBe("boom");
    expect(next.loading).toBe(false);
    expect(next.board).toBe(board);
    expect(next.events).toEqual([]);
  });
});
