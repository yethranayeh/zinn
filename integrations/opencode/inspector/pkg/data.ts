import type { BoardWrite, BoardWriteResult } from "./board-write.ts";
import type { ColumnsRead } from "./columns-reader.ts";
import type { Ctx, Loaded, TaskDetail, TaskSummary } from "./types.ts";

import { appendFileSync } from "node:fs";
import { createSignal } from "solid-js";

import packageJson from "../package.json" with { type: "json" };
import { parseTaskDetail } from "./detail-parse.ts";
import {
  asString,
  errorJson,
  errorText,
  isRecord,
  zinnErrorChangedFields,
  zinnErrorCode,
  zinnErrorMessage,
  zinnErrorReason,
} from "./parse.ts";
import { retryRpcUnavailable } from "./rpc-retry.ts";

export {
  asFiniteNumber,
  asString,
  asStringArray,
  errorText,
  isRecord,
  parseClaim,
} from "./parse.ts";
export {
  zinnErrorChangedFields,
  zinnErrorCode,
  zinnErrorMessage,
  zinnErrorReason,
} from "./parse.ts";
export { parseComments, parseRelations, parseTaskDetail } from "./detail-parse.ts";

type BunProc = Bun.Subprocess<"ignore", "pipe", "pipe">;
/** Child environment overrides. A null removes the variable from the child. */
export type ChildEnvironment = Record<string, string | null>;

const INSPECTOR_CLIENT = `zinn-opencode:inspector/${packageJson.version}`;

export function log(_ctx: Ctx, message: string, extra?: Record<string, unknown>): void {
  const path = process.env.ZINN_INSPECTOR_LOG;
  if (!path) {
    return;
  }
  try {
    const line = `${new Date().toISOString()} ${message}${extra ? ` ${JSON.stringify(extra)}` : ""}\n`;
    appendFileSync(path, line);
  } catch {}
}
export const CLI_READ_TIMEOUT_MS = 15_000;
/**
 * The child's environment: the inherited one, the overrides on top, and null removing a variable.
 * ZINN_CLIENT is set by `runZinn`, so an inherited value cannot win.
 */
