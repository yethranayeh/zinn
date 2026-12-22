import type { BoardRead } from "./data.ts";
import type { Ctx, Mention, Scan, TaskSummary } from "./types.ts";

import { errorText, loadKeyMap, log } from "./data.ts";
import { activeTaskMap } from "./rpc.ts";
import { mentionCounts, scanSession } from "./scan.ts";

export type SessionSnapshot = {
  sessionID: string;
  map: Map<string, TaskSummary> | undefined;
  activeMap: Map<string, TaskSummary>;
  known: ReadonlyArray<Mention>;
  counts: ReadonlyMap<string, number>;
};

export type SessionSnapshotResult =
  | {
      kind: "no-session";
    }
  | {
      kind: "error";
      error: string;
    }
  | {
      kind: "ready";
      snapshot: SessionSnapshot;
    };

type CurrentRoute = ReturnType<Ctx["ui"]["router"]["current"]>;
export type SessionSnapshotSource = {
  currentRoute: () => CurrentRoute;
  syncMessages: (sessionID: string) => Promise<void>;
  loadBoard: (sessionID: string) => Promise<BoardRead>;
  scan: (sessionID: string, map: Map<string, TaskSummary>) => Scan;
  log: (message: string, extra?: Record<string, unknown>) => void;
};

export function sessionSnapshotSource(ctx: Ctx): SessionSnapshotSource {
  return {
    currentRoute: () => ctx.ui.router.current(),
    syncMessages: (sessionID) => ctx.data.session.message.sync(sessionID),
    loadBoard: (sessionID) => loadKeyMap(ctx, sessionID),
    scan: (sessionID, map) => scanSession(ctx, sessionID, map),
    log: (message, extra) => log(ctx, message, extra),
  };
}

/** Reads the open session, its board and its mentions once, without relying on the sidebar. */
export async function loadSessionSnapshot(
  source: SessionSnapshotSource,
): Promise<SessionSnapshotResult> {
  const route = source.currentRoute();
  if (route.type !== "session") {
    return { kind: "no-session" };
  }

  const sessionID = route.sessionID;
  try {
    await source.syncMessages(sessionID);
  } catch (error) {
    source.log("message sync failed", { reason: "command", error: errorText(error) });
  }

  const reading = await source.loadBoard(sessionID);
  if (!reading.map) {
    return { kind: "error", error: reading.error };
  }

  const scan = source.scan(sessionID, reading.map);
  return {
    kind: "ready",
    snapshot: {
      sessionID,
      map: reading.map,
      activeMap: activeTaskMap(reading.map),
      known: scan.known,
      counts: mentionCounts(scan.known),
    },
  };
}
