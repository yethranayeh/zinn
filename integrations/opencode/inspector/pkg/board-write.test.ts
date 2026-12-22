import type { BoardWrite } from "./board-write.ts";
import type { DetailRunner } from "./detail-reader.ts";

import { describe, expect, test } from "bun:test";

import { boardWriteArgv, createBoardWriter, moveTargets } from "./board-write.ts";

const move: BoardWrite = { kind: "move", key: "APP-1", from: "Backlog", to: "Doing" };
const archive: BoardWrite = { kind: "archive", key: "APP-2" };
const edit: BoardWrite = {
  kind: "edit",
  key: "APP-3",
  title: { value: "New title", expected: "Old title" },
  description: { value: "Line one\nLine two", expected: "Old body" },
  priority: { value: null, expected: "high" },
};

describe("boardWriteArgv", () => {
  test("passes the drawn column as the move's from column", () => {
    expect(boardWriteArgv(move)).toEqual([
      "task",
      "move",
      "APP-1",
      "Doing",
      "--from",
      "Backlog",
      "--json",
    ]);
  });

  test("archives one task by key", () => {
    expect(boardWriteArgv(archive)).toEqual(["task", "archive", "APP-2", "--json"]);
  });

  test("builds the edit argv with expected guards and priority clearing", () => {
    expect(boardWriteArgv(edit)).toEqual([
      "task",
      "edit",
      "APP-3",
      "--title=New title",
      "--expect-title=Old title",
      "--description=Line one\nLine two",
      "--expect-description=Old body",
      "--priority=none",
      "--expect-priority=high",
      "--json",
    ]);
  });
});

describe("moveTargets", () => {
  test("lists every other column in order, empty ones included", () => {
    const columns = [{ name: "Backlog" }, { name: "Review" }, { name: "Done" }];
    expect(moveTargets(columns, "Backlog")).toEqual(["Review", "Done"]);
    expect(moveTargets(columns, "Elsewhere")).toEqual(["Backlog", "Review", "Done"]);
  });
});

describe("createBoardWriter", () => {
  test("a successful write runs once with the directory and argv and is done", async () => {
    const calls: Array<{ directory: string; argv: Array<string> }> = [];
    const run: DetailRunner = (directory, argv) => {
      calls.push({ directory, argv });
      return Promise.resolve({ ok: true, value: "" });
    };
    const writer = createBoardWriter({ run });

    const result = await writer.write("/store", move);

    expect(result).toEqual({ kind: "done", error: "" });
    expect(calls).toEqual([{ directory: "/store", argv: boardWriteArgv(move) }]);
  });

  test("a refused write carries the CLI's message and runs once", async () => {
    const calls: Array<{ directory: string; argv: Array<string> }> = [];
    const run: DetailRunner = (directory, argv) => {
      calls.push({ directory, argv });
      return Promise.resolve({
        ok: false,
        error: "APP-2 is archived",
        code: "conflict",
      });
    };
    const writer = createBoardWriter({ run });

    const result = await writer.write("/store", archive);

    expect(result).toEqual({ kind: "failed", error: "APP-2 is archived" });
    expect("changedFields" in result).toBe(false);
    expect("reason" in result).toBe(false);
    expect(calls).toEqual([{ directory: "/store", argv: boardWriteArgv(archive) }]);
  });

  test("an edit runs once and a stale refusal carries changedFields and reason", async () => {
    const calls: Array<{ directory: string; argv: Array<string> }> = [];
    const run: DetailRunner = (directory, argv) => {
      calls.push({ directory, argv });
      return Promise.resolve({
        ok: false,
        error: "Expected values no longer match APP-3: title",
        code: "conflict",
        reason: "value_changed",
        changedFields: ["title"],
      });
    };
    const writer = createBoardWriter({ run });

    const result = await writer.write("/store", edit);

    expect(result).toEqual({
      kind: "failed",
      error: "Expected values no longer match APP-3: title",
      changedFields: ["title"],
      reason: "value_changed",
    });
    expect(calls).toEqual([{ directory: "/store", argv: boardWriteArgv(edit) }]);
  });

  test("a successful edit is done", async () => {
    const calls: Array<{ directory: string; argv: Array<string> }> = [];
    const run: DetailRunner = (directory, argv) => {
      calls.push({ directory, argv });
      return Promise.resolve({ ok: true, value: "" });
    };

    const result = await createBoardWriter({ run }).write("/store", edit);

    expect(result).toEqual({ kind: "done", error: "" });
    expect(calls).toEqual([{ directory: "/store", argv: boardWriteArgv(edit) }]);
  });
});
