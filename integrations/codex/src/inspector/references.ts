import type { PresentedTask } from "../../../../packages/cli/src/result-schemas.js";
import type { Settings } from "../settings";
import type { CliReader } from "../shared/cli";
import type { InspectorClaim } from "./claims";

import { createHash } from "node:crypto";

import { readTaskList } from "../shared/cli";
import { readFeed } from "../shared/feed";
import { isLiveClaim, presentInspectorClaim } from "./claims";

type TaskSummary = Pick<PresentedTask, "id" | "key" | "title" | "column" | "status"> & {
  claim: InspectorClaim | null;
};
export type ClaimedTask = Pick<TaskSummary, "id" | "key"> & { claim: InspectorClaim };

type ReadReference = {
  key: string;
  source: string | null;
  task?: TaskSummary;
};
export type RecentRead = {
  kind: "ready" | "absent_metadata" | "conflicting_metadata" | "no_feed" | "error";
  store: string;
  references: Array<ReadReference>;
  held: Array<TaskSummary & ClaimedTask>;
  claimSnapshot?: { scope: string; watched: Array<ClaimedTask> };
  incomplete: number;
  atCapacity: boolean;
  replyFailures?: number;
  error?: string;
};

export function resolveChat(metadata?: Record<string, unknown>) {
  const snake =
    typeof metadata?.thread_id === "string" && metadata.thread_id !== ""
      ? metadata.thread_id
      : undefined;
  const camel =
    typeof metadata?.threadId === "string" && metadata.threadId !== ""
      ? metadata.threadId
      : undefined;
  if (snake && camel && snake !== camel) {
    return { kind: "conflicting_metadata" as const, session: undefined };
  }

  const session = snake ?? camel;
  return { kind: session ? ("bound" as const) : ("absent_metadata" as const), session };
}

export function chatStoreScope(session: string, store: string) {
  return createHash("sha256")
    .update(JSON.stringify([session, store]))
    .digest("hex");
}

export async function readRecent(
  settings: Settings,
  reader: CliReader,
  metadata?: Record<string, unknown>,
  signal?: AbortSignal,
  watchedTaskIds: Array<string> = [],
): Promise<RecentRead> {
  const empty = {
    store: settings.store,
    references: [],
    held: [],
    incomplete: 0,
    atCapacity: false,
  };
  const binding = resolveChat(metadata);

  if (binding.session === undefined) {
    return {
      ...empty,
      kind: binding.kind === "conflicting_metadata" ? "conflicting_metadata" : "absent_metadata",
    };
  }

  let result: RecentRead;
  try {
    const feed = readFeed(settings.dataDirectory, binding.session, settings.store);
    result = {
      ...empty,
      kind: feed.present ? "ready" : "no_feed",
      references: feed.references,
      incomplete: feed.incomplete,
      atCapacity: feed.atCapacity,
      replyFailures: feed.replyFailures,
    };
  } catch {
    result = { ...empty, kind: "error", error: "Could not read this chat's observed references." };
  }

  const tasks = await readTaskList(reader, signal, { allProjects: true });
  if (!tasks.ok || !Array.isArray(tasks.value)) {
    return {
      ...result,
      kind: "error",
      error: tasks.ok ? "Unexpected task list from Zinn." : tasks.error,
    };
  }

  const now = Date.now();
  const watchedIds = new Set(watchedTaskIds);
  const watched: Array<ClaimedTask> = [];
  const byKey = new Map<string, TaskSummary>();
  for (const { id, key, title, column, status, claim } of tasks.value) {
    const inspectorClaim = presentInspectorClaim(claim, binding.session);
    const summary = { id, key, title, column, status, claim: inspectorClaim };
    byKey.set(key, summary);
    if (isLiveClaim(inspectorClaim, now) && inspectorClaim.ownership === "chat") {
      result.held.push({ ...summary, claim: inspectorClaim });
    } else if (inspectorClaim && watchedIds.has(id)) {
      watched.push({ id, key, claim: inspectorClaim });
    }
  }
  result.claimSnapshot = { scope: chatStoreScope(binding.session, settings.store), watched };
  result.references = result.references.map((reference) => ({
    ...reference,
    task: byKey.get(reference.key),
  }));
  return result;
}
