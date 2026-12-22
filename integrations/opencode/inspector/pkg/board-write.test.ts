import type { BoardWrite } from "./board-write.ts";
import type { DetailRunner } from "./detail-reader.ts";

import { describe, expect, test } from "bun:test";

import { boardWriteArgv, createBoardWriter, moveTargets } from "./board-write.ts";

const move: BoardWrite = { kind: "move", key: "APP-1", from: "Backlog", to: "Doing" };
const archive: BoardWrite = { kind: "archive", key: "APP-2" };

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
    expect(calls).toEqual([{ directory: "/store", argv: boardWriteArgv(archive) }]);
  });
});
