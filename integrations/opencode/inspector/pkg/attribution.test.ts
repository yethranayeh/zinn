import type {
  AttributionSession,
  AttributionSessionInfo,
  BoardObservation,
} from "./attribution.ts";
import type { Snapshot, TaskClaim, TaskEntry } from "./rpc.ts";
import type { Observation } from "./sidecar.ts";

import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { TEST_ENVIRONMENT } from "../../../../scripts/test-isolation.ts";
import { createAttribution } from "./attribution.ts";
import { mergeSidecar, readSidecarFile, sidecarFileName, writeSidecarFile } from "./sidecar.ts";
import { createSnapshotReader, resolveZinn } from "./snapshot.ts";

const CLI_ENTRY = resolve(import.meta.dir, "../../../../packages/cli/index.ts");
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const T0_MS = Date.parse("2026-10-28T08:00:00.000Z");
const T0 = new Date(T0_MS).toISOString();

function taskEntry(key: string, overrides: Partial<TaskEntry> = {}): TaskEntry {
  return {
    id: key,
    key,
    title: key,
    status: "Active",
    column: "Todo",
    columnCategory: "todo",
    priority: null,
    labels: [],
    claim: null,
    ...overrides,
  };
}

function claim(overrides: Partial<TaskClaim> = {}): TaskClaim {
  return {
    state: "live",
    sessionId: null,
    threadId: null,
    renewedAt: null,
    leaseMs: 3_600_000,
    expiresAt: null,
    ...overrides,
  };
}

function snapshotOf(tasks: Array<TaskEntry>, error = ""): Snapshot {
  return {
    tasks,
    active: tasks.filter((task) => task.status === "Active"),
    total: tasks.length,
    columns: [],
    readAt: T0_MS,
    error,
  };
}

function fakeReader(read: () => Snapshot) {
  const calls: Array<{ directory: string; force: boolean }> = [];
  const reader = {
    async snapshot(directory: string, force = false): Promise<Snapshot> {
      calls.push({ directory, force });
      return read();
    },
  };
  return { calls, reader };
}

function fakeSession(
  options: {
    infos?: Map<string, AttributionSessionInfo>;
    children?: Map<string, Array<string>>;
    failGet?: Set<string>;
    failList?: Set<string>;
  } = {},
) {
  const infos = options.infos ?? new Map<string, AttributionSessionInfo>();
  const children = options.children ?? new Map<string, Array<string>>();
  const failGet = options.failGet ?? new Set<string>();
  const failList = options.failList ?? new Set<string>();
  const getCalls: Array<string> = [];
  const listCalls: Array<{ parentID?: string; limit?: number }> = [];

  const session: AttributionSession = {
    async get({ sessionID }) {
      getCalls.push(sessionID);
      if (failGet.has(sessionID)) {
        throw new Error(`session ${sessionID} is unavailable`);
      }
      return infos.get(sessionID) ?? {};
    },
    async list(input = {}) {
      listCalls.push({ parentID: input.parentID, limit: input.limit });
      if (input.parentID !== undefined && failList.has(input.parentID)) {
        throw new Error(`children of ${input.parentID} are unavailable`);
      }
      const ids = input.parentID === undefined ? [] : (children.get(input.parentID) ?? []);
      return { data: ids.map((id) => ({ id })) };
    },
  };

  return { session, getCalls, listCalls };
}

