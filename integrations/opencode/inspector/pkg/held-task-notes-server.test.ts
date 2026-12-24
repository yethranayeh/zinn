import type { BoardObservation } from "./attribution.ts";
import type {
  HeldTaskNotesStorage,
  HeldTaskWaitChild,
  HeldTaskWaitExit,
  HeldTaskWaitSpawnInput,
} from "./held-task-notes-server.ts";
import type { HeldActivity, HeldTaskNotes } from "./held-task-notes.ts";
import type { Snapshot, TaskClaim, TaskEntry } from "./rpc.ts";

import { describe, expect, test } from "bun:test";

import { createHeldTaskNotesController, heldTaskWaitTimeout } from "./held-task-notes-server.ts";
import {
  HELD_TASK_NOTES_SETTING_KEY,
  HELD_TASK_NOTES_STATE_PREFIX,
  heldTaskNotesStateKey,
  renderHeldTaskNote,
} from "./held-task-notes.ts";
import { ZinnSnapshot } from "./rpc.ts";
import { zinnClientName } from "./snapshot.ts";

const T0 = Date.parse("2026-12-23T08:00:00.000Z");
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

const CURRENT_MANIFEST = {
  manifestVersion: 1,
  cli: { version: "0.50.0" },
  commands: [
    {
      path: ["activity", "wait"],
      input: {
        options: {
          "exclude-session": { type: "string", value: { kind: "text", name: "id|@me" } },
          session: { type: "string", value: { kind: "text", name: "id|@me" } },
          timeout: { type: "string", value: { kind: "duration", name: "duration" } },
        },
      },
    },
  ],
};

const SUPPORTED_049_MANIFEST = {
  manifestVersion: 1,
  cli: { version: "0.49.0" },
  commands: [
    {
      path: ["activity", "wait"],
      input: {
        options: {
          session: { type: "string", value: { kind: "text", name: "text" } },
          timeout: { type: "string", value: { kind: "duration", name: "duration" } },
        },
      },
    },
  ],
};

const WAIT_WITHOUT_TIMEOUT_MANIFEST = {
  manifestVersion: 1,
  cli: { version: "0.48.0" },
  commands: [
    {
      path: ["activity", "wait"],
      input: {
        options: {
          session: { type: "string", value: { kind: "text", name: "text" } },
          "starting-after": { type: "string" },
          for: { type: "string" },
        },
      },
    },
  ],
};

const NO_WAIT_MANIFEST = {
  manifestVersion: 1,
  cli: { version: "0.47.0" },
  commands: [
    {
      path: ["activity", "list"],
      input: {
        options: {
          session: { type: "string", value: { kind: "text", name: "text" } },
        },
      },
    },
  ],
};

function taskClaim(overrides: Partial<TaskClaim> = {}): TaskClaim {
  return {
    state: "live",
    sessionId: "ses_root",
    threadId: null,
    renewedAt: T0,
    leaseMs: HOUR_MS,
    expiresAt: T0 + HOUR_MS,
    ...overrides,
  };
}

function taskEntry(key: string, claim: TaskClaim | null = null): TaskEntry {
  return {
    id: `id_${key}`,
    key,
    title: key,
    status: "Active",
    column: "Todo",
    columnCategory: "todo",
    priority: null,
    labels: [],
    claim,
    updatedAt: T0,
  };
}

function snapshotOf(tasks: Array<TaskEntry>, error = "", readAt = T0): Snapshot {
  return {
    tasks,
    active: tasks.filter((task) => task.status === "Active"),
    total: tasks.length,
    columns: [],
    readAt,
    error,
  };
}

function boardObservation(
  tasks: Array<TaskEntry>,
  options: {
    sessionID?: string;
    rootSessionID?: string;
    family?: Array<string>;
    directory?: string;
    timestamp?: number;
    error?: string;
  } = {},
): BoardObservation {
  const rootSessionID = options.rootSessionID ?? "ses_root";
  return {
    sessionID: options.sessionID ?? rootSessionID,
    rootSessionID,
    family: new Set(options.family ?? [rootSessionID]),
    directory: options.directory ?? "/repo",
    snapshot: snapshotOf(tasks, options.error ?? ""),
    timestamp: options.timestamp ?? T0,
  };
}

function activityRow(input: {
  id: string;
  taskKey?: string;
  action?: string;
  actorName?: string | null;
  actorKind?: string | null;
  actorSessionId?: string | null;
  actorThreadId?: string | null;
  createdAt?: number;
  changes?: Record<string, unknown> | null;
}) {
  return {
    id: input.id,
    created_at: input.createdAt ?? T0 + 1,
    entity_type: "task",
    action: input.action ?? "edit",
    task_key: input.taskKey ?? "HLD-1",
    actor_name: input.actorName === undefined ? "Alex" : input.actorName,
    actor_kind: input.actorKind === undefined ? "human" : input.actorKind,
    actor_session_id: input.actorSessionId ?? null,
    actor_thread_id: input.actorThreadId ?? null,
    changes: input.changes ?? null,
  };
}

function waitRow(id: string, options: Partial<Parameters<typeof activityRow>[0]> = {}) {
  return activityRow({ id, ...options });
}

class FakeWaitChild implements HeldTaskWaitChild {
  readonly input: HeldTaskWaitSpawnInput;
  killed = false;
  killCount = 0;
  private readonly stdoutListeners: Array<(chunk: string) => void> = [];
  private readonly stderrListeners: Array<(chunk: string) => void> = [];
  private readonly exitListeners: Array<(result: HeldTaskWaitExit) => void> = [];

  constructor(input: HeldTaskWaitSpawnInput) {
    this.input = input;
  }

  onStdout(listener: (chunk: string) => void): void {
    this.stdoutListeners.push(listener);
  }

  onStderr(listener: (chunk: string) => void): void {
    this.stderrListeners.push(listener);
  }