export function buildChildEnvironment(
  inherited: Record<string, string | undefined>,
  overrides: ChildEnvironment,
): Record<string, string> {
  const child: Record<string, string> = {};
  for (const [name, value] of Object.entries(inherited)) {
    if (value !== undefined) {
      child[name] = value;
    }
  }
  for (const [name, value] of Object.entries(overrides)) {
    if (value === null) {
      delete child[name];
      continue;
    }
    child[name] = value;
  }
  return child;
}
export async function runZinn(
  args: Array<string>,
  timeoutMs = CLI_READ_TIMEOUT_MS,
  environment: ChildEnvironment = {},
): Promise<Loaded<string>> {
  const cmd = ["zinn", ...args];
  const inheritedClient = process.env["ZINN_CLIENT"]?.trim() ?? "";
  const client =
    inheritedClient.length === 0 ? INSPECTOR_CLIENT : `${inheritedClient} ${INSPECTOR_CLIENT}`;
  const env = buildChildEnvironment(process.env, { ...environment, ZINN_CLIENT: client });
  let proc: BunProc;

  try {
    proc = Bun.spawn(cmd, {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      env,
      windowsHide: true,
    });
  } catch (error) {
    return { ok: false, error: `cannot run zinn: ${errorText(error)}` };
  }

  let timedOut = false;
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) {
      return;
    }
    timedOut = true;
    try {
      proc.kill();
    } catch {}
  }, timeoutMs);

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    settled = true;
    if (timedOut) {
      return { ok: false, error: `zinn read timed out after ${timeoutMs} ms` };
    }
    if (exitCode !== 0) {
      return {
        ok: false,
        error: zinnErrorMessage(stderr) ?? `zinn exited with code ${exitCode}`,
        code: zinnErrorCode(stderr),
        reason: zinnErrorReason(stderr),
        changedFields: zinnErrorChangedFields(stderr),
      };
    }
    return { ok: true, value: stdout };
  } catch (error) {
    settled = true;
    if (timedOut) {
      return { ok: false, error: `zinn read timed out after ${timeoutMs} ms` };
    }
    return { ok: false, error: `zinn read failed: ${errorText(error)}` };
  } finally {
    clearTimeout(timer);
  }
}
export const LABEL_HEX = {
  red: "#cd3131",
  green: "#0dbc79",
  yellow: "#e5e510",
  blue: "#2472c8",
  magenta: "#bc3fbc",
  cyan: "#11a8cd",
  white: "#e5e5e5",
  gray: "#666666",
};
export type LabelColor = string | null;
export type LabelColors = ReadonlyMap<string, LabelColor>;
export const CONTEXT_SEPARATOR = " | ";
export const LABEL_SEPARATOR = ", ";
export const [labelColors, setLabelColors] = createSignal<LabelColors>(new Map());
export function parseLabelColors(raw: string): LabelColors {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return new Map();
  }
  if (!Array.isArray(data)) {
    return new Map();
  }
  const out = new Map<string, LabelColor>();
  for (const item of data) {
    if (!isRecord(item)) {
      continue;
    }
    const name = asString(item["name"]);
    if (!name) {
      continue;
    }
    out.set(
      name,
      (LABEL_HEX as Record<string, string | undefined>)[asString(item["color"]) ?? ""] ?? null,
    );
  }
  return out;
}
export type BoardRead = {
  map: Map<string, TaskSummary> | undefined;
  readAt: number;
  error: string;
};
/** The session's directory, then this plugin's, then the default location. */
export function sessionDirectory(ctx: Ctx, sessionID: string): string {
  return (
    ctx.data.session.get(sessionID)?.location.directory ??
    ctx.location?.directory ??
    ctx.data.location.default().directory
  );
}
export async function loadKeyMap(ctx: Ctx, sessionID: string, force = false): Promise<BoardRead> {
  void loadLabelColors();
  void loadProjectKeys(force);
  const directory = sessionDirectory(ctx, sessionID);
  if (!directory) {
    return { map: undefined, readAt: 0, error: "no Zinn directory for this session" };
  }
  try {
    // Loaded here so modules that only use local CLI reads need no RPC peer at import time.
    const { ZinnSnapshot, taskMap } = await import("./rpc.js");
    const board = ctx.client.rpc(ZinnSnapshot);
    const snapshot = await retryRpcUnavailable(() => board.snapshot({ directory, force }));
    if (snapshot.readAt > 0) {
      return {
        map: taskMap(snapshot.tasks),
        readAt: snapshot.readAt,
        error: snapshot.error,
      };
    }
    return { map: undefined, readAt: 0, error: snapshot.error || "no board snapshot" };
  } catch (error) {
    log(ctx, "board read failed", { directory, error: errorJson(error) });
    return { map: undefined, readAt: 0, error: errorText(error) };
  }
}
export const LABEL_TTL_MS = 5 * 60 * 1000;
export let labelColorsCache: Promise<void> | undefined;
export let labelColorsAt = 0;
export let labelColorsInflight = false;
export function loadLabelColors(force = false): Promise<void> {
  if (labelColorsInflight && labelColorsCache !== undefined) {
    return labelColorsCache;
  }
  if (
    !force &&
    labelColorsCache !== undefined &&
    labelColorsAt !== 0 &&
    Date.now() - labelColorsAt <= LABEL_TTL_MS
  ) {
    return labelColorsCache;
  }
  labelColorsInflight = true;
  const pending = runZinn(["label", "list", "--json"])
    .then((result) => {
      if (result.ok) {
        setLabelColors(parseLabelColors(result.value));
        labelColorsAt = Date.now();
      }
    })
    .finally(() => {
      labelColorsInflight = false;
    });
  labelColorsCache = pending;
  return pending;
}
export type ProjectKeys = ReadonlySet<string>;
export const [projectKeys, setProjectKeys] = createSignal<ProjectKeys>(new Set());
export function parseProjectKeys(raw: string): ProjectKeys {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return new Set();
  }
  if (!Array.isArray(data)) {
    return new Set();
  }
  const out = new Set<string>();
  for (const item of data) {
    if (!isRecord(item)) {
      continue;
    }
    const key = asString(item["key"]);
    if (!key) {
      continue;
    }
    out.add(key.toUpperCase());
  }
  return out;
}
export const PROJECT_TTL_MS = 5 * 60 * 1000;
export let projectKeysCache: Promise<void> | undefined;
export let projectKeysAt = 0;
export let projectKeysInflight = false;
export function loadProjectKeys(force = false): Promise<void> {
  if (projectKeysInflight && projectKeysCache !== undefined) {
    return projectKeysCache;
  }
  if (
    !force &&
    projectKeysCache !== undefined &&
    projectKeysAt !== 0 &&
    Date.now() - projectKeysAt <= PROJECT_TTL_MS
  ) {
    return projectKeysCache;
  }
  projectKeysInflight = true;
  const pending = runZinn(["project", "list", "--json"])
    .then((result) => {
      if (result.ok) {
        setProjectKeys(parseProjectKeys(result.value));
        projectKeysAt = Date.now();
      }
    })
    .finally(() => {
      projectKeysInflight = false;
    });
  projectKeysCache = pending;
  return pending;
}
export function refreshKeyMap(
  ctx: Ctx,
  sessionID: string,
  forceLabels = false,
  force = false,
): Promise<BoardRead> {
  void loadLabelColors(forceLabels);
  return loadKeyMap(ctx, sessionID, force);
}
export function shouldReadBoard(input: {
  force: boolean;
  zinnTotal: number;
  lastReadZinn: number;
  msSinceRead: number;
  ttl: number;
}): boolean {
  if (input.force) {
    return true;
  }
  if (input.zinnTotal !== input.lastReadZinn) {
    return true;
  }
  return input.msSinceRead > input.ttl;
}
export const flaggedUnknown = new Map<string, Set<string>>();
export function flaggedFor(sessionID: string): Set<string> {
  let set = flaggedUnknown.get(sessionID);
  if (!set) {
    set = new Set<string>();
    flaggedUnknown.set(sessionID, set);
  }
  return set;
}
/** The session's directory, falling back to this plugin's and then the default location. */
function directoryFor(ctx: Ctx, sessionID: string | undefined): string {
  if (sessionID !== undefined) {
    const directory = ctx.data.session.get(sessionID)?.location.directory;
    if (directory) {
      return directory;
    }
  }
  return ctx.location?.directory ?? ctx.data.location.default().directory;
}

