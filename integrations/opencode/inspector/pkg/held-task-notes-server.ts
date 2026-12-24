import type { BoardObservation } from "./attribution.ts";
import type { HeldActivity, HeldTaskNotes, HeldTaskNotesState } from "./held-task-notes.ts";
import type { Snapshot } from "./rpc.ts";
import type { ClaimFacts } from "./sidecar.ts";

import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

import {
  HELD_TASK_NOTES_OPTION,
  HELD_TASK_NOTES_SETTING_KEY,
  HELD_TASK_NOTES_STATE_PREFIX,
  ackHeldTaskNote,
  chronologicalHeldTaskActivities,
  consumeHeldTaskActivity,
  createHeldTaskNotesState,
  heldTaskActivityListArgs,
  heldTaskActivityWaitArgs,
  heldTaskNotesStateKey,
  parseHeldTaskActivities,
  parseHeldTaskNotes,
  parseHeldTaskNotesState,
  pendingHeldTaskNote,
  supportsActivityExcludeSession,
  supportsActivityWaitTimeout,
  takeHeldTaskNote,
  unwatchHeldTask,
  watchHeldTask,
} from "./held-task-notes.ts";
import { errorText, isRecord, parseClaim } from "./parse.ts";
import { claimHeldBy } from "./sidecar.ts";
import { resolveZinn, runZinn, zinnChildEnvironment } from "./snapshot.ts";

const MINUTE_MS = 60_000;
const DEFAULT_WAIT_TIMEOUT_MINUTES = 9;
const MIN_WAIT_TIMEOUT_MINUTES = 1;
const MAX_WAIT_TIMEOUT_MINUTES = 24 * 60;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 60_000;
const RETRY_MAX_EXPONENT = 6;
const MAX_STDOUT_BUFFER_CHARS = 1_048_576;
const MAX_STDERR_CHARS = 16_384;
const MAX_STORAGE_SCAN_PAGES = 1_000;

/** The wait timeout for a watch, covering the remaining claim time in whole minutes. */
export function heldTaskWaitTimeout(expiresAt: number | null, now: number): string {
  if (expiresAt === null || !Number.isFinite(expiresAt)) {
    return `${DEFAULT_WAIT_TIMEOUT_MINUTES}m`;
  }
  const remaining = Math.ceil((expiresAt - now) / MINUTE_MS);
  const minutes = Math.min(MAX_WAIT_TIMEOUT_MINUTES, Math.max(MIN_WAIT_TIMEOUT_MINUTES, remaining));
  return `${minutes}m`;
}

export type HeldTaskWaitExit = {
  code: number | null;
  signal: string | null;
  error?: string;
};

export type HeldTaskWaitChild = {
  onStdout(listener: (chunk: string) => void): void;
  onStderr(listener: (chunk: string) => void): void;
  onExit(listener: (result: HeldTaskWaitExit) => void): void;
  kill(): void;
};

export type HeldTaskWaitSpawnInput = {
  args: Array<string>;
  cwd: string;
  env: Record<string, string | undefined>;
};

export type SpawnHeldTaskWait = (input: HeldTaskWaitSpawnInput) => HeldTaskWaitChild;

function spawnHeldTaskWait(input: HeldTaskWaitSpawnInput): HeldTaskWaitChild {
  const cli = resolveZinn();
  if (!cli.file) {
    throw new Error(
      "Zinn CLI not found. Set ZINN_BIN to the zinn executable, or ZINN_NODE and ZINN_CLI to the CLI's index.js.",
    );
  }

  const child = spawn(cli.file, [...cli.prefix, ...input.args], {
    cwd: input.cwd || undefined,
    env: input.env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  const stdoutListeners: Array<(chunk: string) => void> = [];
  const stderrListeners: Array<(chunk: string) => void> = [];
  const exitListeners: Array<(result: HeldTaskWaitExit) => void> = [];
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  let finished = false;

  const finish = (result: HeldTaskWaitExit): void => {
    if (finished) {
      return;
    }
    finished = true;
    const stdoutTail = stdoutDecoder.end();
    if (stdoutTail.length > 0) {
      for (const listener of stdoutListeners) {
        listener(stdoutTail);
      }
    }
    const stderrTail = stderrDecoder.end();
    if (stderrTail.length > 0) {
      for (const listener of stderrListeners) {
        listener(stderrTail);
      }
    }
    for (const listener of exitListeners) {
      listener(result);
    }
  };

  child.stdout?.on("data", (data: Buffer | string) => {
    const text = typeof data === "string" ? data : stdoutDecoder.write(data);
    if (text.length === 0) {
      return;
    }
    for (const listener of stdoutListeners) {
      listener(text);
    }
  });
  child.stderr?.on("data", (data: Buffer | string) => {
    const text = typeof data === "string" ? data : stderrDecoder.write(data);
    if (text.length === 0) {
      return;
    }
    for (const listener of stderrListeners) {
      listener(text);
    }
  });
  child.on("error", (error: Error) => {
    finish({ code: null, signal: null, error: error.message });
  });
  child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
    finish({ code, signal: signal ?? null });
  });

  return {
    onStdout(listener) {
      stdoutListeners.push(listener);
    },
    onStderr(listener) {
      stderrListeners.push(listener);
    },
    onExit(listener) {
      exitListeners.push(listener);
    },
    kill() {
      try {
        child.kill();
      } catch {
        // The process is already gone.
      }
    },
  };
}