  onExit(listener: (result: HeldTaskWaitExit) => void): void {
    this.exitListeners.push(listener);
  }

  kill(): void {
    this.killed = true;
    this.killCount += 1;
  }

  emitStdout(text: string): void {
    for (const listener of this.stdoutListeners) {
      listener(text);
    }
  }

  emitStderr(text: string): void {
    for (const listener of this.stderrListeners) {
      listener(text);
    }
  }

  emitExit(result: HeldTaskWaitExit = { code: 0, signal: null }): void {
    for (const listener of this.exitListeners) {
      listener(result);
    }
  }
}

function fakeStorage(initial: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(Object.entries(initial));
  const storage: HeldTaskNotesStorage = {
    async get(key) {
      return values.get(key);
    },
    async set(key, value) {
      values.set(key, structuredClone(value));
    },
    async remove(key) {
      values.delete(key);
    },
    async scan(options) {
      const keys = [...values.keys()]
        .filter((key) => key.startsWith(options.prefix))
        .filter((key) => options.after === undefined || key > options.after)
        .sort();
      const limit = options.limit ?? keys.length;
      const pageKeys = keys.slice(0, limit);
      const next = pageKeys.length === limit ? pageKeys.at(-1) : undefined;
      return {
        entries: pageKeys.map((key) => ({ key, value: values.get(key) })),
        ...(next === undefined ? {} : { next }),
      };
    },
  };
  return { storage, values };
}

function fakeSession() {
  const deliveries: Array<{
    sessionID: string;
    id: string;
    text: string;
    description: string;
    delivery: "steer";
    resume: boolean;
  }> = [];
  let failuresLeft = 0;
  const session = {
    async synthetic(input: {
      sessionID: string;
      id: string;
      text: string;
      description: string;
      delivery: "steer";
      resume: boolean;
    }) {
      deliveries.push(input);
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new Error("host refused the synthetic message");
      }
      return { ok: true };
    },
  };
  return {
    session,
    deliveries,
    failNext(count = 1) {
      failuresLeft = count;
    },
  };
}

function fakeTimers() {
  const timers = new Map<number, { callback: () => void; delay: number }>();
  let nextId = 1;
  const delays: Array<number> = [];
  return {
    timers,
    delays,
    setTimer(callback: () => void, delay: number) {
      const id = nextId;
      nextId += 1;
      timers.set(id, { callback, delay });
      delays.push(delay);
      return id;
    },
    clearTimer(handle: unknown) {
      timers.delete(handle as number);
    },
    fireAll() {
      const pending = [...timers.entries()];
      timers.clear();
      for (const [, timer] of pending) {
        timer.callback();
      }
    },
    fireNext() {
      const first = timers.entries().next().value;
      if (first === undefined) {
        throw new Error("no timer to fire");
      }
      timers.delete(first[0]);
      first[1].callback();
    },
  };
}

