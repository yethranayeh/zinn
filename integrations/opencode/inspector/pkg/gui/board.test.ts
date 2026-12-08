import { describe, expect, test } from "bun:test";

import type { ColumnCount, TaskClaim, TaskEntry } from "../rpc.ts";
import type { Views } from "../views-parse.ts";

import { boardColumns, boardRow } from "./board.ts";

const NOW = Date.parse("2026-12-08T12:00:00.000Z");

const task = (patch: Partial<TaskEntry> & { key: string }): TaskEntry => ({
  id: patch.key,
  title: patch.key,
  status: "Active",
  column: "Todo",
  columnCategory: null,
  priority: null,
  labels: [],
  claim: null,
  ...patch,
});

const claim = (patch: Partial<TaskClaim> = {}): TaskClaim => ({
  state: "live",
  sessionId: null,
  threadId: null,
  renewedAt: null,
  leaseMs: null,
  expiresAt: null,
  ...patch,
});

const views = (): Views => ({
  cliVersion: "0.47.0",
  sections: [],
  relations: {},
  priorities: { high: { word: "High", initial: "H" } },
  claimHolder: {
    thisSession: { glyph: "●", words: "claimed here" },
    otherHolder: { glyph: "○", words: "claimed elsewhere" },
  },
});

const columns = (...names: string[]): ColumnCount[] =>
  names.map((name) => ({ name, count: 0, category: "active" }));

describe("boardColumns", () => {
  test("keeps the column order and each column's task order", () => {
    const board = boardColumns(columns("Todo", "In Progress", "Done"), [
      task({ key: "A-2", column: "In Progress" }),
      task({ key: "A-1", column: "Todo" }),
      task({ key: "A-3", column: "In Progress" }),
    ]);

    expect(board.map((column) => column.name)).toEqual(["Todo", "In Progress", "Done"]);
    expect(board[0]!.tasks.map((entry) => entry.key)).toEqual(["A-1"]);
    expect(board[1]!.tasks.map((entry) => entry.key)).toEqual(["A-2", "A-3"]);
    expect(board[2]!.tasks).toEqual([]);
  });

  test("leaves archived tasks and tasks in an unlisted column out", () => {
    const board = boardColumns(columns("Todo", "Done"), [
      task({ key: "A-1", column: "Todo" }),
      task({ key: "A-2", column: "Todo", status: "Archived" }),
      task({ key: "A-3", column: "Backlog" }),
    ]);

    expect(board[0]!.tasks.map((entry) => entry.key)).toEqual(["A-1"]);
    expect(board[1]!.tasks).toEqual([]);
  });
});

describe("boardRow", () => {
  test("uses the description's priority word", () => {
    const row = boardRow(task({ key: "A-1", priority: "high" }), views(), new Set(), NOW);

    expect(row.priority).toBe("High");
  });

  test("marks a claim held by this session", () => {
    const row = boardRow(
      task({ key: "A-1", claim: claim({ sessionId: "ses_here" }) }),
      views(),
      new Set(["ses_here"]),
      NOW,
    );

    expect(row.claim).toEqual({ glyph: "●", words: "claimed here" });
  });

  test("marks a claim held elsewhere", () => {
    const row = boardRow(
      task({ key: "A-1", claim: claim({ sessionId: "ses_other" }) }),
      views(),
      new Set(["ses_here"]),
      NOW,
    );

    expect(row.claim).toEqual({ glyph: "○", words: "claimed elsewhere" });
  });

  test("has no claim mark without a claim or without views", () => {
    const noClaim = boardRow(task({ key: "A-1" }), views(), new Set(["ses_here"]), NOW);
    expect(noClaim.claim).toBeUndefined();

    const noViews = boardRow(
      task({ key: "A-1", claim: claim({ sessionId: "ses_here" }) }),
      undefined,
      new Set(["ses_here"]),
      NOW,
    );
    expect(noViews.claim).toBeUndefined();
  });

  test("reads the age from updatedAt against a fixed now", () => {
    const updatedAt = NOW - 5 * 60 * 1_000;
    const row = boardRow(task({ key: "A-1", updatedAt }), views(), new Set(), NOW);

    expect(row.age).toBe("5 min ago");
  });

  test("has no age without updatedAt", () => {
    const row = boardRow(task({ key: "A-1" }), views(), new Set(), NOW);

    expect(row.age).toBe("");
  });
});
