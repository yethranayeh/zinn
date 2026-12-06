import type { Ctx, Loaded, Relation, TaskComment, TaskDetail, TaskSummary } from "./types.ts";

import { appendFileSync } from "node:fs";
import { createSignal } from "solid-js";
import packageJson from "../package.json" with { type: "json" };

import {
  asFiniteNumber,
  asString,
  asStringArray,
  errorText,
  isRecord,
  parseClaim,
} from "./parse.ts";

export {
  asFiniteNumber,
  asString,
  asStringArray,
  errorText,
  isRecord,
  parseClaim,
} from "./parse.ts";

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
export function zinnErrorCode(stderr: string): string | undefined {
  const trimmed = stderr.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const body = isRecord(parsed) ? parsed["error"] : undefined;
    return isRecord(body) ? asString(body["code"]) : undefined;
  } catch {
    return undefined;
  }
}
export function zinnErrorReason(stderr: string): string | undefined {
  const trimmed = stderr.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const body = isRecord(parsed) ? parsed["error"] : undefined;
    const details = isRecord(body) ? body["details"] : undefined;
    return isRecord(details) ? asString(details["reason"]) : undefined;
  } catch {
    return undefined;
  }
}
export function zinnErrorMessage(stderr: string): string | undefined {
  const trimmed = stderr.trim();
  if (!trimmed) {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed)) {
      const body = parsed["error"];
      if (isRecord(body)) {
        const message = asString(body["message"]);
        if (message) {
          return message;
        }
      }
    }
  } catch {
    return trimmed.split("\n")[0];
  }
  return trimmed.split("\n")[0];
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
  args: string[],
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
export function parseRelations(value: unknown): Relation[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const out: Relation[] = [];

  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const task = item["task"];
    if (!isRecord(task)) {
      continue;
    }
    const key = asString(task["key"]);
    if (!key) {
      continue;
    }
    out.push({
      type: asString(item["type"]) ?? "related",
      direction: asString(item["direction"]) ?? null,
      task: {
        key,
        title: asString(task["title"]) ?? "",
        status: asString(task["status"]) ?? "",
        column: asString(task["column"]) ?? "",
      },
    });
  }
  return out;
}
export function parseComments(value: unknown): TaskComment[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: TaskComment[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const key = asString(item["key"]);
    const text = asString(item["text"]);
    if (key === undefined || text === undefined) {
      continue;
    }
    out.push({ key, text, createdAt: asFiniteNumber(item["created_at"]) });
  }
  return out;
}
export function parseTaskDetail(raw: string): Loaded<TaskDetail> {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    return { ok: false, error: `bad zinn json: ${errorText(error)}` };
  }

  if (!isRecord(data)) {
    return { ok: false, error: "unexpected zinn task view shape" };
  }

  const key = asString(data["key"]);
  const title = asString(data["title"]);
  if (!key || !title) {
    return { ok: false, error: "zinn task view had no key/title" };
  }

  const claim = data["claim"];
  const holderName = isRecord(claim) ? asString(claim["actor_name"]) : undefined;
  return {
    ok: true,
    value: {
      key,
      title,
      status: asString(data["status"]) ?? "",
      column: asString(data["column"]) ?? "",
      // The CLI shows an empty stored priority like a missing one.
      priority: asString(data["priority"]) || null,
      dueAt: asFiniteNumber(data["due_at"]),
      labels: asStringArray(data["labels"]),
      claim: parseClaim(claim),
      claimHolder:
        holderName === undefined
          ? null
          : {
              name: holderName,
              kind: isRecord(claim) ? (asString(claim["actor_kind"]) ?? null) : null,
            },
      relations: parseRelations(data["relations"]),
      comments: parseComments(data["comments"]),
      description: asString(data["description"]) ?? "",
      createdAt: asFiniteNumber(data["created_at"]),
      updatedAt: asFiniteNumber(data["updated_at"]),
    },
  };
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
  const directory = sessionDirectory(ctx, sessionID);
  if (!directory) {
    return { map: undefined, readAt: 0, error: "no Zinn directory for this session" };
  }
  try {
    // Loaded here so modules that only use local CLI reads need no RPC peer at import time.
    const { ZinnSnapshot, taskMap } = await import("./rpc.js");
    const snapshot = await ctx.client.rpc(ZinnSnapshot).snapshot({ directory, force });
    if (snapshot.readAt > 0) {
      return {
        map: taskMap(snapshot.tasks),
        readAt: snapshot.readAt,
        error: snapshot.error,
      };
    }
    return { map: undefined, readAt: 0, error: snapshot.error || "no board snapshot" };
  } catch (error) {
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
export function loadDetail(key: string): Promise<Loaded<TaskDetail>> {
  return runZinn(["task", "view", key, "--json"]).then((result) => {
    if (!result.ok) {
      return result;
    }
    return parseTaskDetail(result.value);
  });
}