export type HeldTaskNotesStorage = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  scan(options: { prefix: string; after?: string; limit?: number }): Promise<{
    entries: ReadonlyArray<{ key: string; value: unknown }>;
    next?: string;
  }>;
};

export type HeldTaskNotesSession = {
  synthetic(input: {
    sessionID: string;
    id: string;
    text: string;
    description: string;
    delivery: "steer";
    resume: boolean;
  }): Promise<unknown>;
};

export type HeldTaskNotesCliRun = (directory: string, argv: Array<string>) => Promise<string>;

export type HeldTaskNotesControllerOptions = {
  options?: Readonly<Record<string, unknown>>;
  storage?: HeldTaskNotesStorage;
  session?: HeldTaskNotesSession;
  now?: () => number;
  log?: (message: string, fields?: Record<string, unknown>) => void;
  run?: HeldTaskNotesCliRun;
  spawnWait?: SpawnHeldTaskWait;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

export type HeldTaskNotesController = {
  ready(): Promise<void>;
  observeBoard(observation: BoardObservation): void;
  prompt(sessionID: string): void;
  idle(sessionID: string): void;
  getSetting(): Promise<HeldTaskNotes>;
  setSetting(value: HeldTaskNotes): Promise<HeldTaskNotes>;
  settle(): Promise<void>;
  dispose(): Promise<void>;
};

type WatcherState = {
  key: string;
  child: HeldTaskWaitChild;
  stopped: boolean;
  stdoutBuffer: string;
  droppingLine: boolean;
  stderrTail: string;
  receivedRows: boolean;
};

type HeldTaskCapabilities = {
  excludeSession: boolean;
  activityWait: boolean;
};

const UNSUPPORTED_CAPABILITIES: HeldTaskCapabilities = {
  excludeSession: false,
  activityWait: false,
};

type RootState = {
  rootSessionID: string;
  directory: string;
  family: Set<string>;
  notes: HeldTaskNotesState;
  loaded: boolean;
  watchers: Map<string, WatcherState>;
  retryAt: number | null;
  retryTimer: unknown;
  hasRetryTimer: boolean;
  deliveryFailures: number;
  waitFailures: number;
  waitRetryAt: number | null;
  waitRetryTimer: unknown;
  hasWaitRetryTimer: boolean;
};

function writeDebugLog(message: string, fields?: Record<string, unknown>): void {
  const path = process.env.ZINN_INSPECTOR_LOG;
  if (!path) {
    return;
  }
  try {
    const extra = fields === undefined ? "" : ` ${JSON.stringify(fields)}`;
    appendFileSync(path, `${new Date().toISOString()} ${message}${extra}\n`);
  } catch {
    // A log failure must not change note delivery.
  }
}

function emptyNotesState(): HeldTaskNotesState {
  return createHeldTaskNotesState();
}

function isStateEmpty(state: HeldTaskNotesState): boolean {
  return (
    Object.keys(state.watches).length === 0 &&
    state.waiting.length === 0 &&
    state.pending.length === 0
  );
}

function retryDelayMs(failures: number): number {
  const exponent = Math.min(Math.max(failures - 1, 0), RETRY_MAX_EXPONENT);
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** exponent);
}

function canonicalKey(value: string): string | undefined {
  const key = value.trim().toUpperCase();
  return key.length === 0 ? undefined : key;
}

function storedClaimFromSnapshot(snapshot: Snapshot, family: ReadonlySet<string>, now: number) {
  const claims = new Map<string, { expiresAt: number | null }>();
  for (const task of snapshot.tasks) {
    if (task.claim === null || !claimHeldBy(task.claim, family, now)) {
      continue;
    }
    const key = canonicalKey(task.key);
    if (key === undefined) {
      continue;
    }
    claims.set(key, { expiresAt: task.claim.expiresAt });
  }
  return claims;
}

/**
 * Watches live claims held by a conversation family and delivers held task notes.
 * Board reads come from attribution. The wait child, one activity list read for a watch
 * without a cursor, and one claim recheck are the feature CLI calls, and none runs while
 * a next-turn session is inactive.
 */
