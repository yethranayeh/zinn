import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { TEST_ENVIRONMENT } from "../../../../scripts/test-isolation.ts";
import packageJson from "../package.json" with { type: "json" };
import {
  ACTIVITY_LIMIT,
  createActivityReader,
  mergeActivityEvents,
  parseActivity,
} from "./activity.ts";
import { SessionActivitySchema } from "./rpc.ts";

const CLI_ENTRY = resolve(import.meta.dir, "../../../../packages/cli/index.ts");
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const TASK_ROW = {
  id: "01a2b3c4",
  created_at: 1_700_000_000_000,
  entity_type: "task",
  entity_id: "01a2b3c4",
  action: "edit",
  changes: { status: { from: "Todo", to: "Doing" } },
  task_key: "APP-1",
};

const ACTIVITY_JSON = JSON.stringify([
  TASK_ROW,
  { ...TASK_ROW, id: "p1", entity_type: "project", task_key: null },
  { ...TASK_ROW, id: "l1", entity_type: "label", task_key: null },
]);

const EXPECTED_EVENT = {
  id: TASK_ROW.id,
  at: TASK_ROW.created_at,
  action: TASK_ROW.action,
  entityId: TASK_ROW.entity_id,
  taskKey: TASK_ROW.task_key,
  changes: TASK_ROW.changes,
};

function deferred() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
}

function runCli(args: Array<string>, cwd: string, env: Record<string, string | undefined>): string {
  const result = Bun.spawnSync([process.execPath, CLI_ENTRY, ...args], { cwd, env });
  expect(result.exitCode).toBe(0);
  return result.stdout.toString();
}

describe("parseActivity", () => {
  test("reads the JSON after a warning line", () => {
    expect(parseActivity(`warning: ignored\n${ACTIVITY_JSON}`)).toEqual([EXPECTED_EVENT]);
  });

  test("throws when the output has no JSON", () => {
    expect(() => parseActivity("no activity")).toThrow("no JSON");
  });

  test("drops project and label rows", () => {
    expect(parseActivity(ACTIVITY_JSON).map((event) => event.id)).toEqual([TASK_ROW.id]);
  });

  test("maps a task row to an event", () => {
    expect(parseActivity(JSON.stringify([TASK_ROW]))).toEqual([EXPECTED_EVENT]);
  });

  test("a missing task key and a null payload become null", () => {
    const [event] = parseActivity(
      JSON.stringify([{ ...TASK_ROW, task_key: undefined, changes: null }]),
    );
    expect(event?.taskKey).toBeNull();
    expect(event?.changes).toBeNull();
  });

  test("drops rows missing an id, action, entity id or numeric time", () => {
    const rows = [
      { created_at: 1, entity_type: "task", entity_id: "e", action: "edit" },
      { id: "a", created_at: 1, entity_type: "task", entity_id: "e" },
      { id: "b", created_at: 1, entity_type: "task", action: "edit" },
      { id: "c", created_at: "soon", entity_type: "task", entity_id: "e", action: "edit" },
    ];
    expect(parseActivity(JSON.stringify(rows))).toEqual([]);
  });
});

