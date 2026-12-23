import type { Actor } from "../schemas/actor.js";
import type { Bind, TaskClaimRecord } from "../types.js";

import { DB_TABLE } from "../constant.js";
import { getDb, hasSchemaVersion } from "../db.js";
import { TASK_CLAIM_VERSION } from "../migrations/task-claim.js";
import { CLAIM_WORK_LIMIT_MS } from "../schemas/task.js";

/** Whether the database has the claim table. Older schemas, still readable read-only, have no claims */
function hasClaimTable() {
  return hasSchemaVersion(TASK_CLAIM_VERSION);
}

// The expiry must match `getClaimExpiry` in operations/shared.ts.
const LIVE_CLAIM_SQL =
  "$claim_now < MIN(claim.renewed_at + claim.lease_ms, claim.worked_at + $claim_work_limit_ms)";

function liveClaimBindings(now: number) {
  return { $claim_now: now, $claim_work_limit_ms: CLAIM_WORK_LIMIT_MS };
}

/**
 * SQL condition: the task under `alias` has a claim live at `now` and among any selected holder tasks.
 * Returns `null` on an older schema that would have no claims
 */
export function getLiveClaimCondition(
  alias: string,
  now: number,
  holderTaskIds?: ReadonlyArray<string>,
) {
  if (!hasClaimTable()) {
    return null;
  }

  const holderClause =
    holderTaskIds === undefined
      ? ""
      : "AND claim.task_id IN (SELECT value FROM json_each($holderTaskIds))";
  const bindings: Record<string, string | number> = liveClaimBindings(now);
  if (holderTaskIds !== undefined) {
    bindings.$holderTaskIds = JSON.stringify(holderTaskIds);
  }

  const sql = `EXISTS (
      SELECT 1
      FROM ${DB_TABLE.taskClaim} AS claim
      WHERE claim.task_id = ${alias}.id
        AND ${LIVE_CLAIM_SQL}
        ${holderClause}
    )`;

  return { sql, bindings };
}

export type ClaimSelection = {
  claimReadAt?: number;
  unclaimed?: boolean;
  holderTaskIds?: ReadonlyArray<string>;
};

/** Returns `undefined` for unrestricted selection, or `null` when no task can match */
export function getClaimSelectionCondition(alias: string, selection: ClaimSelection) {
  if (selection.claimReadAt === undefined) {
    return undefined;
  }

  const liveClaim = getLiveClaimCondition(alias, selection.claimReadAt, selection.holderTaskIds);
  if (selection.unclaimed) {
    return liveClaim === null ? undefined : { ...liveClaim, sql: `NOT ${liveClaim.sql}` };
  }

  return liveClaim;
}

type ClaimHolderCandidate = Pick<
  TaskClaimRecord,
  "task_id" | "actor_kind" | "actor_name" | "actor_session_id" | "actor_thread_id"
>;

/** Reads the live claims whose stored identity could match the supplied holder */
export function getLiveClaimHolderCandidates(now: number, holder: string | Actor) {
  if (!hasClaimTable()) {
    return [];
  }

  const bindings: Record<string, string | number | null> = liveClaimBindings(now);
  let holderCondition: string;
  if (typeof holder === "string") {
    holderCondition = "COALESCE(claim.actor_session_id, claim.actor_thread_id) = $holderId";
    bindings.$holderId = holder;
  } else {
    // Include possible ID matches regardless of precedence. Core compares them with `matchClaimHolder`
    holderCondition = `(claim.actor_session_id = $sessionId
      OR claim.actor_thread_id = $threadId
      OR (claim.actor_session_id IS NULL AND claim.actor_thread_id IS NULL
        AND claim.actor_kind = $actorKind AND claim.actor_name IS $actorName))`;
    bindings.$sessionId = holder.sessionId ?? null;
    bindings.$threadId = holder.threadId ?? null;
    bindings.$actorKind = holder.kind;
    bindings.$actorName = holder.name;
  }

  return getDb()
    .query<ClaimHolderCandidate>(`SELECT task_id, actor_kind, actor_name, actor_session_id, actor_thread_id
      FROM ${DB_TABLE.taskClaim} AS claim
      WHERE ${LIVE_CLAIM_SQL} AND ${holderCondition}`)
    .all(bindings);
}

/** Returns every claim live at `now` */
export function getAllLive(now: number) {
  if (!hasClaimTable()) {
    return [];
  }

  return getDb()
    .query<TaskClaimRecord>(`SELECT *
      FROM ${DB_TABLE.taskClaim} AS claim
      WHERE ${LIVE_CLAIM_SQL}`)
    .all(liveClaimBindings(now));
}

/** Returns the claims on any of the given tasks in one query, keyed by task ID */
export function getByTaskIds(taskIds: ReadonlyArray<string>) {
  const claims = new Map<string, TaskClaimRecord>();

  if (taskIds.length === 0 || !hasClaimTable()) {
    return claims;
  }

  const rows = getDb()
    .query<TaskClaimRecord, { $taskIds: string }>(`SELECT *
    FROM ${DB_TABLE.taskClaim}
    WHERE task_id IN (SELECT value FROM json_each($taskIds))`)
    .all({ $taskIds: JSON.stringify(taskIds) });

  for (const row of rows) {
    claims.set(row.task_id, row);
  }

  return claims;
}

export function getByTaskId(taskId: string) {
  return getByTaskIds([taskId]).get(taskId) ?? null;
}

/** ! Replaces any existing claims a task has */
export function put(claim: TaskClaimRecord) {
  getDb()
    .query<never, Bind<TaskClaimRecord>>(`INSERT OR REPLACE INTO ${DB_TABLE.taskClaim}
      (task_id, actor_kind, actor_name, actor_session_id, actor_thread_id, claimed_at, renewed_at, worked_at, lease_ms)
      VALUES ($task_id, $actor_kind, $actor_name, $actor_session_id, $actor_thread_id, $claimed_at, $renewed_at, $worked_at, $lease_ms)`)
    .run({
      $task_id: claim.task_id,
      $actor_kind: claim.actor_kind,
      $actor_name: claim.actor_name,
      $actor_session_id: claim.actor_session_id,
      $actor_thread_id: claim.actor_thread_id,
      $claimed_at: claim.claimed_at,
      $renewed_at: claim.renewed_at,
      $worked_at: claim.worked_at,
      $lease_ms: claim.lease_ms,
    });
}

export function renew(props: Pick<TaskClaimRecord, "task_id" | "renewed_at" | "worked_at">) {
  getDb()
    .query<never, Bind<typeof props>>(`UPDATE ${DB_TABLE.taskClaim}
    SET renewed_at = $renewed_at, worked_at = $worked_at
    WHERE task_id = $task_id`)
    .run({ $task_id: props.task_id, $renewed_at: props.renewed_at, $worked_at: props.worked_at });
}

export function setLease(taskId: string, leaseMs: number) {
  getDb()
    .query<never, { $task_id: string; $lease_ms: number }>(
      `UPDATE ${DB_TABLE.taskClaim} SET lease_ms = $lease_ms WHERE task_id = $task_id`,
    )
    .run({ $task_id: taskId, $lease_ms: leaseMs });
}

export function deleteByTaskId(taskId: string) {
  getDb()
    .query<never, { $task_id: string }>(
      `DELETE FROM ${DB_TABLE.taskClaim} WHERE task_id = $task_id`,
    )
    .run({ $task_id: taskId });
}