async function createHarness(
  options: {
    setting?: HeldTaskNotes;
    optionsRecord?: Record<string, unknown>;
    storageInitial?: Record<string, unknown>;
    manifest?: unknown;
    capabilitiesError?: Error;
    activityRows?: Array<ReturnType<typeof activityRow>>;
    viewClaim?: () => TaskClaim | null | Promise<TaskClaim | null>;
    viewError?: Error;
  } = {},
) {
  let clock = T0;
  const initialStorage: Record<string, unknown> = { ...options.storageInitial };
  if (options.setting !== undefined) {
    initialStorage[HELD_TASK_NOTES_SETTING_KEY] = options.setting;
  }
  const store = fakeStorage(initialStorage);
  const session = fakeSession();
  const timers = fakeTimers();
  const children: Array<FakeWaitChild> = [];
  const cliCalls: Array<{ directory: string; argv: Array<string> }> = [];
  const logs: Array<{ message: string; fields?: Record<string, unknown> }> = [];

  let manifest: unknown = options.manifest ?? CURRENT_MANIFEST;
  let capabilitiesError = options.capabilitiesError;
  let activityRows: Array<ReturnType<typeof activityRow>> = options.activityRows ?? [];
  let viewClaim = options.viewClaim ?? (() => null);
  let viewError = options.viewError;

  const controller = createHeldTaskNotesController({
    options: options.optionsRecord ?? {},
    storage: store.storage,
    session: session.session,
    now: () => clock,
    log: (message, fields) => {
      logs.push(fields === undefined ? { message } : { message, fields });
    },
    run: async (directory, argv) => {
      cliCalls.push({ directory, argv: [...argv] });
      if (argv[0] === "capabilities") {
        if (capabilitiesError !== undefined) {
          throw capabilitiesError;
        }
        return JSON.stringify(manifest);
      }
      if (argv[0] === "activity" && argv[1] === "list") {
        const sorted = [...activityRows].sort(
          (left, right) =>
            right.created_at - left.created_at ||
            Number(right.id > left.id) - Number(right.id < left.id),
        );
        const since = argv.includes("--since") ? Number(argv[argv.indexOf("--since") + 1]) : null;
        const limit = argv.includes("--limit") ? Number(argv[argv.indexOf("--limit") + 1]) : null;
        const filtered = sorted.filter((row) => since === null || row.created_at >= since);
        return JSON.stringify(limit === null ? filtered : filtered.slice(0, limit));
      }
      if (argv[0] === "task" && argv[1] === "view") {
        if (viewError !== undefined) {
          throw viewError;
        }
        const claim = await viewClaim();
        return JSON.stringify({
          key: argv[2],
          claim:
            claim === null
              ? null
              : {
                  state: claim.state,
                  actor_session_id: claim.sessionId,
                  actor_thread_id: claim.threadId,
                  renewed_at: claim.renewedAt,
                  lease_ms: claim.leaseMs,
                  expires_at: claim.expiresAt,
                },
        });
      }
      throw new Error(`unexpected CLI call: ${argv.join(" ")}`);
    },
    spawnWait: (input) => {
      const child = new FakeWaitChild(input);
      children.push(child);
      return child;
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  await controller.ready();

  return {
    controller,
    store,
    session,
    timers,
    children,
    cliCalls,
    logs,
    get clock() {
      return clock;
    },
    set clock(value: number) {
      clock = value;
    },
    setManifest(value: unknown) {
      manifest = value;
    },
    setCapabilitiesError(error: Error | undefined) {
      capabilitiesError = error;
    },
    setActivityRows(rows: Array<ReturnType<typeof activityRow>>) {
      activityRows = rows;
    },
    setViewClaim(value: () => TaskClaim | null | Promise<TaskClaim | null>) {
      viewClaim = value;
    },
    setViewError(error: Error | undefined) {
      viewError = error;
    },
  };
}

function waitArgs(child: FakeWaitChild): Array<string> {
  return child.input.args;
}

async function emitRows(
  harness: Awaited<ReturnType<typeof createHarness>>,
  child: FakeWaitChild,
  rows: Array<ReturnType<typeof activityRow>>,
  exit: HeldTaskWaitExit = { code: 0, signal: null },
): Promise<void> {
  if (rows.length > 0) {
    child.emitStdout(rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
  }
  child.emitExit(exit);
  await harness.controller.settle();
}

describe("heldTaskWaitTimeout", () => {
  test("rounds remaining claim time up in minutes, clamps, and defaults to nine minutes", () => {
    expect(heldTaskWaitTimeout(null, T0)).toBe("9m");
    expect(heldTaskWaitTimeout(T0 + 30_000, T0)).toBe("1m");
    expect(heldTaskWaitTimeout(T0 + MINUTE_MS, T0)).toBe("1m");
    expect(heldTaskWaitTimeout(T0 + MINUTE_MS + 1, T0)).toBe("2m");
    expect(heldTaskWaitTimeout(T0 + 2 * HOUR_MS, T0)).toBe("120m");
    expect(heldTaskWaitTimeout(T0 + 3 * 24 * HOUR_MS, T0)).toBe("1440m");
    expect(heldTaskWaitTimeout(T0 - HOUR_MS, T0)).toBe("1m");
  });
});

describe("held task notes server controller", () => {
  test("adds RPC methods and keeps the setting off by default", async () => {
    expect(Object.keys(ZinnSnapshot.methods)).toContain("heldTaskNotes");
    expect(Object.keys(ZinnSnapshot.methods)).toContain("setHeldTaskNotes");
    const harness = await createHarness();
    expect(await harness.controller.getSetting()).toBe("off");
    expect(harness.cliCalls).toEqual([]);
    expect(harness.children).toEqual([]);
    await harness.controller.dispose();
  });

  test("makes no feature CLI calls when no task is held", async () => {
    const harness = await createHarness({ setting: "wake" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1")]));
    harness.controller.prompt("ses_root");
    await harness.controller.settle();

    expect(harness.cliCalls).toEqual([]);
    expect(harness.children).toEqual([]);
    expect(harness.timers.timers.size).toBe(0);
    expect(harness.session.deliveries).toEqual([]);
    await harness.controller.dispose();
  });

  test("checks capabilities lazily once and watches only live family claims", async () => {
    const harness = await createHarness({ setting: "wake" });
    expect(harness.cliCalls).toEqual([]);

    harness.controller.observeBoard(
      boardObservation(
        [
          taskEntry("HLD-1", taskClaim()),
          taskEntry("HLD-2", taskClaim({ sessionId: "ses_other" })),
          taskEntry("HLD-3", taskClaim({ state: "expired" })),
          taskEntry("HLD-4", taskClaim({ threadId: "ses_child", sessionId: null })),
          taskEntry("HLD-5", taskClaim({ expiresAt: T0 - 1 })),
        ],
        { family: ["ses_root", "ses_child"] },
      ),
    );
    await harness.controller.settle();

    expect(harness.cliCalls).toEqual([
      { directory: "/repo", argv: ["capabilities", "--json"] },
      {
        directory: "/repo",
        argv: ["activity", "list", "--task", "HLD-1", "--limit", "1", "--json"],
      },
      {
        directory: "/repo",
        argv: ["activity", "list", "--task", "HLD-4", "--limit", "1", "--json"],
      },
    ]);
    expect(harness.children.map((child) => waitArgs(child))).toEqual([
      [
        "activity",
        "wait",
        "--task",
        "HLD-1",
        "--exclude-session",
        "ses_root",
        "--timeout",
        "60m",
        "--json",
      ],
      [
        "activity",
        "wait",
        "--task",
        "HLD-4",
        "--exclude-session",
        "ses_root",
        "--timeout",
        "60m",
        "--json",
      ],
    ]);
    expect(harness.children[0]?.input.env["ZINN_CLIENT"]).toBe(zinnClientName());
    expect(harness.timers.timers.size).toBe(0);

    harness.controller.observeBoard(
      boardObservation([taskEntry("HLD-1", taskClaim())], { family: ["ses_root", "ses_child"] }),
    );
    await harness.controller.settle();
    expect(harness.cliCalls).toHaveLength(3);
    expect(harness.children).toHaveLength(2);
    await harness.controller.dispose();
  });

  test("next-turn starts only while the root is active and stops on idle", async () => {
    const harness = await createHarness({ setting: "next-turn" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    expect(harness.children).toEqual([]);
    expect(harness.cliCalls).toEqual([]);

    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);
    const first = harness.children[0]!;
    expect(first.killed).toBe(false);

    harness.controller.idle("ses_root");
    await harness.controller.settle();
    expect(first.killed).toBe(true);

    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(2);
    expect(harness.cliCalls.filter((call) => call.argv[0] === "capabilities")).toHaveLength(1);
    await harness.controller.dispose();
  });

  test("next-turn stays active while another family member has an open prompt", async () => {
    const harness = await createHarness({ setting: "next-turn" });
    harness.controller.observeBoard(
      boardObservation([taskEntry("HLD-1", taskClaim())], {
        family: ["ses_root", "ses_child"],
      }),
    );
    harness.controller.prompt("ses_child");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);

    harness.controller.idle("ses_child");
    await harness.controller.settle();
    expect(harness.children[0]?.killed).toBe(true);

    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(2);
    harness.controller.prompt("ses_child");
    harness.controller.idle("ses_root");
    await harness.controller.settle();
    expect(harness.children[1]?.killed).toBe(false);
    await harness.controller.dispose();
  });

  test("wake watches while idle and keeps watching across prompt and idle", async () => {
    const harness = await createHarness({ setting: "wake" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);

    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);

    harness.controller.idle("ses_root");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);
    expect(harness.children[0]?.killed).toBe(false);
    await harness.controller.dispose();
  });

  test("0.49 manifest omits --exclude-session and client-side filtering still applies", async () => {
    const harness = await createHarness({ setting: "wake", manifest: SUPPORTED_049_MANIFEST });
    harness.controller.observeBoard(
      boardObservation([taskEntry("HLD-1", taskClaim())], {
        family: ["ses_root", "ses_child"],
      }),
    );
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);
    expect(waitArgs(harness.children[0]!)).toEqual([
      "activity",
      "wait",
      "--task",
      "HLD-1",
      "--timeout",
      "60m",
      "--json",
    ]);

    await emitRows(harness, harness.children[0]!, [
      waitRow("ev00000001", { taskKey: "HLD-1", actorSessionId: "ses_root" }),
      waitRow("ev00000002", { taskKey: "HLD-1", actorSessionId: "ses_child" }),
      waitRow("ev00000003", {
        taskKey: "HLD-1",
        action: "comment_create",
        changes: { comment: { key: "HLD-1#1" } },
      }),
    ]);

    expect(harness.session.deliveries).toHaveLength(1);
    expect(harness.session.deliveries[0]?.text).toBe(
      "Zinn: someone else changed HLD-1, which you hold. Alex (human) added comment HLD-1#1 (activity …00000003). Read it with: zinn task view HLD-1",
    );
    expect(harness.children).toHaveLength(2);
    expect(waitArgs(harness.children[1]!)).toEqual([
      "activity",
      "wait",
      "--task",
      "HLD-1",
      "--starting-after",
      "ev00000003",
      "--timeout",
      "60m",
      "--json",
    ]);
    await harness.controller.dispose();
  });

  test("a failed capabilities probe keeps held task notes off without a watcher or an error", async () => {
    const harness = await createHarness({
      setting: "wake",
      capabilitiesError: new Error("old CLI has no capabilities command"),
    });
    harness.controller.observeBoard(
      boardObservation([taskEntry("HLD-1", taskClaim())], { family: ["ses_root"] }),
    );
    await harness.controller.settle();
    expect(harness.children).toEqual([]);
    expect(harness.cliCalls).toEqual([{ directory: "/repo", argv: ["capabilities", "--json"] }]);
    expect(harness.session.deliveries).toEqual([]);
    expect(harness.store.values.has(heldTaskNotesStateKey("ses_root"))).toBe(false);
    await harness.controller.dispose();
  });

  test("0.47 manifest without activity wait disables held task notes", async () => {
    const harness = await createHarness({ setting: "wake", manifest: NO_WAIT_MANIFEST });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    expect(harness.children).toEqual([]);
    expect(harness.cliCalls).toEqual([{ directory: "/repo", argv: ["capabilities", "--json"] }]);
    expect(harness.store.values.has(heldTaskNotesStateKey("ses_root"))).toBe(false);

    harness.controller.prompt("ses_root");
    harness.controller.idle("ses_root");
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    expect(harness.children).toEqual([]);
    expect(harness.cliCalls).toEqual([{ directory: "/repo", argv: ["capabilities", "--json"] }]);
    expect(harness.session.deliveries).toEqual([]);
    await harness.controller.dispose();
  });

  test("0.48 manifest with activity wait but no timeout disables held task notes", async () => {
    const harness = await createHarness({
      setting: "wake",
      manifest: WAIT_WITHOUT_TIMEOUT_MANIFEST,
    });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    expect(harness.children).toEqual([]);
    expect(harness.cliCalls).toEqual([{ directory: "/repo", argv: ["capabilities", "--json"] }]);
    expect(harness.store.values.has(heldTaskNotesStateKey("ses_root"))).toBe(false);

    await harness.controller.setSetting("next-turn");
    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.children).toEqual([]);
    expect(harness.cliCalls).toEqual([{ directory: "/repo", argv: ["capabilities", "--json"] }]);
    expect(harness.session.deliveries).toEqual([]);
    expect(harness.timers.timers.size).toBe(0);
    await harness.controller.dispose();
  });

  test("batches wait rows into one exact payload and restarts with the consumed cursor", async () => {
    const harness = await createHarness({ setting: "wake" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    const child = harness.children[0]!;

    const first = waitRow("ev00000001", {
      taskKey: "HLD-1",
      action: "comment_create",
      changes: { comment: { id: "c1", key: "HLD-1#2" } },
      createdAt: T0 + 1,
    });
    const second = waitRow("ev00000002", {
      taskKey: "HLD-1",
      action: "move",
      changes: {
        column: [
          { id: "a", name: "Todo" },
          { id: "b", name: "Blocked" },
        ],
      },
      createdAt: T0 + 2,
    });
    child.emitStdout(`${JSON.stringify(first)}\n${JSON.stringify(second)}\n`);
    await harness.controller.settle();
    expect(harness.session.deliveries).toEqual([]);
    expect(harness.children).toHaveLength(1);

    child.emitExit({ code: 0, signal: null });
    await harness.controller.settle();

    expect(harness.session.deliveries).toEqual([
      {
        sessionID: "ses_root",
        id: "msg_ev00000002",
        text: "Zinn: someone else changed HLD-1, which you hold. Alex (human) added comment HLD-1#2 (activity …00000001). Alex (human) moved HLD-1 to Blocked (activity …00000002). Read it with: zinn task view HLD-1",
        description: "Zinn",
        delivery: "steer",
        resume: true,
      },
    ]);
    const stored = harness.store.values.get(heldTaskNotesStateKey("ses_root")) as {
      watches: Record<string, { cursor: string | null; reported: string | null }>;
      waiting: Array<unknown>;
      pending: Array<unknown>;
    };
    expect(stored.watches["HLD-1"]).toMatchObject({
      cursor: "ev00000002",
      reported: "ev00000002",
      expiresAt: T0 + HOUR_MS,
    });
    expect(stored.waiting).toEqual([]);
    expect(stored.pending).toEqual([]);
    expect(harness.children).toHaveLength(2);
    expect(waitArgs(harness.children[1]!)).toEqual([
      "activity",
      "wait",
      "--task",
      "HLD-1",
      "--exclude-session",
      "ses_root",
      "--starting-after",
      "ev00000002",
      "--timeout",
      "60m",
      "--json",
    ]);
    await harness.controller.dispose();
  });

  test("next-turn delivery uses resume false", async () => {
    const harness = await createHarness({ setting: "next-turn" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    await emitRows(harness, harness.children[0]!, [
      waitRow("ev00000001", {
        action: "comment_create",
        changes: { comment: { key: "HLD-1#3" } },
      }),
    ]);
    expect(harness.session.deliveries).toHaveLength(1);
    expect(harness.session.deliveries[0]).toEqual({
      sessionID: "ses_root",
      id: "msg_ev00000001",
      text: "Zinn: someone else changed HLD-1, which you hold. Alex (human) added comment HLD-1#3 (activity …00000001). Read it with: zinn task view HLD-1",
      description: "Zinn",
      delivery: "steer",
      resume: false,
    });
    await harness.controller.dispose();
  });

  test("next-turn delivers a change committed while idle at the next turn without repeating it", async () => {
    const baseline = activityRow({
      id: "ev_claim",
      taskKey: "HLD-1",
      action: "claim",
      actorSessionId: "ses_root",
      createdAt: T0 - 1_000,
    });
    const idleChange = waitRow("ev00000001", {
      taskKey: "HLD-1",
      action: "comment_create",
      changes: { comment: { key: "HLD-1#1" } },
      createdAt: T0 + 1_000,
    });
    const harness = await createHarness({ setting: "next-turn", activityRows: [baseline] });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);
    expect(waitArgs(harness.children[0]!)).toEqual([
      "activity",
      "wait",
      "--task",
      "HLD-1",
      "--exclude-session",
      "ses_root",
      "--starting-after",
      "ev_claim",
      "--timeout",
      "60m",
      "--json",
    ]);

    harness.controller.idle("ses_root");
    await harness.controller.settle();
    expect(harness.children[0]?.killed).toBe(true);

    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(2);
    expect(waitArgs(harness.children[1]!)).toContain("--starting-after");
    expect(waitArgs(harness.children[1]!)).toContain("ev_claim");

    await emitRows(harness, harness.children[1]!, [idleChange]);
    expect(harness.session.deliveries).toEqual([
      {
        sessionID: "ses_root",
        id: "msg_ev00000001",
        text: "Zinn: someone else changed HLD-1, which you hold. Alex (human) added comment HLD-1#1 (activity …00000001). Read it with: zinn task view HLD-1",
        description: "Zinn",
        delivery: "steer",
        resume: false,
      },
    ]);
    expect(harness.children).toHaveLength(3);
    expect(waitArgs(harness.children[2]!)).toContain("ev00000001");

    await emitRows(harness, harness.children[2]!, [idleChange]);
    expect(harness.session.deliveries).toHaveLength(1);
    await harness.controller.dispose();
  });

  test("next-turn catches an idle change when the task had no earlier activity", async () => {
    const harness = await createHarness({ setting: "next-turn" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);
    expect(waitArgs(harness.children[0]!)).not.toContain("--starting-after");

    harness.controller.idle("ses_root");
    await harness.controller.settle();
    expect(harness.children[0]?.killed).toBe(true);

    harness.setActivityRows([
      activityRow({
        id: "ev00000001",
        taskKey: "HLD-1",
        action: "comment_create",
        changes: { comment: { key: "HLD-1#1" } },
        createdAt: T0 + 1_000,
      }),
    ]);
    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.session.deliveries.map((entry) => entry.id)).toEqual(["msg_ev00000001"]);
    expect(harness.children).toHaveLength(2);
    expect(waitArgs(harness.children[1]!)).toContain("ev00000001");
    expect(
      harness.cliCalls
        .filter((call) => call.argv[0] === "activity" && call.argv[1] === "list")
        .map((call) => call.argv),
    ).toEqual([
      ["activity", "list", "--task", "HLD-1", "--limit", "1", "--json"],
      ["activity", "list", "--task", "HLD-1", "--limit", "1", "--json"],
      ["activity", "list", "--task", "HLD-1", "--since", String(T0), "--json"],
    ]);
    await harness.controller.dispose();
  });

  test("a next-turn idle change is delivered to the root session and ignores family changes", async () => {
    const harness = await createHarness({
      setting: "next-turn",
      activityRows: [
        activityRow({
          id: "ev_claim",
          taskKey: "HLD-1",
          action: "claim",
          actorSessionId: "ses_root",
          createdAt: T0 - 1_000,
        }),
      ],
    });
    harness.controller.observeBoard(
      boardObservation([taskEntry("HLD-1", taskClaim())], {
        family: ["ses_root", "ses_child"],
      }),
    );
    harness.controller.prompt("ses_child");
    await harness.controller.settle();
    harness.controller.idle("ses_child");
    await harness.controller.settle();
    harness.controller.prompt("ses_child");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(2);

    await emitRows(harness, harness.children[1]!, [
      waitRow("ev00000002", {
        actorSessionId: "ses_child",
        action: "comment_create",
        changes: { comment: { key: "HLD-1#1" } },
        createdAt: T0 + 1_000,
      }),
      waitRow("ev00000003", {
        actorSessionId: "ses_other",
        actorName: "Bea",
        action: "edit",
        changes: { priority: ["low", "high"] },
        createdAt: T0 + 2_000,
      }),
    ]);
    expect(harness.session.deliveries).toEqual([
      {
        sessionID: "ses_root",
        id: "msg_ev00000003",
        text: "Zinn: someone else changed HLD-1, which you hold. Bea (human) edited the priority on HLD-1 (activity …00000003). Read it with: zinn task view HLD-1",
        description: "Zinn",
        delivery: "steer",
        resume: false,
      },
    ]);
    await harness.controller.dispose();
  });

  test("a rejected delivery keeps the same pending note and queues newer rows for the next note", async () => {
    const harness = await createHarness({ setting: "wake" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    harness.session.failNext(1);

    await emitRows(harness, harness.children[0]!, [
      waitRow("ev00000001", {
        action: "comment_create",
        changes: { comment: { key: "HLD-1#1" } },
      }),
    ]);

    expect(harness.session.deliveries).toHaveLength(1);
    expect(harness.session.deliveries[0]?.id).toBe("msg_ev00000001");
    expect(harness.session.deliveries[0]?.text).toBe(
      renderHeldTaskNote([
        {
          id: "ev00000001",
          createdAt: T0 + 1,
          action: "comment_create",
          taskKey: "HLD-1",
          actorName: "Alex",
          actorKind: "human",
          actorSessionId: null,
          actorThreadId: null,
          changes: { comment: { key: "HLD-1#1" } },
        } satisfies HeldActivity,
      ])!,
    );
    expect(harness.timers.timers.size).toBe(1);
    expect(harness.children).toHaveLength(2);
    expect(waitArgs(harness.children[1]!)).toContain("ev00000001");

    // A second wait result arrives before the retry is due: the first pending note stays unchanged.
    await emitRows(harness, harness.children[1]!, [
      waitRow("ev00000002", { action: "edit", changes: { priority: ["low", "high"] } }),
    ]);
    expect(harness.session.deliveries).toHaveLength(1);
    expect(harness.children).toHaveLength(3);
    expect(waitArgs(harness.children[2]!)).toContain("ev00000002");

    let stored = harness.store.values.get(heldTaskNotesStateKey("ses_root")) as {
      watches: Record<string, { cursor: string | null; reported: string | null }>;
      waiting: Array<{ id: string }>;
      pending: Array<{ id: string; text: string }>;
    };
    expect(stored.pending).toHaveLength(1);
    expect(stored.pending[0]?.id).toBe("msg_ev00000001");
    expect(stored.pending[0]?.text).toBe(harness.session.deliveries[0]?.text);
    expect(stored.waiting.map((row) => row.id)).toEqual(["ev00000002"]);
    expect(stored.watches["HLD-1"]?.reported).toBeNull();

    harness.clock = T0 + 1_000;
    harness.timers.fireNext();
    await harness.controller.settle();

    expect(harness.session.deliveries.map((entry) => entry.id)).toEqual([
      "msg_ev00000001",
      "msg_ev00000001",
      "msg_ev00000002",
    ]);
    expect(harness.session.deliveries[1]).toEqual(harness.session.deliveries[0]);
    expect(harness.session.deliveries[2]?.text).toBe(
      "Zinn: someone else changed HLD-1, which you hold. Alex (human) edited the priority on HLD-1 (activity …00000002). Read it with: zinn task view HLD-1",
    );
    stored = harness.store.values.get(heldTaskNotesStateKey("ses_root")) as typeof stored;
    expect(stored.pending).toEqual([]);
    expect(stored.waiting).toEqual([]);
    expect(stored.watches["HLD-1"]?.reported).toBe("ev00000002");
    await harness.controller.dispose();
  });

  test("retries a rejected delivery on a safe event after the backoff passes", async () => {
    const harness = await createHarness({ setting: "wake" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    harness.session.failNext(1);
    await emitRows(harness, harness.children[0]!, [
      waitRow("ev00000001", { action: "comment_create", changes: { comment: { key: "HLD-1#4" } } }),
    ]);
    expect(harness.session.deliveries).toHaveLength(1);
    expect(harness.timers.timers.size).toBe(1);

    harness.clock = T0 + 1_000;
    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.session.deliveries).toHaveLength(2);
    expect(harness.session.deliveries[1]?.id).toBe("msg_ev00000001");
    expect(harness.session.deliveries[1]?.text).toBe(harness.session.deliveries[0]?.text);
    expect(harness.timers.timers.size).toBe(0);
    await harness.controller.dispose();
  });

  test("release and takeover notes say which you held and stop the watcher", async () => {
    for (const action of ["claim_release", "claim_take"]) {
      const harness = await createHarness({ setting: "wake" });
      harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
      await harness.controller.settle();
      await emitRows(harness, harness.children[0]!, [
        waitRow("ev00000003", { action, changes: { cause: "review" } }),
      ]);

      const phrase =
        action === "claim_release" ? "released the claim on HLD-1" : "took over the claim on HLD-1";
      expect(harness.session.deliveries).toEqual([
        {
          sessionID: "ses_root",
          id: "msg_ev00000003",
          text: `Zinn: someone else changed HLD-1, which you held. Alex (human) ${phrase} (activity …00000003). Read it with: zinn task view HLD-1`,
          description: "Zinn",
          delivery: "steer",
          resume: true,
        },
      ]);
      expect(harness.children).toHaveLength(1);
      expect(harness.store.values.has(heldTaskNotesStateKey("ses_root"))).toBe(false);
      await harness.controller.dispose();
    }
  });

  test("own, subagent and heartbeat rows advance the cursor without a note", async () => {
    const harness = await createHarness({ setting: "wake" });
    harness.controller.observeBoard(
      boardObservation([taskEntry("HLD-1", taskClaim())], {
        family: ["ses_root", "ses_child", "ses_thread"],
      }),
    );
    await harness.controller.settle();
    await emitRows(harness, harness.children[0]!, [
      waitRow("ev_own", { actorSessionId: "ses_root" }),
      waitRow("ev_child", { actorSessionId: "ses_child" }),
      waitRow("ev_thread", { actorThreadId: "ses_thread" }),
      waitRow("ev_beat", { action: "claim_heartbeat", actorSessionId: "ses_other" }),
    ]);

    expect(harness.session.deliveries).toEqual([]);
    const stored = harness.store.values.get(heldTaskNotesStateKey("ses_root")) as {
      watches: Record<string, { cursor: string | null; reported: string | null }>;
      waiting: Array<unknown>;
      pending: Array<unknown>;
    };
    expect(stored.watches["HLD-1"]?.cursor).toBe("ev_beat");
    expect(stored.watches["HLD-1"]?.reported).toBeNull();
    expect(stored.waiting).toEqual([]);
    expect(stored.pending).toEqual([]);
    expect(harness.children).toHaveLength(2);
    expect(waitArgs(harness.children[1]!)).toContain("ev_beat");
    await harness.controller.dispose();
  });

  test("snapshot removal stops a watcher without a note and an error snapshot keeps watches", async () => {
    const harness = await createHarness({ setting: "wake" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    const first = harness.children[0]!;

    harness.controller.observeBoard(
      boardObservation([taskEntry("HLD-1", taskClaim())], { error: "board unavailable" }),
    );
    await harness.controller.settle();
    expect(first.killed).toBe(false);
    expect(harness.children).toHaveLength(1);
    expect(harness.session.deliveries).toEqual([]);

    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1")]));
    await harness.controller.settle();
    expect(first.killed).toBe(true);
    expect(harness.children).toHaveLength(1);
    expect(harness.session.deliveries).toEqual([]);
    expect(harness.store.values.has(heldTaskNotesStateKey("ses_root"))).toBe(false);
    await harness.controller.dispose();
  });

  test("a changed snapshot expiry restarts the watcher with the new timeout", async () => {
    const harness = await createHarness({ setting: "wake" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    const first = harness.children[0]!;

    harness.controller.observeBoard(
      boardObservation([
        taskEntry(
          "HLD-1",
          taskClaim({ renewedAt: T0 + 30 * MINUTE_MS, expiresAt: T0 + 2 * HOUR_MS }),
        ),
      ]),
    );
    await harness.controller.settle();
    expect(first.killed).toBe(true);
    expect(harness.children).toHaveLength(2);
    expect(waitArgs(harness.children[1]!)).toContain("120m");
    await harness.controller.dispose();
  });

  test("a timed-out wait rechecks the claim with task view and restarts when renewed", async () => {
    const harness = await createHarness({ setting: "wake" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    harness.setViewClaim(() => taskClaim({ renewedAt: T0 + HOUR_MS, expiresAt: T0 + 3 * HOUR_MS }));
    harness.clock = T0 + HOUR_MS;

    harness.children[0]!.emitExit({ code: 1, signal: null });
    await harness.controller.settle();

    expect(harness.cliCalls.map((call) => call.argv)).toEqual([
      ["capabilities", "--json"],
      ["activity", "list", "--task", "HLD-1", "--limit", "1", "--json"],
      ["task", "view", "HLD-1", "--json"],
    ]);
    expect(harness.children).toHaveLength(1);
    expect(harness.timers.timers.size).toBe(1);
    const stored = harness.store.values.get(heldTaskNotesStateKey("ses_root")) as {
      watches: Record<string, { expiresAt: number | null; cursor: string | null }>;
    };
    expect(stored.watches["HLD-1"]?.expiresAt).toBe(T0 + 3 * HOUR_MS);

    harness.clock = T0 + HOUR_MS + 1_000;
    harness.timers.fireNext();
    await harness.controller.settle();
    expect(harness.children).toHaveLength(2);
    expect(waitArgs(harness.children[1]!)).toContain("120m");

    harness.setViewClaim(() => taskClaim({ state: "expired", sessionId: "ses_root" }));
    harness.children[1]!.emitExit({ code: 1, signal: null });
    await harness.controller.settle();

    expect(harness.children).toHaveLength(2);
    expect(harness.store.values.has(heldTaskNotesStateKey("ses_root"))).toBe(false);
    expect(harness.cliCalls.filter((call) => call.argv[0] === "task")).toHaveLength(2);
    expect(harness.session.deliveries).toEqual([]);
    await harness.controller.dispose();
  });

  test("a failed wait while the claim is still held backs off instead of looping", async () => {
    const harness = await createHarness({ setting: "wake" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);
    harness.setViewClaim(() => taskClaim());

    harness.children[0]!.emitExit({ code: 1, signal: null });
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);
    expect(harness.timers.delays).toEqual([1_000]);

    // A prompt inside the backoff window does not start the wait again.
    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);

    let elapsed = 0;
    for (;;) {
      const next = harness.timers.timers.values().next().value as { delay: number } | undefined;
      if (next === undefined || elapsed + next.delay > 10_000) {
        break;
      }
      harness.clock += next.delay;
      elapsed += next.delay;
      harness.timers.fireAll();
      await harness.controller.settle();
      const child = harness.children.at(-1)!;
      child.emitExit({ code: 1, signal: null });
      await harness.controller.settle();
    }

    expect(harness.children).toHaveLength(4);
    expect(harness.timers.delays).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(harness.cliCalls.filter((call) => call.argv[0] === "task")).toHaveLength(4);
    expect(harness.cliCalls).toHaveLength(9);
    await harness.controller.dispose();
  });

  test("a failed claim recheck stops watching the task", async () => {
    const harness = await createHarness({ setting: "wake" });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    harness.setViewError(new Error("task is gone"));

    harness.children[0]!.emitExit({ code: 1, signal: null });
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);
    expect(harness.store.values.has(heldTaskNotesStateKey("ses_root"))).toBe(false);
    await harness.controller.dispose();
  });

  test("setting storage overrides options, validates values, and switches watchers", async () => {
    const harness = await createHarness({
      optionsRecord: { heldTaskNotes: "wake" },
      storageInitial: { [HELD_TASK_NOTES_SETTING_KEY]: "next-turn" },
    });
    expect(await harness.controller.getSetting()).toBe("next-turn");

    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    expect(harness.children).toEqual([]);

    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);
    harness.controller.idle("ses_root");
    await harness.controller.settle();
    expect(harness.children[0]?.killed).toBe(true);

    expect(await harness.controller.setSetting("wake")).toBe("wake");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(2);
    expect(harness.store.values.get(HELD_TASK_NOTES_SETTING_KEY)).toBe("wake");
    harness.controller.idle("ses_root");
    await harness.controller.settle();
    expect(harness.children[1]?.killed).toBe(false);

    expect(await harness.controller.setSetting("next-turn")).toBe("next-turn");
    await harness.controller.settle();
    expect(harness.children[1]?.killed).toBe(true);
    expect(harness.children).toHaveLength(2);

    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(3);
    await harness.controller.dispose();
  });

  test("setting off stops watchers and clears stored state, pending notes and retries", async () => {
    const harness = await createHarness({
      setting: "wake",
      storageInitial: { [`${HELD_TASK_NOTES_STATE_PREFIX}ses_stale`]: { version: 1 } },
    });
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    harness.session.failNext(1);
    await emitRows(harness, harness.children[0]!, [
      waitRow("ev00000001", { action: "comment_create", changes: { comment: { key: "HLD-1#1" } } }),
    ]);
    expect(harness.session.deliveries).toHaveLength(1);
    expect(harness.timers.timers.size).toBe(1);
    const restarted = harness.children[1]!;

    expect(await harness.controller.setSetting("off")).toBe("off");
    await harness.controller.settle();
    expect(restarted.killed).toBe(true);
    expect(harness.timers.timers.size).toBe(0);
    expect(harness.store.values.get(HELD_TASK_NOTES_SETTING_KEY)).toBe("off");
    expect(harness.store.values.has(heldTaskNotesStateKey("ses_root"))).toBe(false);
    expect(harness.store.values.has(`${HELD_TASK_NOTES_STATE_PREFIX}ses_stale`)).toBe(false);

    const callsBefore = harness.cliCalls.length;
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    harness.controller.prompt("ses_root");
    harness.controller.idle("ses_root");
    await harness.controller.settle();
    expect(harness.cliCalls.length).toBe(callsBefore);
    expect(harness.children).toHaveLength(2);
    expect(harness.session.deliveries).toHaveLength(1);
    await harness.controller.dispose();
  });

  test("invalid stored settings resolve to off", async () => {
    const badStored = await createHarness({
      optionsRecord: { heldTaskNotes: "wake" },
      storageInitial: { [HELD_TASK_NOTES_SETTING_KEY]: "sometimes" },
    });
    expect(await badStored.controller.getSetting()).toBe("off");
    await badStored.controller.dispose();

    const badOption = await createHarness({ optionsRecord: { heldTaskNotes: "nextTurn" } });
    expect(await badOption.controller.getSetting()).toBe("off");
    await badOption.controller.dispose();
  });

  test("loaded state is restored, invalid state falls back cleanly, and cleanup kills children", async () => {
    const stored = {
      version: 1,
      watches: {
        "HLD-1": {
          cursor: "ev_prev",
          reported: null,
          heldSince: T0 - HOUR_MS,
          expiresAt: T0 + HOUR_MS,
        },
      },
      waiting: [],
      pending: [],
    };
    const harness = await createHarness({
      optionsRecord: { heldTaskNotes: "wake" },
      storageInitial: { [heldTaskNotesStateKey("ses_root")]: stored },
    });
    expect(await harness.controller.getSetting()).toBe("wake");
    harness.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);
    expect(waitArgs(harness.children[0]!)).toContain("--starting-after");
    expect(waitArgs(harness.children[0]!)).toContain("ev_prev");

    await harness.controller.dispose();
    expect(harness.children[0]?.killed).toBe(true);

    const invalid = await createHarness({
      optionsRecord: { heldTaskNotes: "wake" },
      storageInitial: {
        [heldTaskNotesStateKey("ses_root")]: { version: 1, watches: { "HLD-1": "bad" } },
      },
    });
    invalid.controller.observeBoard(boardObservation([taskEntry("HLD-1", taskClaim())]));
    await invalid.controller.settle();
    expect(invalid.children).toHaveLength(1);
    expect(waitArgs(invalid.children[0]!)).not.toContain("--starting-after");
    await invalid.controller.dispose();
  });

  test("a child idle keeps a root watcher while the root prompt is still active", async () => {
    const harness = await createHarness({ setting: "next-turn" });
    harness.controller.observeBoard(
      boardObservation([taskEntry("HLD-1", taskClaim())], {
        family: ["ses_root", "ses_child"],
      }),
    );
    harness.controller.prompt("ses_root");
    await harness.controller.settle();
    expect(harness.children).toHaveLength(1);

    harness.controller.idle("ses_child");
    await harness.controller.settle();
    expect(harness.children[0]?.killed).toBe(false);

    harness.controller.idle("ses_root");
    await harness.controller.settle();
    expect(harness.children[0]?.killed).toBe(true);
    await harness.controller.dispose();
  });
});
