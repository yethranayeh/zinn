import type { TaskEntry } from "../rpc.ts";

import { describe, expect, test } from "bun:test";

import { insertText, taskPickerOptions } from "./task-picker.ts";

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

const board = (...tasks: Array<TaskEntry>) =>
  new Map<string, TaskEntry>(tasks.map((item) => [item.key, item] as const));

describe("taskPickerOptions", () => {
  test("lists the newest update first", () => {
    const options = taskPickerOptions(
      board(
        task({ key: "APP-1", updatedAt: 1_000 }),
        task({ key: "APP-2", updatedAt: 3_000 }),
        task({ key: "APP-3", updatedAt: 2_000 }),
      ),
    );

    expect(options.map((option) => option.value)).toEqual(["APP-2", "APP-3", "APP-1"]);
  });

  test("breaks a tie by key ascending", () => {
    const options = taskPickerOptions(
      board(
        task({ key: "APP-2", updatedAt: 1_000 }),
        task({ key: "APP-1", updatedAt: 1_000 }),
        task({ key: "APP-3", updatedAt: 1_000 }),
      ),
    );

    expect(options.map((option) => option.value)).toEqual(["APP-1", "APP-2", "APP-3"]);
  });

  test("leaves archived tasks out", () => {
    const options = taskPickerOptions(
      board(task({ key: "APP-1", status: "Active" }), task({ key: "APP-2", status: "Archived" })),
    );

    expect(options.map((option) => option.value)).toEqual(["APP-1"]);
  });

  test("carries the key, title and column", () => {
    const [option] = taskPickerOptions(
      board(task({ key: "APP-9", title: "Nine", column: "Review" })),
    );

    expect(option).toEqual({
      title: "APP-9 · Nine",
      description: "Review",
      value: "APP-9",
    });
  });

  test("an empty board gives no options", () => {
    expect(taskPickerOptions(board())).toEqual([]);
  });

  test("a task without an update time sorts last", () => {
    const options = taskPickerOptions(
      board(task({ key: "APP-1", updatedAt: 1_000 }), task({ key: "APP-2" })),
    );

    expect(options.map((option) => option.value)).toEqual(["APP-1", "APP-2"]);
  });
});

describe("insertText", () => {
  test("wraps the key in the mention form with one trailing space", () => {
    expect(insertText("DEMO-9")).toBe("::DEMO-9 ");
  });
});