function withTemp() {
  const directory = mkdtempSync(join(tmpdir(), "zinn-attribution-"));
  return {
    sessionDir: join(directory, "sessions"),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

function read(sessionDir: string, sessionID: string) {
  return readSidecarFile(join(sessionDir, sidecarFileName(sessionID)));
}

function runCli(args: Array<string>, cwd: string, env: Record<string, string | undefined>): string {
  const result = Bun.spawnSync([process.execPath, CLI_ENTRY, ...args], { cwd, env });
  expect(result.exitCode).toBe(0);
  return result.stdout.toString();
}

describe("createAttribution", () => {
  test("a prompt with an explicit key writes the file as explicit", async () => {
    const temp = withTemp();
    try {
      const { calls, reader } = fakeReader(() => snapshotOf([taskEntry("A-1")]));
      const { session } = fakeSession({
        infos: new Map([["ses_1", { title: "", location: { directory: "/located" } }]]),
      });
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      attribution.prompt("ses_1", "start ::A-1 please");
      await attribution.idle();

      const sidecar = read(temp.sessionDir, "ses_1");
      expect(sidecar?.current).toEqual({ key: "A-1", source: "explicit", pinned: false, at: T0 });
      expect(sidecar?.touched[0]?.sources).toEqual(["explicit"]);
      expect(calls[0]?.directory).toBe("/located");
    } finally {
      temp.cleanup();
    }
  });

  test("observeBoard receives the root session, family, directory, snapshot and timestamp", async () => {
    const temp = withTemp();
    try {
      const tasks = [
        taskEntry("A-1", {
          claim: claim({ sessionId: "ses_root", renewedAt: T0_MS, expiresAt: T0_MS + 3_600_000 }),
        }),
      ];
      const { reader } = fakeReader(() => snapshotOf(tasks));
      const { session } = fakeSession({
        infos: new Map([
          ["ses_root", { location: { directory: "/located" } }],
          ["ses_child", { parentID: "ses_root", location: { directory: "/located" } }],
        ]),
        children: new Map([["ses_root", ["ses_child"]]]),
      });
      const seen: Array<BoardObservation> = [];
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
        observeBoard: (observation) => seen.push(observation),
      });

      attribution.prompt("ses_child", "look");
      await attribution.idle();

      expect(seen).toHaveLength(1);
      expect(seen[0]?.sessionID).toBe("ses_child");
      expect(seen[0]?.rootSessionID).toBe("ses_root");
      expect([...(seen[0]?.family ?? [])].sort()).toEqual(["ses_child", "ses_root"]);
      expect(seen[0]?.directory).toBe("/located");
      expect(seen[0]?.timestamp).toBe(T0_MS);
      expect(seen[0]?.snapshot.error).toBe("");
      expect(seen[0]?.snapshot.tasks.map((task) => task.key)).toEqual(["A-1"]);
    } finally {
      temp.cleanup();
    }
  });

  test("an env session directory override wins over ZINN_DIR", async () => {
    const sessionOverride = mkdtempSync(join(tmpdir(), "zinn-attribution-"));
    const store = mkdtempSync(join(tmpdir(), "zinn-attribution-"));
    const savedSessionDir = process.env.ZINN_SESSION_DIR;
    const savedZinnDir = process.env.ZINN_DIR;
    try {
      process.env.ZINN_SESSION_DIR = sessionOverride;
      process.env.ZINN_DIR = store;
      const { reader } = fakeReader(() => snapshotOf([taskEntry("A-1")]));
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        now: () => T0_MS,
      });

      attribution.prompt("ses_1", "start ::A-1 please");
      await attribution.idle();

      const sidecar = read(sessionOverride, "ses_1");
      expect(sidecar?.current).toEqual({ key: "A-1", source: "explicit", pinned: false, at: T0 });
      expect(read(join(store, "sessions"), "ses_1")).toBeNull();
    } finally {
      if (savedSessionDir === undefined) {
        delete process.env.ZINN_SESSION_DIR;
      } else {
        process.env.ZINN_SESSION_DIR = savedSessionDir;
      }
      if (savedZinnDir === undefined) {
        delete process.env.ZINN_DIR;
      } else {
        process.env.ZINN_DIR = savedZinnDir;
      }
      rmSync(sessionOverride, { recursive: true, force: true });
      rmSync(store, { recursive: true, force: true });
    }
  });

  test("a tool zinn command writes a tool observation", async () => {
    const temp = withTemp();
    try {
      const { reader } = fakeReader(() => snapshotOf([taskEntry("A-2")]));
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      attribution.tool("ses_1", "bash", { command: "zinn task view A-2" });
      await attribution.idle();

      const sidecar = read(temp.sessionDir, "ses_1");
      expect(sidecar?.current).toEqual({ key: "A-2", source: "tool", pinned: false, at: T0 });
      expect(sidecar?.touched[0]?.sources).toEqual(["tool"]);
    } finally {
      temp.cleanup();
    }
  });

  test("a live family claim overrides a tool observation and a pinned key still wins", async () => {
    const temp = withTemp();
    try {
      const tasks = [
        taskEntry("A-1"),
        taskEntry("A-2", {
          claim: claim({
            sessionId: "ses_root",
            renewedAt: T0_MS,
            expiresAt: T0_MS + 3_600_000,
          }),
        }),
        taskEntry("A-3"),
      ];
      const { reader } = fakeReader(() => snapshotOf(tasks));
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      attribution.tool("ses_root", "bash", { command: "zinn task view A-1" });
      await attribution.idle();

      const claimed = read(temp.sessionDir, "ses_root");
      expect(claimed?.current).toEqual({ key: "A-2", source: "claim", pinned: false, at: T0 });
      expect(claimed?.touched.find((entry) => entry.key === "A-1")?.source).toBe("tool");

      const pinnedObservation = { key: "A-3", source: "pinned", at: T0 } as unknown as Observation;
      const pinned = mergeSidecar(claimed, "ses_root", [pinnedObservation], null, T0);
      writeSidecarFile(join(temp.sessionDir, sidecarFileName("ses_root")), pinned);

      attribution.prompt("ses_root", "keep going");
      await attribution.idle();

      const sidecar = read(temp.sessionDir, "ses_root");
      expect(sidecar?.current).toEqual({ key: "A-3", source: "pinned", pinned: true, at: T0 });
      expect(sidecar?.touched.find((entry) => entry.key === "A-2")?.source).toBe("claim");
      expect(sidecar?.touched.find((entry) => entry.key === "A-1")?.source).toBe("tool");
    } finally {
      temp.cleanup();
    }
  });

  test("an expired claim and another session's claim are ignored", async () => {
    const temp = withTemp();
    try {
      const tasks = [
        taskEntry("A-1", {
          claim: claim({ sessionId: "ses_root", state: "expired" }),
        }),
        taskEntry("A-2", {
          claim: claim({ sessionId: "ses_other", expiresAt: T0_MS + 3_600_000 }),
        }),
        taskEntry("A-3"),
      ];
      const { reader } = fakeReader(() => snapshotOf(tasks));
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      attribution.tool("ses_root", "zinn_task", { key: "A-3" });
      await attribution.idle();

      const sidecar = read(temp.sessionDir, "ses_root");
      expect(sidecar?.current).toEqual({ key: "A-3", source: "tool", pinned: false, at: T0 });
      expect(sidecar?.touched.map((entry) => entry.key)).toEqual(["A-3"]);
    } finally {
      temp.cleanup();
    }
  });

  test("a failed board read keeps a key until the next successful read prunes it", async () => {
    const temp = withTemp();
    try {
      let mode: "board" | "error" | "empty" = "board";
      const { reader } = fakeReader(() => {
        if (mode === "error") {
          return snapshotOf([], "board unavailable");
        }
        if (mode === "empty") {
          return snapshotOf([]);
        }
        return snapshotOf([taskEntry("A-1")]);
      });
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      attribution.prompt("ses_1", "::A-1");
      await attribution.idle();
      expect(read(temp.sessionDir, "ses_1")?.current?.key).toBe("A-1");

      mode = "error";
      attribution.prompt("ses_1", "still A-1");
      await attribution.idle();
      expect(read(temp.sessionDir, "ses_1")?.touched.map((entry) => entry.key)).toEqual(["A-1"]);

      mode = "empty";
      attribution.prompt("ses_1", "no longer A-1");
      await attribution.idle();
      const pruned = read(temp.sessionDir, "ses_1");
      expect(pruned?.touched).toEqual([]);
      expect(pruned?.current).toBeNull();
    } finally {
      temp.cleanup();
    }
  });

  test("a zinn command forces a read while a plain tool call uses the cache", async () => {
    const temp = withTemp();
    try {
      const { calls, reader } = fakeReader(() => snapshotOf([taskEntry("A-1")]));
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      attribution.tool("ses_1", "bash", { command: "zinn task view A-1" });
      await attribution.idle();
      attribution.tool("ses_1", "zinn_task", { key: "A-1" });
      await attribution.idle();

      expect(calls).toEqual([
        { directory: "/repo", force: true },
        { directory: "/repo", force: false },
      ]);
    } finally {
      temp.cleanup();
    }
  });

  test("an empty non-forced event writes no file", async () => {
    const temp = withTemp();
    try {
      const { calls, reader } = fakeReader(() => snapshotOf([taskEntry("A-1")]));
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      attribution.tool("ses_1", "bash", { command: "ls -la" });
      await attribution.idle();

      expect(read(temp.sessionDir, "ses_1")).toBeNull();
      expect(calls).toEqual([]);
    } finally {
      temp.cleanup();
    }
  });

  test("a title key is recorded as title and an explicit key outranks it", async () => {
    const temp = withTemp();
    try {
      const { reader } = fakeReader(() => snapshotOf([taskEntry("A-1")]));
      const { session } = fakeSession({
        infos: new Map([["ses_1", { title: "Work on A-1" }]]),
      });
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      attribution.title("ses_1", "Work on A-1");
      await attribution.idle();
      const titled = read(temp.sessionDir, "ses_1");
      expect(titled?.current).toEqual({ key: "A-1", source: "title", pinned: false, at: T0 });
      expect(titled?.touched[0]?.sources).toEqual(["title"]);

      attribution.prompt("ses_1", "::A-1");
      await attribution.idle();
      const explicit = read(temp.sessionDir, "ses_1");
      expect(explicit?.current).toEqual({ key: "A-1", source: "explicit", pinned: false, at: T0 });
      expect(explicit?.touched[0]?.sources).toContain("title");
      expect(explicit?.touched[0]?.sources).toContain("explicit");
    } finally {
      temp.cleanup();
    }
  });

  test("idle flushes queued work", async () => {
    const temp = withTemp();
    try {
      const { reader } = fakeReader(() => snapshotOf([taskEntry("A-1")]));
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      attribution.prompt("ses_1", "::A-1");
      expect(read(temp.sessionDir, "ses_1")).toBeNull();
      await attribution.idle();
      expect(read(temp.sessionDir, "ses_1")?.current?.key).toBe("A-1");
    } finally {
      temp.cleanup();
    }
  });

  test("prompt keys are scanned only when the option is on", async () => {
    const temp = withTemp();
    try {
      const { reader } = fakeReader(() => snapshotOf([taskEntry("A-1")]));
      const { session } = fakeSession();

      const off = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });
      off.prompt("ses_off", "see A-1");
      await off.idle();
      expect(read(temp.sessionDir, "ses_off")).toBeNull();

      const on = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        promptKeys: true,
        now: () => T0_MS,
      });
      on.prompt("ses_on", "see A-1");
      await on.idle();
      expect(read(temp.sessionDir, "ses_on")?.current).toEqual({
        key: "A-1",
        source: "prompt",
        pinned: false,
        at: T0,
      });
    } finally {
      temp.cleanup();
    }
  });

  test("a read failure is swallowed and reported through log", async () => {
    const temp = withTemp();
    try {
      const calls: Array<{ message: string; fields?: Record<string, unknown> }> = [];
      const reader = {
        async snapshot(): Promise<Snapshot> {
          throw new Error("cli crashed");
        },
      };
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
        log: (message, fields) => calls.push({ message, fields }),
      });

      attribution.prompt("ses_1", "::A-1");
      await attribution.idle();

      expect(read(temp.sessionDir, "ses_1")).toBeNull();
      expect(calls).toHaveLength(1);
      expect(calls[0]?.message).toBe("sidecar write failed");
    } finally {
      temp.cleanup();
    }
  });

  test("an expired claim is removed and fresh tool work becomes current", async () => {
    const temp = withTemp();
    try {
      let tasks = [
        taskEntry("A-1", {
          claim: claim({ sessionId: "ses_1", renewedAt: T0_MS, expiresAt: T0_MS + 3_600_000 }),
        }),
      ];
      const { reader } = fakeReader(() => snapshotOf(tasks));
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      attribution.prompt("ses_1", "start");
      await attribution.idle();
      expect(read(temp.sessionDir, "ses_1")?.current).toEqual({
        key: "A-1",
        source: "claim",
        pinned: false,
        at: T0,
      });

      tasks = [
        taskEntry("A-1", { claim: claim({ sessionId: "ses_1", state: "expired" }) }),
        taskEntry("B-1"),
      ];
      attribution.tool("ses_1", "zinn_task", { key: "B-1" });
      await attribution.idle();

      const sidecar = read(temp.sessionDir, "ses_1");
      expect(sidecar?.current).toEqual({ key: "B-1", source: "tool", pinned: false, at: T0 });
      expect(sidecar?.touched.map((entry) => entry.key)).toEqual(["B-1"]);
    } finally {
      temp.cleanup();
    }
  });

  test("a pinned claim survives the claim expiring while tool work arrives", async () => {
    const temp = withTemp();
    try {
      let tasks = [
        taskEntry("A-1", {
          claim: claim({ sessionId: "ses_1", renewedAt: T0_MS, expiresAt: T0_MS + 3_600_000 }),
        }),
        taskEntry("B-1"),
      ];
      const { reader } = fakeReader(() => snapshotOf(tasks));
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      attribution.prompt("ses_1", "start");
      await attribution.idle();

      const claimed = read(temp.sessionDir, "ses_1")!;
      const pinnedObservation = { key: "A-1", source: "pinned", at: T0 } as unknown as Observation;
      const pinned = mergeSidecar(claimed, "ses_1", [pinnedObservation], null, T0);
      writeSidecarFile(join(temp.sessionDir, sidecarFileName("ses_1")), pinned);

      tasks = [
        taskEntry("A-1", { claim: claim({ sessionId: "ses_1", state: "expired" }) }),
        taskEntry("B-1"),
      ];
      attribution.tool("ses_1", "zinn_task", { key: "B-1" });
      await attribution.idle();

      const sidecar = read(temp.sessionDir, "ses_1");
      expect(sidecar?.current).toEqual({ key: "A-1", source: "pinned", pinned: true, at: T0 });
      expect(sidecar?.touched.find((entry) => entry.key === "A-1")?.source).toBe("pinned");
      expect(sidecar?.touched.find((entry) => entry.key === "B-1")?.source).toBe("tool");
    } finally {
      temp.cleanup();
    }
  });
  test("a pin survives a later tool event and stays current", async () => {
    const temp = withTemp();
    try {
      const { calls, reader } = fakeReader(() => snapshotOf([taskEntry("A-1")]));
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      const pinned = await attribution.pin("ses_1", "b-9", true);
      expect(pinned.current).toEqual({ key: "B-9", source: "pinned", pinned: true, at: T0 });
      expect(calls).toEqual([]);

      attribution.tool("ses_1", "zinn_task", { key: "A-1" });
      await attribution.idle();

      expect(calls).toEqual([{ directory: "/repo", force: false }]);
      const sidecar = read(temp.sessionDir, "ses_1");
      expect(sidecar?.current).toEqual({ key: "B-9", source: "pinned", pinned: true, at: T0 });
      expect(sidecar?.touched.find((entry) => entry.key === "B-9")).toMatchObject({
        source: "pinned",
        sources: [],
        pinned: true,
      });
      expect(sidecar?.touched.find((entry) => entry.key === "A-1")?.source).toBe("tool");
    } finally {
      temp.cleanup();
    }
  });

  test("a pin then unpin of a never-touched key leaves no entries", async () => {
    const temp = withTemp();
    try {
      const { calls, reader } = fakeReader(() => snapshotOf([taskEntry("A-1")]));
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      await attribution.pin("ses_1", "B-9", true);
      expect(read(temp.sessionDir, "ses_1")?.touched.map((entry) => entry.key)).toEqual(["B-9"]);

      const view = await attribution.pin("ses_1", "B-9", false);
      expect(view).toEqual({ touched: [], current: null });

      const sidecar = read(temp.sessionDir, "ses_1");
      expect(sidecar?.touched).toEqual([]);
      expect(sidecar?.current).toBeNull();
      expect(calls).toEqual([]);
    } finally {
      temp.cleanup();
    }
  });

  test("a pin and unpin leaves a live claim source on the entry", async () => {
    const temp = withTemp();
    try {
      const tasks = [
        taskEntry("A-1", {
          claim: claim({ sessionId: "ses_1", renewedAt: T0_MS, expiresAt: T0_MS + 3_600_000 }),
        }),
      ];
      const { calls, reader } = fakeReader(() => snapshotOf(tasks));
      const { session } = fakeSession();
      const attribution = createAttribution({
        reader,
        session,
        directory: "/repo",
        sessionDir: temp.sessionDir,
        now: () => T0_MS,
      });

      attribution.prompt("ses_1", "start");
      await attribution.idle();
      expect(read(temp.sessionDir, "ses_1")?.current).toEqual({
        key: "A-1",
        source: "claim",
        pinned: false,
        at: T0,
      });

      const pinned = await attribution.pin("ses_1", "A-1", true);
      expect(pinned.current).toEqual({ key: "A-1", source: "pinned", pinned: true, at: T0 });

      const unpinned = await attribution.pin("ses_1", "A-1", false);
      expect(unpinned.touched).toEqual([{ key: "A-1", source: "claim", pinned: false, at: T0 }]);
      expect(unpinned.current).toEqual({ key: "A-1", source: "claim", pinned: false, at: T0 });
      expect(calls).toHaveLength(1);

      const sidecar = read(temp.sessionDir, "ses_1");
      expect(sidecar?.touched).toEqual([
        {
          key: "A-1",
          source: "claim",
          sources: ["claim"],
          pinned: false,
          first_at: T0,
          last_at: T0,
          hits: 1,
        },
      ]);
      expect(sidecar?.current).toEqual({ key: "A-1", source: "claim", pinned: false, at: T0 });
    } finally {
      temp.cleanup();
    }
  });
});

