import type { SessionActivity, SessionActivityEvent } from "./rpc.ts";

import { asFiniteNumber, asString, errorText, isRecord } from "./parse.ts";
import { BOARD_TTL_MS } from "./rpc.ts";
import { resolveZinn, runZinn } from "./snapshot.ts";

/** Rows fetched per filter. Non-task rows are dropped and the merged events are capped here. */
export const ACTIVITY_LIMIT = 40;

/** The two places the CLI records one conversation's writes. */
export type ActivityFilter = "session" | "thread";

/**
 * The CLI records an explicit `ZINN_SESSION_ID` as the session and `OPENCODE_SESSION_ID`
 * as a thread, so one conversation's writes can land under either. Merge both reads by
 * event ID, newest first, and keep the limit.
 */
export const mergeActivityEvents = (
  sessionEvents: ReadonlyArray<SessionActivityEvent>,
  threadEvents: ReadonlyArray<SessionActivityEvent>,
): Array<SessionActivityEvent> => {
  const byId = new Map<string, SessionActivityEvent>();
  for (const event of sessionEvents) {
    byId.set(event.id, event);
  }
  for (const event of threadEvents) {
    byId.set(event.id, event);
  }
  return [...byId.values()].sort((left, right) => right.at - left.at).slice(0, ACTIVITY_LIMIT);
};

/**
 * One page of `activity list` for a conversation. A row's `task_key` is the key the
 * CLI resolved for its task, and `changes` is the row's recorded payload.
 */
export const parseActivity = (raw: string): Array<SessionActivityEvent> => {
  const start = raw.indexOf("[");
  if (start < 0) {
    throw new Error("zinn activity list returned no JSON");
  }

  const rows = JSON.parse(raw.slice(start)) as Array<unknown>;

  const events: Array<SessionActivityEvent> = [];
  for (const row of rows) {
    if (!isRecord(row) || asString(row["entity_type"]) !== "task") {
      continue;
    }

    const id = asString(row["id"]);
    const at = asFiniteNumber(row["created_at"]);
    const action = asString(row["action"]);
    const entityId = asString(row["entity_id"]);
    if (id === undefined || at === null || action === undefined || entityId === undefined) {
      continue;
    }

    events.push({
      id,
      at,
      action,
      entityId,
      taskKey: asString(row["task_key"]) ?? null,
      changes: isRecord(row["changes"])
        ? (row["changes"] as SessionActivityEvent["changes"])
        : null,
    });
  }

  return events;
};

export type ActivityReader = {
  read(directory: string, session: string, force?: boolean): Promise<SessionActivity>;
};

export type ActivityReaderOptions = {
  /** Returns the merged events for one conversation. */
  readActivity?: (directory: string, session: string) => Promise<Array<SessionActivityEvent>>;
  now?: () => number;
};

type CacheEntry = {
  value: SessionActivity | undefined;
  /** The last successful answer, kept when a later read fails. */
  good: SessionActivity | undefined;
  storedAt: number;
  inflight: Promise<SessionActivity> | undefined;
};

const EMPTY_ANSWER: SessionActivity = { events: [], readAt: 0, error: "" };

const readActivityWithCli = async (
  directory: string,
  session: string,
): Promise<Array<SessionActivityEvent>> => {
  const readFilter = (filter: ActivityFilter): Promise<Array<SessionActivityEvent>> =>
    runZinn(
      resolveZinn(),
      [
        "activity",
        "list",
        filter === "session" ? "--session" : "--thread",
        session,
        "--limit",
        String(ACTIVITY_LIMIT),
        "--json",
      ],
      directory,
    ).then(parseActivity);

  const [bySession, byThread] = await Promise.all([readFilter("session"), readFilter("thread")]);
  return mergeActivityEvents(bySession, byThread);
};

/** One reader for every session. Entries are keyed by directory and session, never by directory alone. */
export function createActivityReader(options: ActivityReaderOptions = {}): ActivityReader {
  const readActivity = options.readActivity ?? readActivityWithCli;
  const now = options.now ?? (() => Date.now());
  const entries = new Map<string, CacheEntry>();

  const entryFor = (key: string): CacheEntry => {
    let entry = entries.get(key);
    if (!entry) {
      entry = { value: undefined, good: undefined, storedAt: 0, inflight: undefined };
      entries.set(key, entry);
    }
    return entry;
  };

  const failed = (entry: CacheEntry, error: string): SessionActivity => ({
    events: entry.good?.events ?? [],
    readAt: entry.good?.readAt ?? 0,
    error,
  });

  const read = async (
    directory: string,
    session: string,
    entry: CacheEntry,
  ): Promise<SessionActivity> => {
    try {
      const events = await readActivity(directory, session);
      const readAt = now();
      const value: SessionActivity = { events, readAt, error: "" };
      entry.value = value;
      entry.good = value;
      entry.storedAt = readAt;
      return value;
    } catch (error) {
      const value = failed(entry, errorText(error));
      entry.value = value;
      entry.storedAt = now();
      return value;
    }
  };

  const start = (
    directory: string,
    session: string,
    entry: CacheEntry,
  ): Promise<SessionActivity> => {
    const run = read(directory, session, entry).finally(() => {
      if (entry.inflight === run) {
        entry.inflight = undefined;
      }
    });
    entry.inflight = run;
    return run;
  };

  const readSession = (
    directory: string,
    session: string,
    force = false,
  ): Promise<SessionActivity> => {
    const entry = entryFor(`${directory}\n${session}`);
    const fresh = entry.value !== undefined && now() - entry.storedAt <= BOARD_TTL_MS;

    if (!force && fresh) {
      return Promise.resolve(entry.value as SessionActivity);
    }
    if (!force && entry.inflight) {
      return entry.inflight;
    }
    if (force) {
      // Wait for the current read, then start a new one, so two forced reads cannot cache an older answer last.
      const previous = entry.inflight ?? Promise.resolve(EMPTY_ANSWER);
      const run = previous.catch(() => EMPTY_ANSWER).then(() => start(directory, session, entry));
      entry.inflight = run;
      return run;
    }
    return start(directory, session, entry);
  };

  return { read: readSession };
}
