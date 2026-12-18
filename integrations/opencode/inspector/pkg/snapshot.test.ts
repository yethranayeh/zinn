import type { TaskEntry } from "./rpc.ts";

import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import packageJson from "../package.json" with { type: "json" };
import { SnapshotSchema, SessionKeysSchema, activeTaskMap, taskMap, taskMapById } from "./rpc.ts";
import { createSnapshotReader, parseBoard, parseTasks, runZinn, summarize } from "./snapshot.ts";

const BOARD_JSON = JSON.stringify([
  { key: "P-1", title: "One", status: "Active", column: "TODO", column_category: "todo" },
  { key: "P-2", title: "Two", status: "Archived", column: "Done", column_category: "done" },
  { key: "P-3", title: "Three", status: "Active", column: "Done", column_category: "done" },
]);

function entry(key: string, patch: Partial<TaskEntry> = {}): TaskEntry {
  return {
    id: key,
    key,
    title: key,
    status: "Active",
    column: "TODO",
    columnCategory: "todo",
    priority: null,
    labels: [],
    claim: null,
    ...patch,
  };
}

function deferred() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
}

describe("parseBoard", () => {
  test("reads the JSON after a warning line", () => {
    expect(parseBoard('warning: ignored\n[{"column":"Backlog"}]')).toEqual([{ column: "Backlog" }]);
  });

  test("throws when the output has no JSON", () => {
    expect(() => parseBoard("no tasks")).toThrow("no JSON");
  });
});

describe("summarize", () => {
  test("counts by column in the board's order", () => {
    const tasks = [
      entry("A", { column: "Backlog", columnCategory: "backlog" }),
      entry("B", { column: "Doing", columnCategory: "in_progress" }),
      entry("C", { column: "Backlog", columnCategory: "backlog" }),
    ];

    expect(summarize(tasks, 123)).toEqual({
      total: 3,
      columns: [
        { name: "Backlog", count: 2, category: "backlog" },
        { name: "Doing", count: 1, category: "in_progress" },
      ],
      readAt: 123,
    });
  });

  test("leaves archived tasks out of the total and columns", () => {
    const tasks = [
      entry("A", { column: "TODO" }),
      entry("B", { status: "Archived", column: "Done", columnCategory: "done" }),
      entry("C", { column: "Done", columnCategory: "done" }),
    ];

    expect(summarize(tasks, 7)).toEqual({
      total: 2,
      columns: [
        { name: "TODO", count: 1, category: "todo" },
        { name: "Done", count: 1, category: "done" },
      ],
      readAt: 7,
    });
  });

  test("counts a task with no column in the total", () => {
    expect(
      summarize(
        [
          entry("A", { column: "" }),
          entry("B", { column: "Done", columnCategory: "done" }),
          entry("C", { column: "Done" }),
        ],
        7,
      ),
    ).toEqual({
      total: 3,
      columns: [{ name: "Done", count: 2, category: "done" }],
      readAt: 7,
    });
  });
});

