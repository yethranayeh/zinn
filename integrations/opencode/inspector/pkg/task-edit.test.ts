import type { BoardWrite } from "./board-write.ts";
import type { Ctx } from "./types.ts";

import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { TEST_ENVIRONMENT } from "../../../../scripts/test-isolation.ts";
import packageJson from "../package.json" with { type: "json" };
import { createBoardWriter } from "./board-write.ts";
import { writeTask } from "./data.ts";
import { BoardEditInputSchema, BoardWriteResultSchema, ZinnSnapshot } from "./rpc.ts";
import { taskEditArgv, taskEditChanges } from "./task-edit.ts";
import { CLEAR_PRIORITY_LABEL, parseEditPriorities } from "./views-parse.ts";

const CLI_ENTRY = resolve(import.meta.dir, "../../../../packages/cli/index.ts");
const INSPECTOR_SERVER_CLIENT = `zinn-opencode:inspector-server/${packageJson.version}`;
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const BASE = {
  title: "Original title",
  description: "Original description",
  priority: "low",
};

describe("taskEditChanges", () => {
  test("a draft equal to the base has no changes", () => {
    expect(taskEditChanges(BASE, { ...BASE })).toBeUndefined();
  });

  test("only fields that differ carry the base value as expected", () => {
    expect(
      taskEditChanges(BASE, {
        title: "New title",
        description: "New\nmultiline\ndescription",
        priority: null,
      }),
    ).toEqual({
      title: { value: "New title", expected: "Original title" },
      description: {
        value: "New\nmultiline\ndescription",
        expected: "Original description",
      },
      priority: { value: null, expected: "low" },
    });
  });

  test("compares exact strings without trimming or truncating", () => {
    expect(taskEditChanges(BASE, { ...BASE, title: " Original title " })).toEqual({
      title: { value: " Original title ", expected: "Original title" },
    });
    expect(taskEditChanges(BASE, { ...BASE, description: "" })).toEqual({
      description: { value: "", expected: "Original description" },
    });
    const long = "long description ".repeat(500);
    expect(taskEditChanges(BASE, { ...BASE, description: long })).toEqual({
      description: { value: long, expected: "Original description" },
    });
  });

  test("a priority assignment from no priority keeps the null base as expected", () => {
    expect(taskEditChanges({ ...BASE, priority: null }, { ...BASE, priority: "urgent" })).toEqual({
      priority: { value: "urgent", expected: null },
    });
  });
});

describe("taskEditArgv", () => {
  test("orders title, description and priority with each expect flag after its value", () => {
    expect(
      taskEditArgv("APP-1", {
        title: { value: "New title", expected: "Old title" },
        description: { value: "", expected: "Old body" },
        priority: { value: null, expected: "high" },
      }),
    ).toEqual([
      "task",
      "edit",
      "APP-1",
      "--title=New title",
      "--expect-title=Old title",
      "--description=",
      "--expect-description=Old body",
      "--priority=none",
      "--expect-priority=high",
      "--json",
    ]);
  });

  test("assigning priority to an unassigned task expects none", () => {
    expect(
      taskEditArgv("APP-1", {
        priority: { value: "high", expected: null },
      }),
    ).toEqual(["task", "edit", "APP-1", "--priority=high", "--expect-priority=none", "--json"]);
  });

  test("keeps a multiline leading-dash long description exact in one argument", () => {
    const description = `--first line\n${"long line ".repeat(2000)}\nlast line`;
    const argv = taskEditArgv("APP-1", {
      title: { value: "--leading-dash title", expected: "Old title" },
      description: { value: description, expected: "Old body" },
    });
    expect(argv).toEqual([
      "task",
      "edit",
      "APP-1",
      "--title=--leading-dash title",
      "--expect-title=Old title",
      `--description=${description}`,
      "--expect-description=Old body",
      "--json",
    ]);
    expect(argv[5]).toBe(`--description=${description}`);
  });
});

