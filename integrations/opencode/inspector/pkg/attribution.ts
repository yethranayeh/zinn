import type { Snapshot } from "./rpc.ts";
import type { Board, Observation, ObservedSource, SessionKeyView } from "./sidecar.ts";
import type { SnapshotReader } from "./snapshot.ts";

import { join } from "node:path";

import { errorText, isRecord } from "./parse.ts";
import {
  claimHeldBy,
  defaultSessionDirectory,
  explicitKeys,
  mergeSidecar,
  proseKeys,
  readSidecarFile,
  sessionKeysOf,
  setSidecarPin,
  sidecarFileName,
  toolObservations,
  withoutStaleClaims,
  writeSidecarFile,
  zinnInvocations,
} from "./sidecar.ts";

/** The session fields the writer reads. */
export type AttributionSessionInfo = {
  parentID?: string;
  title?: string;
  location?: { directory?: string };
};

/** The narrow slice of the host session API the writer needs. */
export type AttributionSession = {
  get(input: { sessionID: string }): Promise<AttributionSessionInfo>;
  list(input: { parentID?: string; limit?: number }): Promise<{
    data: ReadonlyArray<{ id: string }>;
  }>;
};

export type BoardObservation = {
  sessionID: string;
  rootSessionID: string;
  family: ReadonlySet<string>;
  directory: string;
  snapshot: Snapshot;
  timestamp: number;
};

export type AttributionDeps = {
  reader: Pick<SnapshotReader, "snapshot">;
  session: AttributionSession;
  directory: string;
  sessionDir?: string;
  promptKeys?: boolean;
  now?: () => number;
  log?: (message: string, fields?: Record<string, unknown>) => void;
  observeBoard?: (observation: BoardObservation) => void;
};

export type Attribution = {
  prompt(sessionID: string, text: string): void;
  title(sessionID: string, title: string): void;
  tool(sessionID: string, tool: string, input: unknown): void;
  pin(sessionID: string, key: string, pinned: boolean): Promise<SessionKeyView>;
  idle(): Promise<void>;
};

/** A pending observation without its time, which the run stamps. */
type PendingObservation = {
  key: string;
  source: ObservedSource;
};

const FAMILY_TTL_MS = 15_000;
const FAMILY_LIMIT = 16;
const FAMILY_DEPTH = 4;
const FAMILY_LIST_LIMIT = 100;

/**
 * Writes one sidecar per session from prompt, title and tool events.
 * Work is queued per session so the host hook returns immediately.
 */
