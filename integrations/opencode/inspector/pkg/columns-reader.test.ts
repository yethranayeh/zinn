import type { DetailRunner } from "./detail-reader.ts";

import { describe, expect, test } from "bun:test";

import { createColumnsReader, parseColumnNames, projectKeyOf } from "./columns-reader.ts";

const columnList = (names: Array<string>) =>
  JSON.stringify(names.map((name) => ({ name, category: "todo", task_count: 0 })));

describe("projectKeyOf", () => {
  test("takes everything before the final number as the project", () => {
    expect(projectKeyOf("APP-12")).toBe("APP");
    expect(projectKeyOf("MY-PROJ-3")).toBe("MY-PROJ");
  });

  test("a key without a trailing number has no project", () => {
    expect(projectKeyOf("APP")).toBeUndefined();
    expect(projectKeyOf("APP-X")).toBeUndefined();
  });
});

describe("parseColumnNames", () => {
  test("keeps the given order, including columns no task sits in", () => {
    expect(parseColumnNames(columnList(["Backlog", "Review", "Done"]))).toEqual({
      ok: true,
      value: ["Backlog", "Review", "Done"],
    });
  });

  test("bad json and a wrong shape are errors, not empty lists", () => {
    expect(parseColumnNames("nope").ok).toBe(false);
    expect(parseColumnNames("{}").ok).toBe(false);
  });
});

describe("createColumnsReader", () => {
  test("lists the key's project columns with one CLI call", async () => {
    const calls: Array<{ directory: string; argv: Array<string> }> = [];
    const run: DetailRunner = (directory, argv) => {
      calls.push({ directory, argv });
      return Promise.resolve({ ok: true, value: columnList(["Backlog", "Review"]) });
    };
    const read = await createColumnsReader({ run }).columns("/store", "APP-7");
    expect(read).toEqual({ kind: "ready", error: "", columns: ["Backlog", "Review"] });
    expect(calls).toEqual([
      { directory: "/store", argv: ["project", "column", "list", "APP", "--json"] },
    ]);
  });

  test("a key without a project makes no CLI call", async () => {
    let calls = 0;
    const run: DetailRunner = () => {
      calls += 1;
      return Promise.resolve({ ok: true, value: "[]" });
    };
    const read = await createColumnsReader({ run }).columns("/store", "APP");
    expect(read.kind).toBe("error");
    expect(calls).toBe(0);
  });

  test("a refused read carries the CLI's message", async () => {
    const run: DetailRunner = () =>
      Promise.resolve({ ok: false, error: 'Project "APP" does not exist', code: "missing" });
    const read = await createColumnsReader({ run }).columns("/store", "APP-1");
    expect(read).toEqual({
      kind: "error",
      error: 'Project "APP" does not exist',
      columns: [],
    });
  });
});