export function createHeldTaskNotesController(
  input: HeldTaskNotesControllerOptions = {},
): HeldTaskNotesController {
  const storage = input.storage;
  const session = input.session;
  const now = input.now ?? (() => Date.now());
  const log = input.log ?? writeDebugLog;
  const run: HeldTaskNotesCliRun =
    input.run ?? ((directory, argv) => runZinn(resolveZinn(), argv, directory));
  const spawnWait = input.spawnWait ?? spawnHeldTaskWait;
  const setTimer = input.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
  const clearTimer =
    input.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  const roots = new Map<string, RootState>();
  const activeSessions = new Set<string>();
  let setting: HeldTaskNotes = "off";
  const settingIsOff = (): boolean => setting === "off";
  let cliCapabilities: HeldTaskCapabilities | undefined;
  let capabilitiesPromise: Promise<HeldTaskCapabilities> | undefined;
  let disposed = false;
  let tail: Promise<void> = Promise.resolve();

  const enqueue = <T>(work: () => Promise<T> | T): Promise<T> => {
    const result = tail.then(work);
    tail = result.then(
      () => undefined,
      (error: unknown) => {
        log("held task notes operation failed", { error: errorText(error) });
      },
    );
    return result;
  };

  const reportError = (message: string, error: unknown, fields: Record<string, unknown> = {}) => {
    log(message, { ...fields, error: errorText(error) });
  };

  const clearRetryTimer = (root: RootState): void => {
    if (!root.hasRetryTimer) {
      return;
    }
    const handle = root.retryTimer;
    root.hasRetryTimer = false;
    root.retryTimer = undefined;
    try {
      clearTimer(handle);
    } catch {
      // A timer that already fired cannot be cleared.
    }
  };

  const clearWaitRetryTimer = (root: RootState): void => {
    if (!root.hasWaitRetryTimer) {
      return;
    }
    const handle = root.waitRetryTimer;
    root.hasWaitRetryTimer = false;
    root.waitRetryTimer = undefined;
    try {
      clearTimer(handle);
    } catch {
      // A timer that already fired cannot be cleared.
    }
  };

  const persistRoot = async (root: RootState): Promise<void> => {
    if (storage === undefined) {
      return;
    }
    const key = heldTaskNotesStateKey(root.rootSessionID);
    try {
      if (isStateEmpty(root.notes)) {
        await storage.remove(key);
      } else {
        await storage.set(key, root.notes);
      }
    } catch (error) {
      reportError("held task notes state write failed", error, {
        root: root.rootSessionID,
      });
    }
  };

  const clearStoredStates = async (): Promise<void> => {
    if (storage === undefined) {
      return;
    }
    for (const root of roots.values()) {
      try {
        await storage.remove(heldTaskNotesStateKey(root.rootSessionID));
      } catch (error) {
        reportError("held task notes state clear failed", error, {
          root: root.rootSessionID,
        });
      }
    }

    const seen = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < MAX_STORAGE_SCAN_PAGES; page += 1) {
      let scanned: {
        entries: ReadonlyArray<{ key: string; value: unknown }>;
        next?: string;
      };
      try {
        scanned = await storage.scan({
          prefix: HELD_TASK_NOTES_STATE_PREFIX,
          ...(after === undefined ? {} : { after }),
          limit: 100,
        });
      } catch (error) {
        reportError("held task notes state scan failed", error);
        return;
      }

      for (const entry of scanned.entries) {
        try {
          await storage.remove(entry.key);
        } catch (error) {
          reportError("held task notes state clear failed", error, { key: entry.key });
        }
      }

      const next = scanned.next;
      if (next === undefined || next === null || next === "" || next === after || seen.has(next)) {
        return;
      }
      seen.add(next);
      after = next;
    }
  };

  const ensureStateLoaded = async (root: RootState): Promise<void> => {
    if (root.loaded) {
      return;
    }
    root.loaded = true;
    if (storage === undefined) {
      return;
    }
    let stored: unknown = undefined;
    try {
      stored = await storage.get(heldTaskNotesStateKey(root.rootSessionID));
    } catch (error) {
      reportError("held task notes state read failed", error, {
        root: root.rootSessionID,
      });
      return;
    }
    if (stored !== undefined) {
      root.notes = parseHeldTaskNotesState(stored);
    }
  };

  const rootActive = (root: RootState): boolean => {
    for (const member of root.family) {
      if (activeSessions.has(member)) {
        return true;
      }
    }
    return false;
  };

  const canDeliver = (root: RootState): boolean => {
    if (settingIsOff()) {
      return false;
    }
    if (cliCapabilities !== undefined && !cliCapabilities.activityWait) {
      return false;
    }
    if (setting === "wake") {
      return true;
    }
    return rootActive(root);
  };

  const stopWatcher = (root: RootState, key: string, reason: string): void => {
    const watcher = root.watchers.get(key);
    if (watcher === undefined) {
      return;
    }
    root.watchers.delete(key);
    watcher.stopped = true;
    log("held task watcher stop", {
      root: root.rootSessionID,
      key,
      reason,
    });
    try {
      watcher.child.kill();
    } catch {
      // The child is already gone.
    }
  };

  const stopAllWatchers = (root: RootState, reason: string): void => {
    for (const key of root.watchers.keys()) {
      stopWatcher(root, key, reason);
    }
  };

  const ensureCapabilities = (directory: string): Promise<HeldTaskCapabilities> => {
    if (cliCapabilities !== undefined) {
      return Promise.resolve(cliCapabilities);
    }
    if (capabilitiesPromise !== undefined) {
      return capabilitiesPromise;
    }
    const probe = run(directory, ["capabilities", "--json"])
      .then((raw) => {
        try {
          const manifest = JSON.parse(raw) as unknown;
          const answer: HeldTaskCapabilities = {
            excludeSession: supportsActivityExcludeSession(manifest),
            activityWait: supportsActivityWaitTimeout(manifest),
          };
          cliCapabilities = answer;
          log("held task capabilities checked", {
            excludeSession: answer.excludeSession,
            activityWait: answer.activityWait,
          });
          if (!answer.activityWait) {
            log("held task notes disabled", { reason: "activity-wait-timeout-unsupported" });
          }
          return answer;
        } catch (error) {
          cliCapabilities = UNSUPPORTED_CAPABILITIES;
          reportError("held task capabilities parse failed", error);
          return UNSUPPORTED_CAPABILITIES;
        }
      })
      .catch((error: unknown) => {
        cliCapabilities = UNSUPPORTED_CAPABILITIES;
        reportError("held task capabilities check failed", error);
        return UNSUPPORTED_CAPABILITIES;
      })
      .finally(() => {
        if (capabilitiesPromise === probe) {
          capabilitiesPromise = undefined;
        }
      });
    capabilitiesPromise = probe;
    return probe;
  };

  const ensureWatcherSupported = async (root: RootState): Promise<boolean> => {
    if (disposed || settingIsOff()) {
      return false;
    }
    const features = await ensureCapabilities(root.directory);
    if (disposed || settingIsOff()) {
      return false;
    }
    if (!features.activityWait) {
      stopAllWatchers(root, "unsupported");
      return false;
    }
    return true;
  };

  function scheduleWatchRetry(root: RootState): void {
    if (root.hasWaitRetryTimer || disposed) {
      return;
    }
    const retryAt = root.waitRetryAt;
    if (retryAt === null) {
      return;
    }
    const delay = Math.max(0, retryAt - now());
    root.hasWaitRetryTimer = true;
    root.waitRetryTimer = setTimer(() => {
      root.hasWaitRetryTimer = false;
      root.waitRetryTimer = undefined;
      void enqueue(async () => {
        if (disposed || settingIsOff() || root.waitRetryAt === null) {
          return;
        }
        if (now() < root.waitRetryAt) {
          scheduleWatchRetry(root);
          return;
        }
        root.waitRetryAt = null;
        await reconcileWatchers(root);
      }).catch(() => undefined);
    }, delay);
  }

  const scheduleRetry = (root: RootState): void => {
    if (root.hasRetryTimer || disposed) {
      return;
    }
    const delay = retryDelayMs(Math.max(root.deliveryFailures, 1));
    root.hasRetryTimer = true;
    root.retryTimer = setTimer(() => {
      root.hasRetryTimer = false;
      root.retryTimer = undefined;
      void enqueue(async () => {
        if (disposed) {
          return;
        }
        if (!canDeliver(root) || pendingHeldTaskNote(root.notes) === undefined) {
          return;
        }
        root.retryAt = null;
        await flushNotes(root);
      }).catch(() => undefined);
    }, delay);
  };

  const flushNotes = async (root: RootState): Promise<boolean> => {
    if (!canDeliver(root)) {
      return false;
    }
    if (root.retryAt !== null && now() < root.retryAt) {
      return false;
    }
    clearRetryTimer(root);
    root.retryAt = null;

    for (;;) {
      if (!canDeliver(root)) {
        return false;
      }
      if (root.notes.pending.length === 0 && root.notes.waiting.length === 0) {
        return true;
      }

      const taken = takeHeldTaskNote(root.notes);
      if (taken.note === undefined) {
        if (taken.state !== root.notes) {
          root.notes = taken.state;
          await persistRoot(root);
        }
        return true;
      }
      if (taken.state !== root.notes) {
        root.notes = taken.state;
        await persistRoot(root);
      }

      const note = taken.note;
      const payload = {
        sessionID: root.rootSessionID,
        id: note.id,
        text: note.text,
        description: "Zinn",
        delivery: "steer" as const,
        resume: setting === "wake",
      };
      log("held task note delivery", payload);

      if (session === undefined) {
        root.deliveryFailures += 1;
        root.retryAt = now() + retryDelayMs(root.deliveryFailures);
        scheduleRetry(root);
        log("held task note delivery failed", {
          root: root.rootSessionID,
          id: note.id,
          error: "no session synthetic call",
        });
        return false;
      }

      try {
        await session.synthetic(payload);
      } catch (error) {
        root.deliveryFailures += 1;
        root.retryAt = now() + retryDelayMs(root.deliveryFailures);
        scheduleRetry(root);
        reportError("held task note delivery failed", error, {
          root: root.rootSessionID,
          id: note.id,
        });
        return false;
      }

      root.deliveryFailures = 0;
      root.retryAt = null;
      clearRetryTimer(root);
      root.notes = ackHeldTaskNote(root.notes, note.id);
      await persistRoot(root);
      log("held task note acknowledged", {
        root: root.rootSessionID,
        id: note.id,
      });
    }
  };

  const retryPending = async (root: RootState): Promise<void> => {
    if (pendingHeldTaskNote(root.notes) === undefined) {
      return;
    }
    if (!canDeliver(root)) {
      return;
    }
    if (!(await ensureWatcherSupported(root))) {
      return;
    }
    if (root.retryAt !== null && now() < root.retryAt) {
      return;
    }
    await flushNotes(root);
  };

  const processWaitLine = (root: RootState, watcher: WatcherState, rawLine: string): void => {
    const line = rawLine.trim();
    if (line.length === 0) {
      return;
    }
    const parsed = parseHeldTaskActivities(line, watcher.key);
    if (parsed.length === 0) {
      return;
    }
    watcher.receivedRows = true;
    const activities: Array<HeldActivity> = chronologicalHeldTaskActivities(parsed);
    root.notes = consumeHeldTaskActivity(root.notes, {
      activities,
      family: root.family,
    });
  };

  const appendStdoutChunk = (root: RootState, watcher: WatcherState, chunk: string): void => {
    let text = chunk;
    if (watcher.droppingLine) {
      const newline = text.indexOf("\n");
      if (newline === -1) {
        return;
      }
      watcher.droppingLine = false;
      text = text.slice(newline + 1);
    }

    const buffer = watcher.stdoutBuffer + text;
    let start = 0;
    for (;;) {
      const newline = buffer.indexOf("\n", start);
      if (newline === -1) {
        break;
      }
      processWaitLine(root, watcher, buffer.slice(start, newline));
      start = newline + 1;
    }
    const rest = buffer.slice(start);
    if (rest.length > MAX_STDOUT_BUFFER_CHARS) {
      watcher.stdoutBuffer = "";
      watcher.droppingLine = true;
    } else {
      watcher.stdoutBuffer = rest;
    }
  };

  const recheckClaim = async (root: RootState, key: string): Promise<ClaimFacts | null> => {
    let raw: string;
    try {
      raw = await run(root.directory, ["task", "view", key, "--json"]);
    } catch (error) {
      reportError("held task claim recheck failed", error, {
        root: root.rootSessionID,
        key,
      });
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch (error) {
      reportError("held task claim recheck parse failed", error, {
        root: root.rootSessionID,
        key,
      });
      return null;
    }
    if (!isRecord(parsed) || Array.isArray(parsed)) {
      return null;
    }
    const claim = parseClaim(parsed["claim"]);
    if (claim === null || !claimHeldBy(claim, root.family, now())) {
      return null;
    }
    return claim;
  };

  const establishWatchCursor = async (
    root: RootState,
    key: string,
    supported: boolean,
  ): Promise<void> => {
    const initial = root.notes.watches[key];
    if (initial === undefined || initial.cursor !== null) {
      return;
    }
    const runList = async (args: Array<string>): Promise<Array<HeldActivity>> => {
      const raw = await run(root.directory, args);
      if (disposed || settingIsOff()) {
        return [];
      }
      return parseHeldTaskActivities(raw, key);
    };

    let newest: HeldActivity | undefined;
    try {
      const listed = await runList(
        heldTaskActivityListArgs({ taskKey: key, limit: "1", supported }),
      );
      newest = chronologicalHeldTaskActivities(listed).at(-1);
    } catch (error) {
      reportError("held task baseline activity read failed", error, {
        root: root.rootSessionID,
        key,
      });
      return;
    }
    if (disposed || settingIsOff() || newest === undefined) {
      return;
    }
    const watch = root.notes.watches[key];
    if (watch === undefined || watch.cursor !== null) {
      return;
    }

    const heldSince = watch.heldSince;
    if (heldSince === null || newest.createdAt < heldSince) {
      root.notes = watchHeldTask(root.notes, key, { cursor: newest.id });
      await persistRoot(root);
      return;
    }

    let rows: Array<HeldActivity>;
    try {
      const raw = await run(
        root.directory,
        heldTaskActivityListArgs({ taskKey: key, since: String(heldSince), supported }),
      );
      rows = parseHeldTaskActivities(raw, key);
    } catch (error) {
      reportError("held task missed activity read failed", error, {
        root: root.rootSessionID,
        key,
      });
      return;
    }
    if (disposed || settingIsOff()) {
      return;
    }
    const current = root.notes.watches[key];
    if (current === undefined || current.cursor !== null) {
      return;
    }

    const ordered = chronologicalHeldTaskActivities(
      rows.filter((row) => row.createdAt >= heldSince),
    );
    if (ordered.length === 0) {
      root.notes = watchHeldTask(root.notes, key, { cursor: newest.id });
      await persistRoot(root);
      return;
    }
    root.waitFailures = 0;
    root.waitRetryAt = null;
    clearWaitRetryTimer(root);
    root.notes = consumeHeldTaskActivity(root.notes, {
      activities: ordered,
      family: root.family,
    });
    await persistRoot(root);
    await flushNotes(root);
  };

  const handleWaitFailure = async (
    root: RootState,
    watcher: WatcherState,
    result: HeldTaskWaitExit,
  ): Promise<void> => {
    if (disposed || settingIsOff()) {
      return;
    }
    const key = watcher.key;
    log("held task watcher recheck", {
      root: root.rootSessionID,
      key,
      code: result.code,
      signal: result.signal,
      error: result.error ?? null,
    });
    const claim = await recheckClaim(root, key);
    if (disposed || settingIsOff()) {
      return;
    }
    if (claim !== null) {
      root.notes = watchHeldTask(root.notes, key, { expiresAt: claim.expiresAt });
      root.waitFailures += 1;
      root.waitRetryAt = now() + retryDelayMs(root.waitFailures);
      scheduleWatchRetry(root);
      log("held task watcher recheck held", {
        root: root.rootSessionID,
        key,
        expiresAt: claim.expiresAt,
        retryAt: root.waitRetryAt,
      });
      await persistRoot(root);
      return;
    }
    log("held task watcher recheck not held", {
      root: root.rootSessionID,
      key,
    });
    root.notes = unwatchHeldTask(root.notes, key);
    if (Object.keys(root.notes.watches).length === 0) {
      root.waitFailures = 0;
      root.waitRetryAt = null;
      clearWaitRetryTimer(root);
    }
    await persistRoot(root);
    await reconcileWatchers(root);
  };

  const handleWaitMatch = async (root: RootState, key: string): Promise<void> => {
    root.waitFailures = 0;
    root.waitRetryAt = null;
    clearWaitRetryTimer(root);
    await persistRoot(root);
    await flushNotes(root);
    if (disposed) {
      return;
    }
    if (root.notes.watches[key] === undefined) {
      return;
    }
    await reconcileWatchers(root);
  };

  const handleWatcherExit = async (
    root: RootState,
    watcher: WatcherState,
    result: HeldTaskWaitExit,
  ): Promise<void> => {
    root.watchers.delete(watcher.key);
    watcher.stopped = true;
    if (!watcher.droppingLine && watcher.stdoutBuffer.trim().length > 0) {
      processWaitLine(root, watcher, watcher.stdoutBuffer);
    }
    watcher.stdoutBuffer = "";
    const stderr = watcher.stderrTail.trim();
    log("held task watcher exit", {
      root: root.rootSessionID,
      key: watcher.key,
      code: result.code,
      signal: result.signal,
      error: result.error ?? null,
      receivedRows: watcher.receivedRows,
      stderr: stderr.length > 1000 ? stderr.slice(-1000) : stderr,
    });
    if (watcher.receivedRows) {
      await handleWaitMatch(root, watcher.key);
      return;
    }
    await handleWaitFailure(root, watcher, result);
  };

  const startWatcher = async (root: RootState, key: string, supported: boolean): Promise<void> => {
    if (root.watchers.has(key)) {
      return;
    }
    const initial = root.notes.watches[key];
    if (initial === undefined) {
      return;
    }
    if (initial.cursor === null) {
      await establishWatchCursor(root, key, supported);
      if (disposed || settingIsOff() || root.watchers.has(key)) {
        return;
      }
    }
    const watch = root.notes.watches[key];
    if (watch === undefined) {
      return;
    }
    const timeout = heldTaskWaitTimeout(watch.expiresAt, now());
    const args = heldTaskActivityWaitArgs({
      taskKey: key,
      excludeSessionId: root.rootSessionID,
      startingAfter: watch.cursor,
      timeout,
      supported,
    });
    const env = zinnChildEnvironment();
    let child: HeldTaskWaitChild;
    try {
      child = spawnWait({ args, cwd: root.directory, env });
    } catch (error) {
      reportError("held task watcher spawn failed", error, {
        root: root.rootSessionID,
        key,
      });
      root.notes = unwatchHeldTask(root.notes, key);
      await persistRoot(root);
      return;
    }

    const watcher: WatcherState = {
      key,
      child,
      stopped: false,
      stdoutBuffer: "",
      droppingLine: false,
      stderrTail: "",
      receivedRows: false,
    };
    root.watchers.set(key, watcher);
    log("held task watcher start", {
      root: root.rootSessionID,
      key,
      args,
      supported,
      timeout,
    });

    child.onStdout((chunk) => {
      if (watcher.stopped || root.watchers.get(key) !== watcher) {
        return;
      }
      void enqueue(async () => {
        if (watcher.stopped || root.watchers.get(key) !== watcher) {
          return;
        }
        appendStdoutChunk(root, watcher, chunk);
      }).catch(() => undefined);
    });
    child.onStderr((chunk) => {
      if (watcher.stopped) {
        return;
      }
      const next = watcher.stderrTail + chunk;
      watcher.stderrTail = next.length > MAX_STDERR_CHARS ? next.slice(-MAX_STDERR_CHARS) : next;
    });
    child.onExit((result) => {
      if (watcher.stopped || root.watchers.get(key) !== watcher) {
        return;
      }
      void enqueue(async () => {
        if (watcher.stopped || root.watchers.get(key) !== watcher) {
          return;
        }
        await handleWatcherExit(root, watcher, result);
      }).catch(() => undefined);
    });
  };

  const reconcileWatchers = async (root: RootState): Promise<void> => {
    if (disposed) {
      return;
    }
    if (settingIsOff()) {
      stopAllWatchers(root, "setting-off");
      return;
    }
    if (cliCapabilities !== undefined && !cliCapabilities.activityWait) {
      stopAllWatchers(root, "unsupported");
      return;
    }

    const keys = Object.keys(root.notes.watches);
    const watched = new Set(keys);
    for (const runningKey of root.watchers.keys()) {
      if (!watched.has(runningKey)) {
        stopWatcher(root, runningKey, "unwatch");
      }
    }

    const active = rootActive(root);
    const eligible = setting === "wake" || active;
    if (!eligible) {
      stopAllWatchers(root, "inactive");
      return;
    }
    if (root.waitRetryAt !== null) {
      if (now() < root.waitRetryAt) {
        return;
      }
      root.waitRetryAt = null;
      clearWaitRetryTimer(root);
    }

    const toStart: Array<string> = [];
    for (const key of keys) {
      if (root.notes.watches[key] === undefined) {
        continue;
      }
      if (!root.watchers.has(key)) {
        toStart.push(key);
      }
    }
    if (toStart.length === 0) {
      return;
    }

    const features = await ensureCapabilities(root.directory);
    if (disposed || settingIsOff()) {
      return;
    }
    if (!features.activityWait) {
      stopAllWatchers(root, "unsupported");
      return;
    }
    for (const key of toStart) {
      if (root.notes.watches[key] === undefined || root.watchers.has(key)) {
        continue;
      }
      if (!(setting === "wake" || rootActive(root))) {
        continue;
      }
      await startWatcher(root, key, features.excludeSession);
    }
  };

  const observeBoardWork = async (observation: BoardObservation): Promise<void> => {
    if (disposed || settingIsOff()) {
      return;
    }
    if (observation.snapshot.error !== "") {
      return;
    }

    let root = roots.get(observation.rootSessionID);
    if (root === undefined) {
      root = {
        rootSessionID: observation.rootSessionID,
        directory: observation.directory,
        family: new Set(observation.family),
        notes: emptyNotesState(),
        loaded: false,
        watchers: new Map(),
        retryAt: null,
        retryTimer: undefined,
        hasRetryTimer: false,
        deliveryFailures: 0,
        waitFailures: 0,
        waitRetryAt: null,
        waitRetryTimer: undefined,
        hasWaitRetryTimer: false,
      };
      roots.set(root.rootSessionID, root);
    } else {
      root.directory = observation.directory;
      root.family = new Set(observation.family);
    }

    await ensureStateLoaded(root);
    if (disposed || settingIsOff()) {
      return;
    }

    const claims = storedClaimFromSnapshot(
      observation.snapshot,
      observation.family,
      observation.timestamp,
    );
    const hasExistingWatches = Object.keys(root.notes.watches).length > 0;
    const hasPending = root.notes.pending.length > 0;
    const wantsWatcher = setting === "wake" || rootActive(root);
    if (wantsWatcher && (claims.size > 0 || hasExistingWatches || hasPending)) {
      if (!(await ensureWatcherSupported(root))) {
        return;
      }
    }
    let notes = root.notes;
    let changed = false;
    const restartKeys = new Set<string>();

    for (const [key, claim] of claims) {
      const existing = notes.watches[key];
      if (existing === undefined) {
        notes = watchHeldTask(notes, key, {
          now: observation.timestamp,
          expiresAt: claim.expiresAt,
        });
        changed = true;
        continue;
      }
      if (existing.expiresAt !== claim.expiresAt) {
        notes = watchHeldTask(notes, key, {
          now: observation.timestamp,
          expiresAt: claim.expiresAt,
        });
        changed = true;
        restartKeys.add(key);
      }
    }

    for (const key of Object.keys(notes.watches)) {
      if (claims.has(key)) {
        continue;
      }
      notes = unwatchHeldTask(notes, key);
      changed = true;
      stopWatcher(root, key, "unwatch");
    }

    root.notes = notes;
    if (Object.keys(root.notes.watches).length === 0) {
      root.waitFailures = 0;
      root.waitRetryAt = null;
      clearWaitRetryTimer(root);
    }
    for (const key of restartKeys) {
      stopWatcher(root, key, "expiry");
    }
    if (changed) {
      await persistRoot(root);
    }
    await reconcileWatchers(root);
    await retryPending(root);
  };

  const promptWork = async (sessionID: string): Promise<void> => {
    activeSessions.add(sessionID);
    if (disposed || settingIsOff()) {
      return;
    }
    for (const root of roots.values()) {
      if (root.rootSessionID !== sessionID && !root.family.has(sessionID)) {
        continue;
      }
      await reconcileWatchers(root);
      await retryPending(root);
    }
  };

  // An idle hook clears only the session it names. A family stays active while another
  // member has an open prompt, and background work left listed by the host does not keep
  // the idle session active because its completion wakes the session with a new prompt.
  const idleWork = async (sessionID: string): Promise<void> => {
    activeSessions.delete(sessionID);
    if (disposed || settingIsOff()) {
      return;
    }
    for (const root of roots.values()) {
      if (root.rootSessionID !== sessionID && !root.family.has(sessionID)) {
        continue;
      }
      await reconcileWatchers(root);
      await retryPending(root);
    }
  };

  const setSettingWork = async (value: HeldTaskNotes): Promise<HeldTaskNotes> => {
    if (disposed) {
      return setting;
    }
    const next = parseHeldTaskNotes(value);
    if (storage !== undefined) {
      try {
        await storage.set(HELD_TASK_NOTES_SETTING_KEY, next);
      } catch (error) {
        reportError("held task notes setting write failed", error);
      }
    }
    setting = next;

    if (next === "off") {
      for (const root of roots.values()) {
        clearRetryTimer(root);
        root.retryAt = null;
        root.deliveryFailures = 0;
        clearWaitRetryTimer(root);
        root.waitRetryAt = null;
        root.waitFailures = 0;
        stopAllWatchers(root, "setting-off");
        root.notes = emptyNotesState();
        if (storage !== undefined) {
          try {
            await storage.remove(heldTaskNotesStateKey(root.rootSessionID));
          } catch (error) {
            reportError("held task notes state clear failed", error, {
              root: root.rootSessionID,
            });
          }
        }
      }
      await clearStoredStates();
      return setting;
    }

    for (const root of roots.values()) {
      await reconcileWatchers(root);
      if (
        root.notes.pending.length > 0 &&
        canDeliver(root) &&
        (await ensureWatcherSupported(root))
      ) {
        clearRetryTimer(root);
        root.retryAt = null;
        await flushNotes(root);
      }
    }
    return setting;
  };

  const optionSetting = (): HeldTaskNotes =>
    parseHeldTaskNotes(
      input.options === undefined ? undefined : input.options[HELD_TASK_NOTES_OPTION],
    );

  const readyPromise = enqueue(async () => {
    if (storage === undefined) {
      setting = optionSetting();
    } else {
      try {
        const stored = await storage.get(HELD_TASK_NOTES_SETTING_KEY);
        setting = stored === undefined ? optionSetting() : parseHeldTaskNotes(stored);
      } catch (error) {
        reportError("held task notes setting read failed", error);
        setting = optionSetting();
      }
    }
    if (settingIsOff()) {
      await clearStoredStates();
    }
  });

  return {
    ready() {
      return readyPromise;
    },
    observeBoard(observation) {
      void enqueue(() => observeBoardWork(observation)).catch(() => undefined);
    },
    prompt(sessionID) {
      void enqueue(() => promptWork(sessionID)).catch(() => undefined);
    },
    idle(sessionID) {
      void enqueue(() => idleWork(sessionID)).catch(() => undefined);
    },
    getSetting() {
      return enqueue(() => setting);
    },
    setSetting(value) {
      return enqueue(() => setSettingWork(value));
    },
    async settle() {
      await readyPromise.catch(() => undefined);
      await tail;
    },
    async dispose() {
      await enqueue(async () => {
        disposed = true;
        for (const root of roots.values()) {
          clearRetryTimer(root);
          clearWaitRetryTimer(root);
          stopAllWatchers(root, "dispose");
        }
      }).catch(() => undefined);
      await tail;
    },
  };
}