describe("parseTasks", () => {
  test("throws on bad JSON", () => {
    expect(() => parseTasks("no tasks")).toThrow("no JSON");
  });

  test("keeps each task's stored id", () => {
    const map = parseTasks(
      JSON.stringify([{ id: "01a2b3c4", key: "APP-1", title: "One", column: "Todo" }]),
    );
    expect(map.get("APP-1")?.id).toBe("01a2b3c4");
  });

  test("keeps each task's column category", () => {
    const map = parseTasks(
      JSON.stringify([{ key: "APP-1", title: "One", column: "Shipped", column_category: "done" }]),
    );
    expect(map.get("APP-1")?.columnCategory).toBe("done");
  });

  test("a task list without a column category leaves it unset", () => {
    const map = parseTasks(
      JSON.stringify([
        { key: "APP-1", title: "One", column: "Done" },
        { key: "APP-2", title: "Two", column: "Done", column_category: null },
      ]),
    );
    expect(map.get("APP-1")?.columnCategory).toBeNull();
    expect(map.get("APP-2")?.columnCategory).toBeNull();
  });

  test("keeps a live claim's holder identity and expiry", () => {
    const map = parseTasks(
      JSON.stringify([
        {
          key: "APP-1",
          title: "One",
          claim: {
            state: "live",
            actor_session_id: "ses_root",
            actor_thread_id: "ses_child",
            renewed_at: 1_795_296_216_000,
            lease_ms: 1_800_000,
            expires_at: 1_795_296_216_313,
          },
        },
      ]),
    );
    expect(map.get("APP-1")?.claim).toEqual({
      state: "live",
      sessionId: "ses_root",
      threadId: "ses_child",
      renewedAt: 1_795_296_216_000,
      leaseMs: 1_800_000,
      expiresAt: 1_795_296_216_313,
    });
  });

  test("a missing claim is null", () => {
    const map = parseTasks(JSON.stringify([{ key: "APP-1", title: "One", claim: null }]));
    expect(map.get("APP-1")?.claim).toBeNull();
  });

  test("a malformed claim is dropped", () => {
    const map = parseTasks(
      JSON.stringify([
        { key: "APP-1", title: "One", claim: { state: "pending" } },
        { key: "APP-2", title: "Two", claim: "live" },
        { key: "APP-3", title: "Three", claim: { state: 1 } },
        { key: "APP-4", title: "Four", claim: [] },
      ]),
    );
    for (const key of ["APP-1", "APP-2", "APP-3", "APP-4"]) {
      expect(map.get(key)?.claim).toBeNull();
    }
  });

  test("an expired claim keeps its state", () => {
    const map = parseTasks(
      JSON.stringify([
        {
          key: "APP-1",
          title: "One",
          claim: { state: "expired", actor_session_id: "ses_root", expires_at: 1_795_296_216_313 },
        },
      ]),
    );
    expect(map.get("APP-1")?.claim).toEqual({
      state: "expired",
      sessionId: "ses_root",
      threadId: null,
      renewedAt: null,
      leaseMs: null,
      expiresAt: 1_795_296_216_313,
    });
  });

  test("a task list without a claim field still parses", () => {
    const map = parseTasks(JSON.stringify([{ key: "APP-1", title: "One" }]));
    expect(map.get("APP-1")?.claim).toBeNull();
  });

  test("a non-numeric claim expiry leaves the expiry unset", () => {
    const map = parseTasks(
      JSON.stringify([
        {
          key: "APP-1",
          title: "One",
          claim: { state: "live", actor_session_id: "ses_root", expires_at: "soon" },
        },
      ]),
    );
    expect(map.get("APP-1")?.claim).toEqual({
      state: "live",
      sessionId: "ses_root",
      threadId: null,
      renewedAt: null,
      leaseMs: null,
      expiresAt: null,
    });
  });

  test("a malformed claim renewal time or lease leaves both unset", () => {
    const map = parseTasks(
      JSON.stringify([
        {
          key: "APP-1",
          title: "One",
          claim: {
            state: "live",
            actor_session_id: "ses_root",
            renewed_at: "yesterday",
            lease_ms: true,
          },
        },
      ]),
    );
    expect(map.get("APP-1")?.claim).toEqual({
      state: "live",
      sessionId: "ses_root",
      threadId: null,
      renewedAt: null,
      leaseMs: null,
      expiresAt: null,
    });
  });
});

describe("activeTaskMap", () => {
  test("keeps active tasks and drops archived ones", () => {
    const map = taskMap([
      entry("APP-1", { status: "Active" }),
      entry("APP-2", { status: "Archived" }),
    ]);
    expect([...activeTaskMap(map).keys()]).toEqual(["APP-1"]);
  });
});

describe("taskMapById", () => {
  test("keys by stored id and skips an entry with no id", () => {
    const map = taskMapById([entry("APP-1"), entry("APP-2", { id: "" })]);
    expect([...map.keys()]).toEqual(["APP-1"]);
    expect(map.get("APP-1")?.key).toBe("APP-1");
  });
});

describe("SessionKeysSchema", () => {
  test("decodes a sample with a current key", () => {
    const sample = {
      touched: [
        {
          key: "APP-1",
          source: "tool",
          pinned: false,
          at: "2026-10-28T08:00:00.000Z",
        },
      ],
      current: {
        key: "APP-1",
        source: "tool",
        pinned: false,
        at: "2026-10-28T08:00:00.000Z",
      },
    };

    expect(Schema.decodeUnknownSync(SessionKeysSchema)(sample)).toEqual(sample);
  });

  test("decodes a sample without a current key", () => {
    const sample = {
      touched: [
        {
          key: "APP-1",
          source: "tool",
          pinned: false,
          at: "2026-10-28T08:00:00.000Z",
        },
      ],
    };

    const decoded = Schema.decodeUnknownSync(SessionKeysSchema)(sample);
    expect(decoded.touched).toEqual(sample.touched);
    expect(decoded.current).toBeUndefined();
  });

  test("rejects a malformed entry", () => {
    const sample = {
      touched: [
        {
          key: "APP-1",
          source: "tool",
          pinned: "yes",
          at: "2026-10-28T08:00:00.000Z",
        },
      ],
    };

    expect(() => Schema.decodeUnknownSync(SessionKeysSchema)(sample)).toThrow();
  });

  test("rejects a malformed current key", () => {
    const sample = {
      touched: [],
      current: { key: "APP-1", source: "tool", at: "2026-10-28T08:00:00.000Z" },
    };

    expect(() => Schema.decodeUnknownSync(SessionKeysSchema)(sample)).toThrow();
  });
});