describe("createAttribution with the real CLI", () => {
  test("a live claim is the current source until the CLI releases it", async () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-attribution-cli-"));
    const store = join(directory, "store");
    const app = join(directory, "app");
    const sessionDir = join(directory, "sessions");
    const executable = join(directory, "bin", "zinn");
    mkdirSync(store);
    mkdirSync(join(directory, "bin"));
    mkdirSync(app);
    mkdirSync(sessionDir);
    writeFileSync(
      executable,
      `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(CLI_ENTRY)} "$@"\n`,
    );
    chmodSync(executable, 0o755);

    const saved = {
      ZINN_DIR: process.env.ZINN_DIR,
      ZINN_NODE: process.env.ZINN_NODE,
      ZINN_CLI: process.env.ZINN_CLI,
      ZINN_BIN: process.env.ZINN_BIN,
      ZINN_CLIENT: process.env.ZINN_CLIENT,
    };
    const env: Record<string, string | undefined> = {
      ...TEST_ENVIRONMENT,
      ZINN_DIR: store,
      ZINN_SESSION_ID: "ses_root",
      ZINN_AGENT: "opencode",
    };

    try {
      runCli(["project", "create", "ATTR"], app, env);
      runCli(["task", "create", "ATTR", "--title", "Claimed work"], app, env);
      runCli(["task", "create", "ATTR", "--title", "Other work"], app, env);
      runCli(["task", "claim", "ATTR-2", "--lease", "1h"], app, env);

      process.env.ZINN_DIR = store;
      process.env.ZINN_BIN = executable;
      delete process.env.ZINN_NODE;
      delete process.env.ZINN_CLI;
      delete process.env.ZINN_CLIENT;
      expect(resolveZinn()).toEqual({ file: executable, prefix: [] });

      const { session } = fakeSession({
        infos: new Map([["ses_root", { location: { directory: app } }]]),
      });

      const first = createAttribution({
        reader: createSnapshotReader(),
        session,
        directory: app,
        sessionDir,
        now: () => Date.now(),
      });
      first.prompt("ses_root", "look");
      await first.idle();

      const claimed = read(sessionDir, "ses_root");
      const view = JSON.parse(runCli(["task", "view", "ATTR-2", "--json"], app, env));
      const renewedAt = view.claim.renewed_at as number;
      expect(claimed).not.toBeNull();
      expect(claimed?.current).toEqual({
        key: "ATTR-2",
        source: "claim",
        pinned: false,
        at: new Date(renewedAt).toISOString(),
      });
      expect(claimed?.touched.some((entry) => entry.key === "ATTR-1")).toBe(false);

      runCli(["task", "release", "ATTR-2"], app, env);

      // A fresh reader avoids the 60 s cache holding the pre-release claim.
      const second = createAttribution({
        reader: createSnapshotReader(),
        session,
        directory: app,
        sessionDir,
        now: () => Date.now(),
      });
      second.prompt("ses_root", "still look");
      await second.idle();

      const released = read(sessionDir, "ses_root");
      expect(released?.current).toBeNull();
      expect(released?.touched.some((entry) => entry.key === "ATTR-2")).toBe(false);
      expect(released?.touched.some((entry) => entry.key === "ATTR-1")).toBe(false);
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