describe("mergeActivityEvents", () => {
  test("merges a session event and a thread event newest first", () => {
    const older = { ...EXPECTED_EVENT, id: "a", at: 1 };
    const newer = { ...EXPECTED_EVENT, id: "b", at: 2 };

    expect(mergeActivityEvents([older], [newer])).toEqual([newer, older]);
  });

  test("dedupes an event present in both by id", () => {
    const bySession = { ...EXPECTED_EVENT, id: "same", at: 9 };
    const byThread = { ...bySession, at: 10 };

    const merged = mergeActivityEvents([bySession], [byThread]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe("same");
    expect(merged[0]?.at).toBe(10);
  });

  test("caps the merged events at the limit, keeping the newest", () => {
    const many = Array.from({ length: 45 }, (_, index) => ({
      ...EXPECTED_EVENT,
      id: `e${index}`,
      at: index,
    }));

    const merged = mergeActivityEvents(many, []);
    expect(merged).toHaveLength(ACTIVITY_LIMIT);
    expect(merged[0]?.at).toBe(44);
    expect(merged[merged.length - 1]?.at).toBe(5);
  });
});

describe("createActivityReader", () => {
  test("builds a decodable answer and reads nothing before the first call", async () => {
    let reads = 0;
    const reader = createActivityReader({
      readActivity: async () => {
        reads += 1;
        return [EXPECTED_EVENT];
      },
      now: () => 1_000,
    });

    expect(reads).toBe(0);
    const activity = await reader.read("/app", "ses_1");

    expect(reads).toBe(1);
    expect(activity.readAt).toBe(1_000);
    expect(activity.error).toBe("");
    expect(activity.events).toEqual([EXPECTED_EVENT]);
    expect(() => Schema.decodeUnknownSync(SessionActivitySchema)(activity)).not.toThrow();
  });

  test("caches a fresh read per directory and session", async () => {
    let reads = 0;
    const reader = createActivityReader({
      readActivity: async () => {
        reads += 1;
        return [EXPECTED_EVENT];
      },
      now: () => 1_000,
    });

    const first = await reader.read("/app", "ses_1");
    const cached = await reader.read("/app", "ses_1");
    expect(cached).toBe(first);
    expect(reads).toBe(1);

    await reader.read("/app", "ses_2");
    await reader.read("/other", "ses_1");
    expect(reads).toBe(3);
  });

  test("the cache expires after the board TTL", async () => {
    let reads = 0;
    let now = 1_000;
    const reader = createActivityReader({
      readActivity: async () => {
        reads += 1;
        return [EXPECTED_EVENT];
      },
      now: () => now,
    });

    const first = await reader.read("/app", "ses_1");
    now = 1_000 + 60_001;
    const second = await reader.read("/app", "ses_1");

    expect(second).not.toBe(first);
    expect(reads).toBe(2);
  });

  test("concurrent reads join one call", async () => {
    let reads = 0;
    const gate = deferred();
    const reader = createActivityReader({
      readActivity: async () => {
        reads += 1;
        await gate.promise;
        return [EXPECTED_EVENT];
      },
      now: () => 1_000,
    });

    const first = reader.read("/app", "ses_1");
    const second = reader.read("/app", "ses_1");
    expect(reads).toBe(1);

    gate.release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(reads).toBe(1);
  });

  test("a forced read waits for the current read and starts another", async () => {
    let reads = 0;
    const gate = deferred();
    const reader = createActivityReader({
      readActivity: async () => {
        reads += 1;
        if (reads === 1) {
          await gate.promise;
        }
        return [EXPECTED_EVENT];
      },
      now: () => 1_000,
    });

    const first = reader.read("/app", "ses_1");
    const forced = reader.read("/app", "ses_1", true);
    expect(reads).toBe(1);

    gate.release();
    await Promise.all([first, forced]);
    expect(reads).toBe(2);
  });

  test("a failed read keeps the last good events and readAt, then caches the failure", async () => {
    let reads = 0;
    let failing = false;
    let now = 1_000;
    const reader = createActivityReader({
      readActivity: async () => {
        reads += 1;
        if (failing) {
          throw new Error("boom");
        }
        return [EXPECTED_EVENT];
      },
      now: () => now,
    });

    const good = await reader.read("/app", "ses_1");
    now = 1_000 + 60_001;
    failing = true;
    const failed = await reader.read("/app", "ses_1");

    expect(failed.events).toEqual(good.events);
    expect(failed.readAt).toBe(good.readAt);
    expect(failed.error).toContain("boom");

    const cachedFailure = await reader.read("/app", "ses_1");
    expect(cachedFailure).toBe(failed);
    expect(reads).toBe(2);

    failing = false;
    const recovered = await reader.read("/app", "ses_1", true);
    expect(recovered.error).toBe("");
    expect(recovered.events).toEqual([EXPECTED_EVENT]);
    expect(reads).toBe(3);
  });

  test("a first failed read has no events and no readAt", async () => {
    const reader = createActivityReader({
      readActivity: async () => {
        throw new Error("offline");
      },
      now: () => 1_000,
    });

    const activity = await reader.read("/app", "ses_1");
    expect(activity).toMatchObject({ events: [], readAt: 0 });
    expect(activity.error).toContain("offline");
  });

  test("an empty list is a successful read", async () => {
    const reader = createActivityReader({
      readActivity: async () => [],
      now: () => 1_000,
    });

    expect(await reader.read("/app", "ses_1")).toEqual({ events: [], readAt: 1_000, error: "" });
  });
});

describe("createActivityReader with a ZINN_BIN script", () => {
  test("reads the session and thread filters with the server client token", async () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-activity-bin-"));
    const script = join(directory, "zinn");
    writeFileSync(
      script,
      [
        "#!/bin/sh",
        `printf '%s\\n' "$*" >> ${quote(join(directory, "argv.txt"))}`,
        `printf '%s\\n' "$ZINN_CLIENT" >> ${quote(join(directory, "client.txt"))}`,
        `printf '%s' ${quote(JSON.stringify([TASK_ROW]))}`,
        "",
      ].join("\n"),
    );
    chmodSync(script, 0o755);

    const savedBin = process.env.ZINN_BIN;
    const savedClient = process.env.ZINN_CLIENT;

    try {
      process.env.ZINN_BIN = script;
      delete process.env.ZINN_CLIENT;

      const activity = await createActivityReader().read(directory, "ses_1");
      expect(activity.error).toBe("");
      expect(activity.events).toEqual([EXPECTED_EVENT]);

      const argv = readFileSync(join(directory, "argv.txt"), "utf8").trim().split("\n").sort();
      expect(argv).toEqual([
        `activity list --session ses_1 --limit ${ACTIVITY_LIMIT} --json`,
        `activity list --thread ses_1 --limit ${ACTIVITY_LIMIT} --json`,
      ]);

      const clients = readFileSync(join(directory, "client.txt"), "utf8").trim().split("\n");
      expect(clients).toHaveLength(2);
      for (const client of clients) {
        expect(client).toBe(`zinn-opencode:inspector-server/${packageJson.version}`);
      }
    } finally {
      if (savedBin === undefined) {
        delete process.env.ZINN_BIN;
      } else {
        process.env.ZINN_BIN = savedBin;
      }
      if (savedClient === undefined) {
        delete process.env.ZINN_CLIENT;
      } else {
        process.env.ZINN_CLIENT = savedClient;
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("createActivityReader with the real CLI", () => {
  test("reads a session's and a thread's task activity and an empty list for another", async () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-activity-cli-"));
    const store = join(directory, "store");
    const app = join(directory, "app");
    const executable = join(directory, "bin", "zinn");
    mkdirSync(store);
    mkdirSync(app);
    mkdirSync(join(directory, "bin"));
    writeFileSync(
      executable,
      `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(CLI_ENTRY)} "$@"\n`,
    );
    chmodSync(executable, 0o755);

    const env: Record<string, string | undefined> = {
      ...TEST_ENVIRONMENT,
      ZINN_DIR: store,
      ZINN_SESSION_ID: "ses_receipt",
      ZINN_AGENT: "opencode",
    };
    const saved = {
      ZINN_DIR: process.env.ZINN_DIR,
      ZINN_BIN: process.env.ZINN_BIN,
    };

    try {
      runCli(["project", "create", "RCPT"], app, env);
      runCli(["task", "create", "RCPT", "--title", "One"], app, env);
      runCli(["task", "edit", "RCPT-1", "--priority", "high"], app, {
        ...TEST_ENVIRONMENT,
        ZINN_DIR: store,
        OPENCODE_SESSION_ID: "ses_thread",
        ZINN_AGENT: "opencode",
      });

      process.env.ZINN_DIR = store;
      process.env.ZINN_BIN = executable;

      const reader = createActivityReader();
      const receipt = await reader.read(app, "ses_receipt");

      expect(receipt.error).toBe("");
      expect(receipt.readAt).toBeGreaterThan(0);
      expect(receipt.events.length).toBeGreaterThan(0);
      for (const event of receipt.events) {
        expect(event.taskKey).not.toBeNull();
      }
      expect(() => Schema.decodeUnknownSync(SessionActivitySchema)(receipt)).not.toThrow();

      const thread = await reader.read(app, "ses_thread");
      expect(thread.error).toBe("");
      expect(thread.events).toHaveLength(1);
      expect(thread.events[0]).toMatchObject({ action: "edit", taskKey: "RCPT-1" });

      const empty = await reader.read(app, "ses_empty");
      expect(empty).toMatchObject({ events: [], error: "" });
      expect(empty.readAt).toBeGreaterThan(0);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