describe("parseEditPriorities", () => {
  const capabilities = (choices: Array<string>, priorities: unknown = {}) => ({
    manifestVersion: 1,
    cli: { version: "0.47.0" },
    commands: [
      {
        path: ["task", "edit"],
        input: {
          options: {
            priority: {
              type: "string",
              value: { kind: "enum", name: "priority", choices },
            },
          },
        },
      },
    ],
    views: { words: { priorities } },
  });

  const priorityWords = {
    urgent: { word: "Urgent", initial: "U" },
    high: { word: "High", initial: "H" },
    medium: { word: "Medium", initial: "M" },
    low: { word: "Low", initial: "L" },
  };

  test("keeps the CLI order, words the choices and marks the clearing choice", () => {
    expect(
      parseEditPriorities(capabilities(["low", "medium", "high", "urgent", "none"], priorityWords)),
    ).toEqual([
      { value: "low", label: "Low", clears: false },
      { value: "medium", label: "Medium", clears: false },
      { value: "high", label: "High", clears: false },
      { value: "urgent", label: "Urgent", clears: false },
      { value: "none", label: CLEAR_PRIORITY_LABEL, clears: true },
    ]);
  });

  test("uses no hard-coded priority names when the CLI view has no word", () => {
    expect(parseEditPriorities(capabilities(["someday", "NONE"]))).toEqual([
      { value: "someday", label: "someday", clears: false },
      { value: "NONE", label: CLEAR_PRIORITY_LABEL, clears: true },
    ]);
  });

  test("missing commands, missing choices or an empty list have no options", () => {
    expect(parseEditPriorities({})).toEqual([]);
    expect(parseEditPriorities(capabilities([]))).toEqual([]);
    expect(
      parseEditPriorities({
        commands: [
          {
            path: ["task", "create"],
            input: { options: { priority: { value: { choices: ["high", "none"] } } } },
          },
        ],
      }),
    ).toEqual([]);
  });
});

describe("RPC edit contract", () => {
  test("exposes an edit method and accepts its input and refusal fields", () => {
    expect(Object.keys(ZinnSnapshot.methods)).toContain("edit");
    expect(
      Schema.decodeUnknownSync(BoardEditInputSchema)({
        directory: "/store",
        key: "APP-1",
        title: { value: "New", expected: "Old" },
        priority: { value: null, expected: "high" },
      }),
    ).toEqual({
      directory: "/store",
      key: "APP-1",
      title: { value: "New", expected: "Old" },
      priority: { value: null, expected: "high" },
    });
    expect(
      Schema.decodeUnknownSync(BoardWriteResultSchema)({
        kind: "failed",
        error: "Expected values no longer match APP-1: title",
        changedFields: ["title"],
        reason: "value_changed",
      }),
    ).toEqual({
      kind: "failed",
      error: "Expected values no longer match APP-1: title",
      changedFields: ["title"],
      reason: "value_changed",
    });
  });

  test("writeTask passes the edit through the plugin server with its session directory", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const ctx = {
      location: { directory: "/plugin" },
      data: {
        session: {
          get: (id: string) =>
            id === "ses_a" ? { location: { directory: "/located" } } : undefined,
        },
        location: { default: () => ({ directory: "/default" }) },
      },
      client: {
        rpc: () => ({
          edit: async (input: Record<string, unknown>) => {
            calls.push(input);
            return {
              kind: "failed",
              error: "Expected values no longer match APP-1: title",
              changedFields: ["title"],
              reason: "value_changed",
            };
          },
        }),
      },
    } as unknown as Ctx;

    const result = await writeTask(ctx, "ses_a", {
      kind: "edit",
      key: "APP-1",
      title: { value: "New", expected: "Old" },
      priority: { value: null, expected: "high" },
    });

    expect(calls).toEqual([
      {
        directory: "/located",
        key: "APP-1",
        title: { value: "New", expected: "Old" },
        priority: { value: null, expected: "high" },
      },
    ]);
    expect(result).toEqual({
      kind: "failed",
      error: "Expected values no longer match APP-1: title",
      changedFields: ["title"],
      reason: "value_changed",
    });
  });
});