/** One project's columns for a task key, read when a move action opens. */
export async function loadColumns(
  ctx: Ctx,
  sessionID: string | undefined,
  key: string,
): Promise<ColumnsRead> {
  const directory = directoryFor(ctx, sessionID);
  if (!directory) {
    return { kind: "error", error: "no Zinn directory for this session", columns: [] };
  }
  try {
    const { ZinnSnapshot } = await import("./rpc.js");
    const board = ctx.client.rpc(ZinnSnapshot);
    const read = await retryRpcUnavailable(() => board.columns({ directory, key }));
    if (read.kind === "ready") {
      return { kind: "ready", error: read.error, columns: [...read.columns] };
    }
    return { kind: "error", error: read.error, columns: [...read.columns] };
  } catch (error) {
    log(ctx, "columns read failed", { directory, key, error: errorJson(error) });
    return { kind: "error", error: errorText(error), columns: [] };
  }
}

/** Runs one board write through the plugin server, reporting whether it took. */
export async function writeTask(
  ctx: Ctx,
  sessionID: string | undefined,
  write: BoardWrite,
): Promise<BoardWriteResult> {
  const directory = directoryFor(ctx, sessionID);
  if (!directory) {
    return { kind: "failed", error: "no Zinn directory for this session" };
  }
  try {
    const { ZinnSnapshot } = await import("./rpc.js");
    const board = ctx.client.rpc(ZinnSnapshot);
    const call = () => {
      if (write.kind === "move") {
        return board.move({ directory, key: write.key, from: write.from, to: write.to });
      }
      if (write.kind === "archive") {
        return board.archive({ directory, key: write.key });
      }
      return board.edit({
        directory,
        key: write.key,
        ...(write.title === undefined ? {} : { title: write.title }),
        ...(write.description === undefined ? {} : { description: write.description }),
        ...(write.priority === undefined ? {} : { priority: write.priority }),
      });
    };
    return await retryRpcUnavailable(call);
  } catch (error) {
    log(ctx, "board write failed", { directory, key: write.key, error: errorJson(error) });
    return { kind: "failed", error: errorText(error) };
  }
}

export function loadDetail(key: string): Promise<Loaded<TaskDetail>> {
  return runZinn(["task", "view", key, "--json"]).then((result) => {
    if (!result.ok) {
      return result;
    }
    return parseTaskDetail(result.value);
  });
}
