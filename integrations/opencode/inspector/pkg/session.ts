import type { Ctx, Loaded } from "./types.ts";

import { isRecord, runZinn } from "./data.ts";

// Activity older than this does not mark a task as this session's current work.
export const ACTIVITY_MARK_TTL_MS = 10 * 60_000;
// Longest a probe round can wait when no zinn command or forced read starts one.
export const PROBE_RECHECK_MS = 10 * 60_000;

export function isRecentActivity(at: number | null, now = Date.now()): boolean {
  return at !== null && now - at <= ACTIVITY_MARK_TTL_MS;
}

// A plain board read is not an event: probe only for a forced read, a zinn command, or the window.
export function shouldProbe(input: {
  force: boolean;
  zinnCommands: number;
  lastProbeZinn: number;
  msSinceProbe: number;
}): boolean {
  if (input.force) {
    return true;
  }
  if (input.zinnCommands !== input.lastProbeZinn) {
    return true;
  }
  return input.msSinceProbe >= PROBE_RECHECK_MS;
}

// One read per round: the mark window's activity, matched to keys and sessions here.
export async function readActivityMarks(
  sessions: ReadonlyArray<string>,
  keys: ReadonlyArray<string>,
  now = Date.now(),
): Promise<Loaded<Map<string, number>>> {
  const result = await runZinn([
    "activity",
    "list",
    "--since",
    String(now - ACTIVITY_MARK_TTL_MS),
    "--json",
  ]);
  if (!result.ok) {
    return result;
  }

  let data: unknown;
  try {
    data = JSON.parse(result.value);
  } catch {
    return { ok: false, error: "zinn activity list returned invalid JSON" };
  }
  if (!Array.isArray(data)) {
    return { ok: false, error: "zinn activity list did not return a list" };
  }

  // The CLI records keys with an uppercase project part, as --task resolves them.
  const keysByRecorded = new Map(keys.map((key) => [key.toUpperCase(), key]));
  const family = new Set(sessions);
  const isFamily = (id: unknown) => typeof id === "string" && family.has(id);
  const marks = new Map<string, number>();
  for (const row of data) {
    if (!isRecord(row)) {
      continue;
    }
    const taskKey = row["task_key"];
    const key = typeof taskKey === "string" ? keysByRecorded.get(taskKey) : undefined;
    const createdAt = row["created_at"];
    const byFamily = isFamily(row["actor_session_id"]) || isFamily(row["actor_thread_id"]);
    if (key === undefined || typeof createdAt !== "number" || !byFamily) {
      continue;
    }
    const newest = marks.get(key);
    if (newest === undefined || createdAt > newest) {
      marks.set(key, createdAt);
    }
  }

  return { ok: true, value: marks };
}

// Whether a key that is missing from the board was deleted from the store.
export async function readDeletedKey(key: string): Promise<Loaded<boolean>> {
  const result = await runZinn([
    "activity",
    "list",
    "--task",
    key,
    "--show-deleted",
    "--action",
    "delete",
    "--json",
  ]);
  if (!result.ok) {
    return result;
  }

  let data: unknown;
  try {
    data = JSON.parse(result.value);
  } catch {
    return { ok: false, error: "zinn activity list returned invalid JSON" };
  }
  if (!Array.isArray(data)) {
    return { ok: false, error: "zinn activity list did not return a list" };
  }

  const target = key.toUpperCase();
  for (const row of data) {
    if (!isRecord(row)) {
      continue;
    }
    const taskKey = row["task_key"];
    const changes = isRecord(row["changes"]) ? row["changes"] : undefined;
    const changeKey = changes?.["key"];
    const matchesTask = typeof taskKey === "string" && taskKey.toUpperCase() === target;
    const matchesChange = typeof changeKey === "string" && changeKey.toUpperCase() === target;
    if (
      row["entity_type"] === "task" &&
      row["action"] === "delete" &&
      matchesTask &&
      matchesChange
    ) {
      return { ok: true, value: true };
    }
  }

  return { ok: true, value: false };
}

// Child-session writes belong to the same chat family.
export function probeSessions(ctx: Ctx, sessionID: string): Array<string> {
  const ids = new Set<string>();
  if (sessionID !== "") {
    ids.add(sessionID);
  }

  try {
    const root = ctx.data.session.root(sessionID);
    if (typeof root === "string" && root !== "") {
      ids.add(root);
    }
  } catch {}

  try {
    const family = ctx.data.session.family(sessionID);
    if (Array.isArray(family)) {
      for (const id of family) {
        if (typeof id === "string" && id !== "") {
          ids.add(id);
        }
      }
    }
  } catch {}

  return [...ids];
}

export function sessionTab(ctx: Ctx, sessionID: string) {
  const tabs: Ctx["ui"]["tabs"] | undefined = ctx.ui.tabs;
  if (tabs === undefined) {
    return undefined;
  }

  if (typeof tabs.enabled !== "function" || typeof tabs.list !== "function") {
    return undefined;
  }

  if (!tabs.enabled()) {
    return undefined;
  }

  const list = tabs.list();
  if (!Array.isArray(list)) {
    return undefined;
  }

  return list.find((candidate) => candidate.sessionID === sessionID);
}
export function sessionWaiting(ctx: Ctx, sessionID: string): boolean {
  const permissions = ctx.data.session.permission?.list(sessionID);
  if ((permissions?.length ?? 0) > 0) {
    return true;
  }

  const forms = ctx.data.session.form?.list(sessionID);
  return (forms?.length ?? 0) > 0;
}
export function sessionRunning(ctx: Ctx, sessionID: string): boolean {
  const tab = sessionTab(ctx, sessionID);
  if (tab !== undefined) {
    return tab.busy;
  }

  if (sessionWaiting(ctx, sessionID)) {
    return false;
  }

  const status: unknown = ctx.data.session.status?.(sessionID);
  const type = isRecord(status) ? status["type"] : status;
  return type === "running" || type === "busy";
}