function saveEnvironment(names: Array<string>): Record<string, string | undefined> {
  return Object.fromEntries(names.map((name) => [name, process.env[name]]));
}
function restoreEnvironment(saved: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
}
function runCli(args: Array<string>, cwd: string, env: Record<string, string | undefined>): string {
  const result = Bun.spawnSync([process.execPath, CLI_ENTRY, ...args], { cwd, env });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return result.stdout.toString();
}
function executableZinn(directory: string): string {
  const bin = join(directory, "bin");
  mkdirSync(bin);
  const executable = join(bin, "zinn");
  writeFileSync(
    executable,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(CLI_ENTRY)} "$@"\n`,
  );
  chmodSync(executable, 0o755);
  return executable;
}

describe("edits through the real CLI", () => {
  test("apply guarded title, multiline description and priority edits and refuse stale ones", async () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-task-edit-cli-"));
    const store = join(directory, "store");
    const app = join(directory, "app");
    mkdirSync(store);
    mkdirSync(app);
    const executable = executableZinn(directory);
    const cliEnv = { ...TEST_ENVIRONMENT, ZINN_DIR: store };
    const saved = saveEnvironment(["ZINN_DIR", "ZINN_BIN", "ZINN_CLIENT"]);
    try {
      runCli(["project", "create", "APP", "--json"], app, cliEnv);
      runCli(
        [
          "task",
          "create",
          "APP",
          "--title",
          BASE.title,
          "--description",
          BASE.description,
          "--priority",
          BASE.priority,
          "--json",
        ],
        app,
        cliEnv,
      );
      const read = () => {
        const json = runCli(["task", "view", "APP-1", "--json"], app, cliEnv);
        return JSON.parse(json) as {
          title: string;
          description: string | null;
          priority: string | null;
        };
      };

      process.env.ZINN_DIR = store;
      process.env.ZINN_BIN = executable;
      delete process.env.ZINN_CLIENT;
      const writer = createBoardWriter();

      const draft = {
        title: "--new title",
        description: "line one\n--line two\n\nline four",
        priority: "high",
      };
      const changes = taskEditChanges(BASE, draft)!;
      expect(await writer.write(app, { kind: "edit", key: "APP-1", ...changes })).toEqual({
        kind: "done",
        error: "",
      });
      expect(read()).toMatchObject(draft);

      const clearing = taskEditChanges(draft, { ...draft, priority: null })!;
      expect(await writer.write(app, { kind: "edit", key: "APP-1", ...clearing })).toEqual({
        kind: "done",
        error: "",
      });
      expect(read()).toMatchObject({ ...draft, priority: null });

      const beforeTitleEdit = { ...draft, priority: null };
      const titleEdit = taskEditChanges(beforeTitleEdit, {
        ...beforeTitleEdit,
        title: "Second title",
      })!;
      expect(await writer.write(app, { kind: "edit", key: "APP-1", ...titleEdit })).toEqual({
        kind: "done",
        error: "",
      });
      const beforeStale = read();
      const stale = taskEditChanges(beforeTitleEdit, {
        ...beforeTitleEdit,
        title: "Third title",
      })!;
      const refused = await writer.write(app, { kind: "edit", key: "APP-1", ...stale });
      expect(refused.kind).toBe("failed");
      expect(refused.changedFields).toEqual(["title"]);
      expect(refused.reason).toBe("value_changed");
      expect(read()).toEqual(beforeStale);
    } finally {
      restoreEnvironment(saved);
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("default board writer environment", () => {
  test("runs edits as human with the inspector-server client token chain", async () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-task-edit-env-"));
    const script = join(directory, "zinn");
    const capture = join(directory, "env.txt");
    writeFileSync(
      script,
      [
        "#!/bin/sh",
        `printf '%s\\n' "$ZINN_CLIENT" > ${quote(capture)}`,
        `printf '%s\\n' "\${ZINN_SESSION_ID-__absent__}" >> ${quote(capture)}`,
        `printf '%s\\n' "\${ZINN_THREAD_ID-__absent__}" >> ${quote(capture)}`,
        "",
      ].join("\n"),
    );
    chmodSync(script, 0o755);
    const saved = saveEnvironment(["ZINN_BIN", "ZINN_CLIENT", "ZINN_SESSION_ID", "ZINN_THREAD_ID"]);
    try {
      process.env.ZINN_BIN = script;
      delete process.env.ZINN_CLIENT;
      delete process.env.ZINN_SESSION_ID;
      delete process.env.ZINN_THREAD_ID;
      const writer = createBoardWriter();
      const edit: BoardWrite = {
        kind: "edit",
        key: "APP-1",
        title: { value: "New", expected: "Old" },
      };

      expect(await writer.write(directory, edit)).toEqual({ kind: "done", error: "" });
      expect(readFileSync(capture, "utf8").split("\n")).toEqual([
        INSPECTOR_SERVER_CLIENT,
        "__absent__",
        "__absent__",
        "",
      ]);

      process.env.ZINN_CLIENT = "rex/0.9";
      expect(await writer.write(directory, edit)).toEqual({ kind: "done", error: "" });
      expect(readFileSync(capture, "utf8").split("\n")).toEqual([
        `rex/0.9 ${INSPECTOR_SERVER_CLIENT}`,
        "__absent__",
        "__absent__",
        "",
      ]);
    } finally {
      restoreEnvironment(saved);
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