describe("createSnapshotReader", () => {
  test("builds a decodable snapshot and reads nothing before the first call", async () => {
    let reads = 0;
    const reader = createSnapshotReader({
      readTasks: async () => {
        reads += 1;
        return BOARD_JSON;
      },
      now: () => 1_000,
    });

    expect(reads).toBe(0);
    const snapshot = await reader.snapshot("/app");

    expect(reads).toBe(1);
    expect(snapshot.readAt).toBe(1_000);
    expect(snapshot.error).toBe("");
    expect(snapshot.tasks.map((task) => task.key)).toEqual(["P-1", "P-2", "P-3"]);
    expect(snapshot.total).toBe(2);
    expect(snapshot.columns).toEqual([
      { name: "TODO", count: 1, category: "todo" },
      { name: "Done", count: 1, category: "done" },
    ]);
    expect(snapshot.active.map((task) => task.key)).toEqual(["P-1", "P-3"]);
    expect(() => Schema.decodeUnknownSync(SnapshotSchema)(snapshot)).not.toThrow();
  });

  test("a fresh cached snapshot is returned with one read", async () => {
    let reads = 0;
    let now = 1_000;
    const reader = createSnapshotReader({
      readTasks: async () => {
        reads += 1;
        return BOARD_JSON;
      },
      now: () => now,
    });

    const first = await reader.snapshot("/app");
    now = 1_000 + 59_000;
    const second = await reader.snapshot("/app");

    expect(second).toBe(first);
    expect(reads).toBe(1);
  });

  test("the cache expires after the board TTL", async () => {
    let reads = 0;
    let now = 1_000;
    const reader = createSnapshotReader({
      readTasks: async () => {
        reads += 1;
        return BOARD_JSON;
      },
      now: () => now,
    });

    const first = await reader.snapshot("/app");
    now = 1_000 + 60_001;
    const second = await reader.snapshot("/app");

    expect(second).not.toBe(first);
    expect(reads).toBe(2);
  });

  test("concurrent reads join one call", async () => {
    let reads = 0;
    const gate = deferred();
    const reader = createSnapshotReader({
      readTasks: async () => {
        reads += 1;
        await gate.promise;
        return BOARD_JSON;
      },
      now: () => 1_000,
    });

    const first = reader.snapshot("/app");
    const second = reader.snapshot("/app");
    expect(reads).toBe(1);

    gate.release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(reads).toBe(1);
  });

  test("a forced read waits for the current read and starts a new one", async () => {
    let reads = 0;
    const gate = deferred();
    const reader = createSnapshotReader({
      readTasks: async () => {
        reads += 1;
        if (reads === 1) {
          await gate.promise;
        }
        return BOARD_JSON;
      },
      now: () => 1_000,
    });

    const first = reader.snapshot("/app");
    const forced = reader.snapshot("/app", true);
    expect(reads).toBe(1);

    gate.release();
    await Promise.all([first, forced]);
    expect(reads).toBe(2);
  });

  test("two forced reads run in order and the last one is cached", async () => {
    let reads = 0;
    const reader = createSnapshotReader({
      readTasks: async () => {
        reads += 1;
        return BOARD_JSON;
      },
      now: () => reads,
    });

    const [first, second] = await Promise.all([
      reader.snapshot("/app", true),
      reader.snapshot("/app", true),
    ]);
    expect(reads).toBe(2);
    expect(first.readAt).toBe(1);
    expect(second.readAt).toBe(2);

    const cached = await reader.snapshot("/app");
    expect(cached).toBe(second);
  });

  test("a failed read keeps the last good counts and readAt, then caches the failure", async () => {
    let reads = 0;
    let failing = false;
    let now = 1_000;
    const reader = createSnapshotReader({
      readTasks: async () => {
        reads += 1;
        if (failing) {
          throw new Error("boom");
        }
        return BOARD_JSON;
      },
      now: () => now,
    });

    const good = await reader.snapshot("/app");
    now = 1_000 + 60_001;
    failing = true;
    const failed = await reader.snapshot("/app");

    expect(failed.total).toBe(good.total);
    expect(failed.columns).toEqual(good.columns);
    expect(failed.readAt).toBe(good.readAt);
    expect(failed.error).toContain("boom");

    const cachedFailure = await reader.snapshot("/app");
    expect(cachedFailure).toBe(failed);
    expect(reads).toBe(2);
  });

  test("a first failed read has no counts and no readAt", async () => {
    const reader = createSnapshotReader({
      readTasks: async () => {
        throw new Error("offline");
      },
      now: () => 1_000,
    });

    const snapshot = await reader.snapshot("/app");
    expect(snapshot).toMatchObject({
      tasks: [],
      active: [],
      total: 0,
      columns: [],
      readAt: 0,
    });
    expect(snapshot.error).toContain("offline");
  });
});

describe("runZinn", () => {
  test("sets the server client token on every call", async () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-server-client-"));
    const script = join(directory, "zinn");
    writeFileSync(script, "#!/bin/sh\nprintf '%s' \"$ZINN_CLIENT\"\n");
    chmodSync(script, 0o755);
    const original = process.env.ZINN_CLIENT;

    try {
      process.env.ZINN_CLIENT = "rex/0.9";
      const chained = await runZinn({ file: script, prefix: [] }, [], directory);
      expect(chained).toBe(`rex/0.9 zinn-opencode:inspector-server/${packageJson.version}`);

      delete process.env.ZINN_CLIENT;
      const own = await runZinn({ file: script, prefix: [] }, [], directory);
      expect(own).toBe(`zinn-opencode:inspector-server/${packageJson.version}`);
    } finally {
      if (original === undefined) {
        delete process.env.ZINN_CLIENT;
      } else {
        process.env.ZINN_CLIENT = original;
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
