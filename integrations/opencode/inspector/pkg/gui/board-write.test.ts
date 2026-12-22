import type { BoardWriteResult, ConfirmableBoardWrite } from "../board-write.ts";

import { describe, expect, test } from "bun:test";

import { applyBoardWrite, boardWriteConfirmation } from "./board-write.ts";

const move: ConfirmableBoardWrite = { kind: "move", key: "APP-1", from: "Backlog", to: "Doing" };
const archive: ConfirmableBoardWrite = { kind: "archive", key: "APP-2" };

describe("boardWriteConfirmation", () => {
  test("a move names the key, the task title and the destination", () => {
    const confirmation = boardWriteConfirmation(move, "Ship the board writes");

    expect(confirmation.title).toContain("APP-1");
    expect(confirmation.description).toContain("Ship the board writes");
    expect(confirmation.title).toContain("Doing");
    expect(confirmation.confirm).toBe("Move");
  });

  test("an archive names the key and the task title", () => {
    const confirmation = boardWriteConfirmation(archive, "Retire the old board");

    expect(confirmation.title).toContain("APP-2");
    expect(confirmation.description).toContain("Retire the old board");
    expect(confirmation.confirm).toBe("Archive");
  });
});

describe("applyBoardWrite", () => {
  test("refreshes once when the write is done", async () => {
    let refreshes = 0;
    const result = await applyBoardWrite({
      write: () => Promise.resolve<BoardWriteResult>({ kind: "done", error: "" }),
      refresh: () => {
        refreshes += 1;
        return Promise.resolve();
      },
    });

    expect(result).toEqual({ kind: "done", error: "" });
    expect(refreshes).toBe(1);
  });

  test("refreshes once when the write is refused", async () => {
    let refreshes = 0;
    const result = await applyBoardWrite({
      write: () => Promise.resolve<BoardWriteResult>({ kind: "failed", error: "APP-1 moved" }),
      refresh: () => {
        refreshes += 1;
        return Promise.resolve();
      },
    });

    expect(result).toEqual({ kind: "failed", error: "APP-1 moved" });
    expect(refreshes).toBe(1);
  });

  test("a thrown write propagates and does not refresh", async () => {
    let refreshes = 0;

    await expect(
      applyBoardWrite({
        write: () => Promise.reject(new Error("the CLI is missing")),
        refresh: () => {
          refreshes += 1;
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow("the CLI is missing");
    expect(refreshes).toBe(0);
  });
});
