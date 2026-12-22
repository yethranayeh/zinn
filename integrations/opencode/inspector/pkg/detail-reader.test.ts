import type { DetailRunner } from "./detail-reader.ts";

import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { views as cliViews } from "../../../../packages/cli/src/views.ts";
import { createDetailReader, runWithCli } from "./detail-reader.ts";
import { FIRST_VIEWS_CLI_VERSION } from "./views-parse.ts";

const capabilities = (views: unknown = cliViews, version = "0.47.0") =>
  JSON.stringify({ manifestVersion: 1, cli: { version }, views });
const olderCapabilities = () => JSON.stringify({ manifestVersion: 1, cli: { version: "0.46.0" } });

const taskJson = JSON.stringify({
  key: "APP-1",
  title: "Detail",
  status: "Active",
  column: "Doing",
  priority: "high",
  due_at: 1_795_296_216_313,
  labels: ["backend"],
  claim: {
    state: "live",
    actor_session_id: "ses_a",
    actor_thread_id: null,
    actor_name: "Ada",
    actor_kind: "person",
    renewed_at: 1,
    lease_ms: 60_000,
    expires_at: 2,
  },
  description: "Body",
  relations: [],
  comments: [{ key: "APP-1#1", text: "Hello", created_at: 3 }],
  created_at: 4,
  updated_at: 5,
});

function recordingRunner(record: Array<Array<string>>): DetailRunner {
  return (_directory, argv) => {
    record.push(argv);
    return Promise.resolve({
      ok: true,
      value: argv[0] === "capabilities" ? capabilities() : taskJson,
    });
  };
}

test("returns the CLI's description and the task detail", async () => {
  const reader = createDetailReader({ run: recordingRunner([]) });
  const read = await reader.detail("/store", "APP-1");
  expect(read.kind).toBe("ready");
  if (read.kind !== "ready") {
    return;
  }
  expect(read.task.key).toBe("APP-1");
  expect(read.views.sections.length).toBeGreaterThan(0);
});

test("an older CLI is incompatible and the task is never read", async () => {
  const calls: Array<Array<string>> = [];
  const run: DetailRunner = (_directory, argv) => {
    calls.push(argv);
    return Promise.resolve({
      ok: true,
      value: argv[0] === "capabilities" ? olderCapabilities() : taskJson,
    });
  };
  const read = await createDetailReader({ run }).detail("/store", "APP-1");
  expect(read.kind).toBe("incompatible");
  expect(read.error).toContain(FIRST_VIEWS_CLI_VERSION);
  expect(calls.map((argv) => argv[0])).toEqual(["capabilities"]);
});

test("a missing key is missing, not an error", async () => {
  const run: DetailRunner = (_directory, argv) =>
    Promise.resolve(
      argv[0] === "capabilities"
        ? { ok: true, value: capabilities() }
        : { ok: false, code: "not_found", error: 'Task "NOPE-1" does not exist' },
    );
  const read = await createDetailReader({ run }).detail("/store", "NOPE-1");
  expect(read.kind).toBe("missing");
  expect(read.task).toBeNull();
  expect(read.views).not.toBeNull();
});

test("reads the description once and the task on every open", async () => {
  const calls: Array<Array<string>> = [];
  const reader = createDetailReader({ run: recordingRunner(calls) });
  await reader.detail("/store", "APP-1");
  await reader.detail("/store", "APP-1");
  expect(calls.filter((argv) => argv[0] === "capabilities")).toHaveLength(1);
  expect(calls.filter((argv) => argv[0] === "task")).toHaveLength(2);
});

test("a views read is kept for a later views read and detail open", async () => {
  const calls: Array<Array<string>> = [];
  const reader = createDetailReader({ run: recordingRunner(calls) });
  const first = await reader.views("/store");
  expect(first.kind).toBe("ready");
  if (first.kind === "ready") {
    expect(first.views.sections.length).toBeGreaterThan(0);
  }
  await reader.views("/store");
  await reader.detail("/store", "APP-1");
  expect(calls.filter((argv) => argv[0] === "capabilities")).toHaveLength(1);
});

test("an older CLI's views read is incompatible", async () => {
  const run: DetailRunner = (_directory, argv) =>
    Promise.resolve({
      ok: true,
      value: argv[0] === "capabilities" ? olderCapabilities() : taskJson,
    });
  const read = await createDetailReader({ run }).views("/store");
  expect(read.kind).toBe("incompatible");
  expect(read.error).toContain(FIRST_VIEWS_CLI_VERSION);
  expect(read.views).toBeNull();
});

test("a task read that fails for another reason is an error", async () => {
  const run: DetailRunner = (_directory, argv) =>
    Promise.resolve(
      argv[0] === "capabilities"
        ? { ok: true, value: capabilities() }
        : { ok: false, code: "conflict", error: "APP-1 is claimed" },
    );
  const read = await createDetailReader({ run }).detail("/store", "APP-1");
  expect(read.kind).toBe("error");
  expect(read.error).toContain("claimed");
});

describe("runWithCli", () => {
  test("a failed edit keeps the CLI's changed fields and reason", async () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-detail-reader-"));
    const script = join(directory, "zinn");
    const envelope = JSON.stringify({
      error: {
        code: "conflict",
        details: { reason: "value_changed", changedFields: ["title"] },
        message: "Expected values no longer match APP-1: title",
      },
    });
    writeFileSync(
      script,
      "#!/bin/sh\nprintf '%s' " + `'${envelope.replaceAll("'", "'\\''")}' >&2\nexit 1\n`,
    );
    chmodSync(script, 0o755);
    const saved = process.env.ZINN_BIN;
    try {
      process.env.ZINN_BIN = script;
      const result = await runWithCli(directory, ["task", "edit", "APP-1", "--json"]);
      expect(result).toEqual({
        ok: false,
        error: "Expected values no longer match APP-1: title",
        code: "conflict",
        reason: "value_changed",
        changedFields: ["title"],
      });
    } finally {
      if (saved === undefined) {
        delete process.env.ZINN_BIN;
      } else {
        process.env.ZINN_BIN = saved;
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