export function createAttribution(deps: AttributionDeps): Attribution {
  const now = deps.now ?? (() => Date.now());
  const sessionDir = deps.sessionDir ?? defaultSessionDirectory();
  const promptKeys = deps.promptKeys === true;
  const queues = new Map<string, Promise<void>>();
  const familyCache = new Map<string, { at: number; family: Set<string>; rootSessionID: string }>();

  const report = (message: string, fields: Record<string, unknown>): void => {
    try {
      deps.log?.(message, fields);
    } catch {
      // A logging failure must not fail the hook.
    }
  };

  const getInfo = async (sessionID: string): Promise<AttributionSessionInfo | null> => {
    try {
      const info = await deps.session.get({ sessionID });
      return info ?? null;
    } catch (error) {
      report("session lookup failed", { sessionID, error: errorText(error) });
      return null;
    }
  };

  const resolveDirectory = (info: AttributionSessionInfo | null): string => {
    const located = info?.location?.directory;
    if (typeof located === "string" && located !== "") {
      return located;
    }
    if (deps.directory !== "") {
      return deps.directory;
    }
    return process.cwd();
  };

  const buildFamily = async (
    sessionID: string,
    startInfo: AttributionSessionInfo | null,
  ): Promise<{ family: Set<string>; rootSessionID: string }> => {
    const ids = new Set<string>([sessionID]);
    let root = sessionID;
    let info = startInfo;

    // A failed first lookup leaves only the session itself.
    if (info === null) {
      return { family: ids, rootSessionID: root };
    }

    let current = sessionID;
    let depth = 0;
    while (depth < FAMILY_DEPTH) {
      const parent = typeof info?.parentID === "string" ? info.parentID : "";
      if (parent === "" || parent === current || ids.has(parent) || ids.size >= FAMILY_LIMIT) {
        break;
      }
      ids.add(parent);
      root = parent;
      current = parent;
      depth += 1;
      info = await getInfo(parent);
      if (info === null) {
        break;
      }
    }

    const queue: Array<{ id: string; depth: number }> = [{ id: root, depth: 0 }];
    const visited = new Set<string>(ids);
    let cursor = 0;
    while (cursor < queue.length) {
      const node = queue[cursor]!;
      cursor += 1;
      if (node.depth >= FAMILY_DEPTH) {
        continue;
      }

      let children: ReadonlyArray<{ id: string }> = [];
      try {
        const listed = await deps.session.list({ parentID: node.id, limit: FAMILY_LIST_LIMIT });
        children = Array.isArray(listed?.data) ? listed.data : [];
      } catch (error) {
        report("session list failed", { sessionID: node.id, error: errorText(error) });
        continue;
      }

      for (const child of children) {
        const id = typeof child?.id === "string" ? child.id : "";
        if (id === "" || visited.has(id)) {
          continue;
        }
        visited.add(id);
        if (ids.size >= FAMILY_LIMIT) {
          return { family: ids, rootSessionID: root };
        }
        ids.add(id);
        queue.push({ id, depth: node.depth + 1 });
      }
    }

    return { family: ids, rootSessionID: root };
  };

  const familyFor = async (
    sessionID: string,
    info: AttributionSessionInfo | null,
    timestamp: number,
  ): Promise<{ family: ReadonlySet<string>; rootSessionID: string }> => {
    const cached = familyCache.get(sessionID);
    if (cached !== undefined && timestamp - cached.at <= FAMILY_TTL_MS) {
      return { family: cached.family, rootSessionID: cached.rootSessionID };
    }
    const built = await buildFamily(sessionID, info);
    familyCache.set(sessionID, { at: timestamp, ...built });
    return built;
  };

  const run = async (
    sessionID: string,
    pending: ReadonlyArray<PendingObservation>,
    force: boolean,
  ): Promise<void> => {
    const timestamp = now();
    const at = new Date(timestamp).toISOString();
    const info = await getInfo(sessionID);
    const directory = resolveDirectory(info);

    const observations: Array<Observation> = pending.map((observation) => ({
      key: observation.key,
      source: observation.source,
      at,
    }));

    const storedTitle = typeof info?.title === "string" ? info.title : "";
    for (const key of proseKeys(storedTitle)) {
      observations.push({ key, source: "title", at });
    }

    const { family, rootSessionID } = await familyFor(sessionID, info, timestamp);
    const snapshot = await deps.reader.snapshot(directory, force);

    let board: Board | null = null;
    const liveClaimKeys = new Set<string>();
    if (snapshot.error === "") {
      const readable = new Map<
        string,
        { column: string; status: string; columnCategory: string | null }
      >();
      for (const task of snapshot.tasks) {
        readable.set(task.key, {
          column: task.column,
          status: task.status,
          columnCategory: task.columnCategory,
        });
      }
      board = readable;

      for (const task of snapshot.tasks) {
        if (task.claim === null || !claimHeldBy(task.claim, family, timestamp)) {
          continue;
        }
        liveClaimKeys.add(task.key.toUpperCase());
        const renewed = task.claim.renewedAt;
        const claimAt =
          typeof renewed === "number" && Number.isFinite(renewed)
            ? new Date(renewed).toISOString()
            : at;
        observations.push({ key: task.key, source: "claim", at: claimAt });
      }
    }

    if (deps.observeBoard !== undefined) {
      try {
        deps.observeBoard({
          sessionID,
          rootSessionID,
          family,
          directory,
          snapshot,
          timestamp,
        });
      } catch (error) {
        report("board observer failed", { sessionID, error: errorText(error) });
      }
    }

    const path = join(sessionDir, sidecarFileName(sessionID));
    const previous = readSidecarFile(path);
    const claims = withoutStaleClaims(previous, board === null ? null : liveClaimKeys);
    const merged = mergeSidecar(claims, sessionID, observations, board, at);
    if (merged.touched.length > 0 || previous !== null) {
      writeSidecarFile(path, merged);
    }
  };

  const pin = async (sessionID: string, key: string, pinned: boolean): Promise<SessionKeyView> => {
    const at = new Date(now()).toISOString();
    const path = join(sessionDir, sidecarFileName(sessionID));
    const previous = readSidecarFile(path);
    const next = setSidecarPin(previous, sessionID, key, pinned, at);
    if (previous !== null || next.touched.length > 0) {
      writeSidecarFile(path, next);
    }
    return sessionKeysOf(next);
  };

  const enqueueResult = <T>(sessionID: string, work: () => Promise<T>): Promise<T> => {
    const previous = queues.get(sessionID) ?? Promise.resolve();
    const result = previous.then(work);
    const settled = result.then(
      () => {},
      (error: unknown) => {
        report("sidecar write failed", { sessionID, error: errorText(error) });
      },
    );
    queues.set(sessionID, settled);
    void settled.then(() => {
      if (queues.get(sessionID) === settled) {
        queues.delete(sessionID);
      }
    });
    return result;
  };

  const enqueue = (sessionID: string, work: () => Promise<void>): void => {
    void enqueueResult(sessionID, work);
  };

  const idle = async (): Promise<void> => {
    while (queues.size > 0) {
      await Promise.all(queues.values());
    }
  };

  return {
    prompt(sessionID, text) {
      const pending: Array<PendingObservation> = explicitKeys(text).map((key) => ({
        key,
        source: "explicit",
      }));
      if (promptKeys) {
        for (const key of proseKeys(text)) {
          pending.push({ key, source: "prompt" });
        }
      }
      enqueue(sessionID, () => run(sessionID, pending, false));
    },

    title(sessionID, title) {
      if (title.trim() === "") {
        return;
      }
      const pending: Array<PendingObservation> = proseKeys(title).map((key) => ({
        key,
        source: "title",
      }));
      enqueue(sessionID, () => run(sessionID, pending, false));
    },

    tool(sessionID, tool, input) {
      const pending = toolObservations(tool, input);
      const command = isRecord(input) ? input["command"] : undefined;
      const force = typeof command === "string" && zinnInvocations(command).length > 0;
      if (pending.length === 0 && !force) {
        return;
      }
      enqueue(sessionID, () => run(sessionID, pending, force));
    },

    pin(sessionID, key, pinned) {
      return enqueueResult(sessionID, () => pin(sessionID, key, pinned));
    },

    idle,
  };
}
