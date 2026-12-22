import type { InspectorCapabilities } from "../src/inspector/capabilities";
import type { Settings } from "../src/settings";
import type { CliReader, CliResult } from "../src/shared/cli";

import { expect, test } from "bun:test";

import { editTask, readTaskEditOptions } from "../src/inspector/task-actions";

const settings: Settings = {
  store: "/synthetic/selected-store",
  dataDirectory: "/synthetic/state",
  cli: ["zinn"],
  observe: false,
  identity: false,
  captureEffort: false,
  renewClaims: true,
};

test("field saves do not preflight or replay a write when completion is uncertain", async () => {
  const calls: Array<Array<string>> = [];
  let failure: CliResult = { ok: false, error: "Unreadable result" };
  const reader: CliReader = {
    async run<Value>(args: Array<string>) {
      calls.push(args);
      return failure as CliResult<Value>;
    },
    async close() {},
  };
  const result = await editTask(
    settings,
    " app-1 ",
    {
      title: "- literal title",
      description: "",
      priority: null,
    },
    reader,
  );
  expect(result).toMatchObject({ kind: "error", key: "APP-1", uncertain: true });
  expect(calls).toEqual([
    ["task", "edit", "APP-1", "--title=- literal title", "--description=", "--priority=none"],
  ]);
  failure = { ok: false, code: "validation", error: "Invalid field" };
  expect(await editTask(settings, "APP-1", { title: "" }, reader)).toMatchObject({
    kind: "error",
    uncertain: false,
  });
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(["task", "edit", "APP-1", "--title="]);
  expect(await editTask(settings, "invalid", { title: "Ignored" }, reader)).toMatchObject({
    kind: "error",
  });
  expect(calls).toHaveLength(2);
});

test("edit options follow configured CLI capabilities and report unavailable metadata without guessing priorities", async () => {
  const manifest = (value: unknown) => ({
    manifestVersion: 1,
    commands: [{ path: ["task", "edit"], input: { options: { priority: { value } } } }],
  });
  const options = (value: unknown) =>
    readTaskEditOptions({
      ok: true,
      value: value as InspectorCapabilities,
    });
  expect(options(manifest({ kind: "enum", choices: ["deferred", "critical", "none"] }))).toEqual({
    kind: "ready",
    priorities: ["deferred", "critical"],
  });
  for (const value of [
    null,
    { manifestVersion: 2, commands: [] },
    { manifestVersion: 1, commands: [] },
    manifest({ kind: "text" }),
    manifest({ kind: "enum", choices: ["critical"] }),
    manifest({ kind: "enum", choices: ["", "none"] }),
  ]) {
    expect(options(value)).toMatchObject({ kind: "error", error: expect.any(String) });
  }
  expect(readTaskEditOptions({ ok: false, error: "Configured CLI unavailable" })).toEqual({
    kind: "error",
    error: "Configured CLI unavailable",
  });
});

test("guarded field saves send literal bases once and preserve conflict fields", async () => {
  const calls: Array<Array<string>> = [];
  const reader: CliReader = {
    async run<Value>(args: Array<string>) {
      calls.push(args);
      return {
        ok: false,
        code: "conflict",
        error: "Stale draft",
        changedFields: ["title", "description"],
      } as CliResult<Value>;
    },
    async close() {},
  };
  const result = await editTask(
    settings,
    "APP-1",
    {
      title: "B",
      description: "New text",
      priority: "high",
      expected: { title: "-A", description: "", priority: null },
    },
    reader,
  );
  expect(result).toMatchObject({
    kind: "error",
    uncertain: false,
    changedFields: ["title", "description"],
  });
  expect(calls).toEqual([
    [
      "task",
      "edit",
      "APP-1",
      "--title=B",
      "--expect-title=-A",
      "--description=New text",
      "--expect-description=",
      "--priority=high",
      "--expect-priority=none",
    ],
  ]);
});
