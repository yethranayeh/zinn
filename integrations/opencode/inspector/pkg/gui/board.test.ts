import type { ColumnCount, TaskClaim, TaskEntry } from "../rpc.ts";
import type { Views } from "../views-parse.ts";
import type { BoardFilter } from "./board.ts";

import { describe, expect, test } from "bun:test";

import {
  boardColumns,
  boardFilterValues,
  boardRow,
  boardTotal,
  EMPTY_FILTER,
  matchesFilter,
  moveTargets,
  toggleCollapsed,
} from "./board.ts";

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
  editPriorities: [],
  claimHolder: {
    thisSession: { glyph: "●", words: "claimed here" },
    otherHolder: { glyph: "○", words: "claimed elsewhere" },
  },
});

const columns = (...names: Array<string>): Array<ColumnCount> =>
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

const filter = (patch: Partial<BoardFilter> = {}): BoardFilter => ({
  ...EMPTY_FILTER,
  ...patch,
});

describe("matchesFilter", () => {
  test("matches a key substring without case", () => {
    const entry = task({ key: "ABC-12" });

    expect(matchesFilter(entry, filter({ text: "abc" }))).toBe(true);
    expect(matchesFilter(entry, filter({ text: "BC-1" }))).toBe(true);
    expect(matchesFilter(entry, filter({ text: "zzz" }))).toBe(false);
  });

  test("matches a title substring anywhere", () => {
    const entry = task({ key: "A-1", title: "Write the board filters" });

    expect(matchesFilter(entry, filter({ text: "filters" }))).toBe(true);
    expect(matchesFilter(entry, filter({ text: "board" }))).toBe(true);
    expect(matchesFilter(entry, filter({ text: "menu" }))).toBe(false);
  });

  test("does not match across the key and title boundary", () => {
    const entry = task({ key: "A-1", title: "Fix board" });

    expect(matchesFilter(entry, filter({ text: "1 fix" }))).toBe(false);
    expect(matchesFilter(entry, filter({ text: "A-1" }))).toBe(true);
    expect(matchesFilter(entry, filter({ text: "board" }))).toBe(true);
  });

  test("matches a label exactly, not a substring", () => {
    const entry = task({ key: "A-1", labels: ["frontend"] });

    expect(matchesFilter(entry, filter({ label: "frontend" }))).toBe(true);
    expect(matchesFilter(entry, filter({ label: "front" }))).toBe(false);
  });

  test("matches a priority exactly", () => {
    const entry = task({ key: "A-1", priority: "high" });

    expect(matchesFilter(entry, filter({ priority: "high" }))).toBe(true);
    expect(matchesFilter(entry, filter({ priority: "hi" }))).toBe(false);
  });

  test("matches everything with an empty filter", () => {
    expect(matchesFilter(task({ key: "A-1" }), EMPTY_FILTER)).toBe(true);
  });

  test("requires every combined field to hold", () => {
    const entry = task({
      key: "A-1",
      title: "Board filters",
      labels: ["frontend"],
      priority: "high",
    });

    expect(
      matchesFilter(entry, filter({ text: "board", label: "frontend", priority: "high" })),
    ).toBe(true);
    expect(
      matchesFilter(entry, filter({ text: "board", label: "backend", priority: "high" })),
    ).toBe(false);
  });
});

describe("boardColumns under a filter", () => {
  test("keeps the order and only the matching tasks per column", () => {
    const board = boardColumns(
      columns("Todo", "In Progress", "Done"),
      [
        task({ key: "A-1", column: "Todo", labels: ["frontend"] }),
        task({ key: "A-2", column: "Todo", labels: ["backend"] }),
        task({ key: "A-3", column: "In Progress", labels: ["frontend"] }),
      ],
      filter({ label: "frontend" }),
    );

    expect(board.map((column) => column.name)).toEqual(["Todo", "In Progress", "Done"]);
    expect(board[0]!.tasks.map((entry) => entry.key)).toEqual(["A-1"]);
    expect(board[1]!.tasks.map((entry) => entry.key)).toEqual(["A-3"]);
    expect(board[2]!.tasks).toEqual([]);
  });

  test("leaves non-matching and archived tasks out", () => {
    const board = boardColumns(
      columns("Todo"),
      [
        task({ key: "A-1", column: "Todo", labels: ["frontend"] }),
        task({ key: "A-2", column: "Todo", labels: ["frontend"], status: "Archived" }),
        task({ key: "A-3", column: "Todo", labels: ["backend"] }),
      ],
      filter({ label: "frontend" }),
    );

    expect(board[0]!.tasks.map((entry) => entry.key)).toEqual(["A-1"]);
  });
});

describe("boardTotal", () => {
  test("counts every non-archived task, including a column-less one", () => {
    const tasks = [
      task({ key: "A-1", column: "Todo" }),
      task({ key: "A-2", column: "Backlog" }),
      task({ key: "A-3", column: "Todo", status: "Archived" }),
    ];

    expect(boardTotal(tasks, EMPTY_FILTER)).toBe(2);
  });

  test("a filter narrows the count", () => {
    const tasks = [task({ key: "A-1", priority: "high" }), task({ key: "A-2", priority: "low" })];

    expect(boardTotal(tasks, filter({ priority: "high" }))).toBe(1);
  });
});

describe("boardFilterValues", () => {
  test("lists only present labels, deduped and sorted", () => {
    const values = boardFilterValues(
      [task({ key: "A-1", labels: ["frontend", "bug"] }), task({ key: "A-2", labels: ["bug"] })],
      views(),
    );

    expect(values.labels).toEqual(["bug", "frontend"]);
  });

  test("orders present priorities by the description, then first seen, with their words", () => {
    const described: Views = {
      ...views(),
      priorities: {
        high: { word: "High", initial: "H" },
        low: { word: "Low", initial: "L" },
      },
    };
    const values = boardFilterValues(
      [
        task({ key: "A-1", priority: "low" }),
        task({ key: "A-2", priority: "high" }),
        task({ key: "A-3", priority: "critical" }),
      ],
      described,
    );

    expect(values.priorities).toEqual([
      { value: "high", word: "High" },
      { value: "low", word: "Low" },
      { value: "critical", word: "Critical" },
    ]);
  });

  test("omits values no drawn task carries", () => {
    expect(boardFilterValues([task({ key: "A-1" })], views())).toEqual({
      labels: [],
      priorities: [],
    });
  });
});

describe("toggleCollapsed", () => {
  test("adds then removes, returning a new set and leaving the input unchanged", () => {
    const original = new Set<string>();
    const added = toggleCollapsed(original, "Todo");

    expect([...added]).toEqual(["Todo"]);
    expect(original.size).toBe(0);

    const removed = toggleCollapsed(added, "Todo");

    expect([...removed]).toEqual([]);
    expect([...added]).toEqual(["Todo"]);
    expect(removed).not.toBe(added);
  });
});

describe("moveTargets", () => {
  test("lists the other columns in board order", () => {
    expect(moveTargets(columns("Backlog", "TODO", "Done"), "TODO")).toEqual(["Backlog", "Done"]);
  });

  test("a one-column board has no targets", () => {
    expect(moveTargets(columns("Todo"), "Todo")).toEqual([]);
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
