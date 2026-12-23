import { expect, test } from "bun:test";

import { scanSession } from "./scan.ts";
test("counts zinn commands a Code Mode script runs", () => {
  const messages = [
    {
      type: "assistant",
      time: { completed: 1 },
      content: [
        {
          type: "tool",
          name: "execute",
          state: {
            status: "completed",
            input: { code: "await tools.shell({ command: 'zinn task list' })" },
            metadata: {
              toolCalls: [
                { tool: "shell", status: "completed", input: { command: "zinn task list" } },
                { tool: "shell", status: "completed", input: { command: "echo hello" } },
              ],
            },
          },
        },
        {
          type: "tool",
          name: "shell",
          state: { status: "completed", input: { command: "zinn task list" } },
        },
      ],
    },
  ];
  const ctx = { data: { session: { message: { list: () => messages } } } } as any;
  expect(scanSession(ctx, "ses_code_mode", new Map()).zinnCommands).toBe(2);
});
test("scans completed prose and the latest plan with project-aware recency", () => {
  const summary = (key: string) => ({
    key,
    title: key,
    status: "Active",
    column: "TODO",
    priority: null,
    labels: [],
  });
  const map = new Map([
    ["ZTP-1", summary("ZTP-1")],
    ["ZTP-3", summary("ZTP-3")],
  ]);
  const messages: Array<any> = [
    { type: "user", text: "please look at ZTP-1" },
    {
      type: "assistant",
      time: { completed: 1 },
      content: [
        { type: "text", text: "checking ZTP-2" },
        {
          type: "tool",
          name: "bash",
          state: { status: "completed", input: { command: "echo ZTP-9" } },
        },
        {
          type: "tool",
          name: "todowrite",
          state: { status: "completed", input: { todos: [{ content: "old ZTP-4" }] } },
        },
      ],
    },
    {
      type: "assistant",
      time: { completed: 2 },
      content: [
        {
          type: "tool",
          tool: "todowrite",
          state: {
            status: "completed",
            input: {
              todos: [{ content: "Fix ZTP-3", status: "pending" }, { content: "note NOPE-9" }],
            },
          },
        },
      ],
    },
    {
      type: "assistant",
      time: {},
      content: [
        { type: "text", text: "streaming ZTP-7" },
        {
          type: "tool",
          name: "todowrite",
          state: { status: "running", input: { todos: [{ content: "ZTP-8" }] } },
        },
      ],
    },
  ];
  const ctx = { data: { session: { message: { list: () => messages } } } } as any;
  const scan = scanSession(ctx, "ses_check", map as any);
  const known = scan.known.map((m) => m.key);
  const unknown = scan.unknown.map((m) => m.key);
  const all = [...known, ...unknown];
  function check(label: string, ok: boolean, detail = "") {
    expect(ok, `${label} ${detail}`).toBe(true);
  }
  check("a key only in the latest plan is a mention", all.includes("ZTP-3"), all.join(","));
  check(
    "the plan outranks older prose (recency)",
    known[0] === "ZTP-3",
    `known=${known.join(",")}`,
  );
  check("text mentions still work", all.includes("ZTP-1") && all.includes("ZTP-2"), all.join(","));
  check("a superseded plan is history, not current", !all.includes("ZTP-4"), all.join(","));
  check("another tool's input is never scanned", !all.includes("ZTP-9"), all.join(","));
  check("streaming text stays out (unchanged behaviour)", !all.includes("ZTP-7"), all.join(","));
  check("a still-running plan is not the checklist yet", !all.includes("ZTP-8"), all.join(","));
  check(
    "a key with an unknown project prefix is not surfaced",
    !all.includes("NOPE-9"),
    all.join(","),
  );
  check(
    "one key is counted once per occurrence",
    scan.known.find((m) => m.key === "ZTP-1")?.count === 1,
    "",
  );
  check(
    "an unloadable map yields an empty scan shape",
    (() => {
      const empty = scanSession(ctx, "ses_check", new Map() as any);
      return empty.known.length === 0 && empty.unknown.length === 0;
    })(),
    "",
  );
});

test("a key in a project with no tasks is classified once the project list names the project", () => {
  const summary = (key: string) => ({
    key,
    title: key,
    status: "Active",
    column: "TODO",
    priority: null,
    labels: [],
  });
  const map = new Map([["ZTP-1", summary("ZTP-1")]]);
  const messages = [{ type: "user", text: "check DEMO-1, DEMO-9 and NOPE-1" }];
  const ctx = { data: { session: { message: { list: () => messages } } } } as any;
  const deleted = new Set(["DEMO-1"]);
  const scan = scanSession(ctx, "ses_project", map as any, undefined, deleted, new Set(["DEMO"]));
  expect(scan.deleted.map((m) => m.key)).toEqual(["DEMO-1"]);
  expect(scan.unknown.map((m) => m.key)).toEqual(["DEMO-9"]);
  expect(
    scanSession(ctx, "ses_no_projects", map as any, undefined, deleted).deleted.map((m) => m.key),
  ).toEqual([]);
  expect(
    scanSession(ctx, "ses_no_projects", new Map() as any, undefined, deleted).unknown.map(
      (m) => m.key,
    ),
  ).toEqual([]);
  const empty = scanSession(
    ctx,
    "ses_empty",
    new Map() as any,
    undefined,
    deleted,
    new Set(["DEMO"]),
  );
  expect(empty.deleted.map((m) => m.key)).toEqual(["DEMO-1"]);
  expect(empty.unknown.map((m) => m.key)).toEqual(["DEMO-9"]);
});

test("separates a confirmed deleted key from an unknown key with the same prefix", () => {
  const summary = (key: string) => ({
    key,
    title: key,
    status: "Active",
    column: "TODO",
    priority: null,
    labels: [],
  });
  const map = new Map([["ZTP-1", summary("ZTP-1")]]);
  const messages = [{ type: "user", text: "compare ZTP-2 and ZTP-3, also NOPE-4" }];
  const ctx = { data: { session: { message: { list: () => messages } } } } as any;
  const scan = scanSession(ctx, "ses_deleted", map as any, undefined, new Set(["ZTP-3"]));
  expect(scan.known).toEqual([]);
  expect(scan.unknown.map((m) => m.key)).toEqual(["ZTP-2"]);
  expect(scan.deleted.map((m) => m.key)).toEqual(["ZTP-3"]);
  expect(scan.deleted[0]?.count).toBe(1);
});
