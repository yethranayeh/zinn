import type { Actor } from "../schemas/actor.js";
import type { TaskClaimInput } from "../schemas/task.js";
import type {
  KeyedTask,
  NearbyClaim,
  TaskChange,
  TaskClaimChange,
  TaskClaimRecord,
} from "../types.js";

import { readSnapshot, writeTransaction } from "../db.js";
import * as dbActivity from "../db/activity.js";
import * as dbClaim from "../db/claim.js";
import * as dbTask from "../db/task.js";
import { CoreError } from "../errors.js";
import { actorSchema } from "../schemas/actor.js";
import { CLAIM_WORK_LIMIT_MS, taskClaimSchema, validateTaskInput } from "../schemas/task.js";
import {
  attachClaim,
  attachTaskKey,
  describeClaim,
  describeOthersClaim,
  getClaimExpiry,
  getTaskByKey,
  isClaimHolder,
  recordTaskActivity,
} from "./shared.js";

const MS_PER_HOUR = 3_600_000;

/** Why a claim was released, as its `claim_release` activity records it */
export type ClaimReleaseCause = "release" | "archive" | "closed" | "review";

/** Names a claim's holder by name or kind, and the session or thread it is matched by */
function describeHolder(claim: TaskClaimRecord) {
  const name = claim.actor_name ?? claim.actor_kind;

  if (claim.actor_session_id != null) {
    return `${name} (session ${claim.actor_session_id})`;
  }

  if (claim.actor_thread_id != null) {
    return `${name} (thread ${claim.actor_thread_id})`;
  }

  return name;
}

function claimedByOther(taskMatch: KeyedTask, claim: TaskClaimRecord) {
  return new CoreError(`${taskMatch.key} is claimed by ${describeHolder(claim)}`, "conflict", {
    entity: "task",
    key: taskMatch.key,
    reason: "claimed",
    claimExpiresAt: getClaimExpiry(claim),
  });
}

/** Refuses to renew a claim whose holder recorded no work for the whole work limit */
function requireWithinWorkLimit(taskMatch: KeyedTask, claim: TaskClaimRecord, now: number) {
  const hasReachedWorkLimit = now >= claim.worked_at + CLAIM_WORK_LIMIT_MS;

  if (hasReachedWorkLimit) {
    throw new CoreError(
      `${taskMatch.key}'s claim by ${describeHolder(claim)} saw no work for ${CLAIM_WORK_LIMIT_MS / MS_PER_HOUR} hours, so only work on the task renews it`,
      "conflict",
      {
        entity: "task",
        key: taskMatch.key,
        reason: "claim_limit",
        claimExpiresAt: getClaimExpiry(claim),
      },
    );
  }
}

/** Agents are told apart by session or thread, so an agent without either cannot hold a claim */
function requireClaimIdentity(actor: Actor) {
  const hasIdentity = actor.sessionId != null || actor.threadId != null;

  if (actor.kind === "agent" && !hasIdentity) {
    throw new CoreError(
      "An agent needs a session to claim a task. Set ZINN_SESSION_ID to the agent's session",
      "input",
      { field: ["sessionId"] },
    );
  }
}

/** Renews a claim the actor holds and returns whether its previous lease had expired */
function renewClaim(
  taskId: string,
  claim: TaskClaimRecord,
  actor: Actor,
  now: number,
  leaseMs: number,
) {
  const previousExpiry = getClaimExpiry(claim);
  dbClaim.setLease(taskId, leaseMs);
  // ! Recording the activity renews the claim
  recordTaskActivity(actor, {
    taskId,
    action: "claim_heartbeat",
    changes: { lease_ms: leaseMs, previous_expires_at: previousExpiry },
    createdAt: now,
  });

  return previousExpiry <= now;
}

/**
 * Removes a task's claim and records its release under the acting actor
 * ! The releaser does not have the be the same as the claim holder.
 * @returns the released claim if it was live and someone else's
 */
export function releaseTaskClaim(
  { id: taskId, key: taskKey }: KeyedTask,
  actor: Actor,
  cause: ClaimReleaseCause,
  now: number,
) {
  const claim = dbClaim.getByTaskId(taskId);

  if (claim == null) {
    return undefined;
  }

  dbClaim.deleteByTaskId(taskId);
  recordTaskActivity(actor, {
    taskId,
    action: "claim_release",
    changes: { ...describeClaim(claim), cause },
    createdAt: now,
  });

  return describeOthersClaim(taskKey, claim, actor, now);
}

/** Last folder each task was claimed from, keyed by task ID (`null` if none recorded) */
function getClaimDirectories(taskIds: Array<string>) {
  const directories = new Map<string, string | null>();

  // Newest first, so the first claim of each task is its current one
  for (const event of dbActivity.getAll({ taskIds, actions: ["claim", "claim_take"] })) {
    if (!directories.has(event.entity_id)) {
      directories.set(event.entity_id, event.actor_directory);
    }
  }

  return directories;
}

export const taskClaim = {
  /**
   * Claims a task for the actor with a lease. The holder's repeated claim renews it with the new lease.
   * A live claim by another holder is a `claimed` conflict unless `force` takes it over.
   */
  claim: (input: TaskClaimInput, actor: Actor): TaskClaimChange => {
    const props = validateTaskInput(taskClaimSchema, input);
    const validActor = validateTaskInput(actorSchema, actor);
    requireClaimIdentity(validActor);

    return writeTransaction(() => {
      const taskMatch = getTaskByKey(props.taskKey);

      if (taskMatch.archived_at != null) {
        throw new CoreError(`Archived task "${taskMatch.key}" cannot be claimed`, "conflict", {
          entity: "task",
          key: taskMatch.key,
          reason: "archived",
        });
      }

      const now = Date.now();
      const existing = dbClaim.getByTaskId(taskMatch.id);

      if (existing != null && isClaimHolder(existing, validActor)) {
        requireWithinWorkLimit(taskMatch, existing, now);
        const resumedExpiredClaim = renewClaim(
          taskMatch.id,
          existing,
          validActor,
          now,
          props.leaseMs,
        );

        return { task: attachClaim(taskMatch), changed: true, resumedExpiredClaim };
      }

      const isTakingLiveClaim = existing != null && now < getClaimExpiry(existing);
      if (isTakingLiveClaim && props.force !== true) {
        throw claimedByOther(taskMatch, existing);
      }

      dbClaim.put({
        task_id: taskMatch.id,
        actor_kind: validActor.kind,
        actor_name: validActor.name,
        actor_session_id: validActor.sessionId ?? null,
        actor_thread_id: validActor.threadId ?? null,
        claimed_at: now,
        renewed_at: now,
        worked_at: now,
        lease_ms: props.leaseMs,
      });
      recordTaskActivity(validActor, {
        taskId: taskMatch.id,
        action: isTakingLiveClaim ? "claim_take" : "claim",
        changes: {
          lease_ms: props.leaseMs,
          replaced: existing == null ? null : describeClaim(existing),
        },
        createdAt: now,
      });

      return { task: attachClaim(taskMatch), changed: true, resumedExpiredClaim: false };
    });
  },
  /** Renews the actor's claim with its stored lease. It never creates a claim. */
  heartbeat: (taskKey: string, actor: Actor): TaskClaimChange => {
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() => {
      const taskMatch = getTaskByKey(taskKey);
      const now = Date.now();
      const existing = dbClaim.getByTaskId(taskMatch.id);

      if (existing == null) {
        throw new CoreError(`${taskMatch.key} has no claim to renew`, "conflict", {
          entity: "task",
          key: taskMatch.key,
          reason: "not_claimed",
        });
      }

      if (!isClaimHolder(existing, validActor)) {
        throw claimedByOther(taskMatch, existing);
      }

      requireWithinWorkLimit(taskMatch, existing, now);
      const resumedExpiredClaim = renewClaim(
        taskMatch.id,
        existing,
        validActor,
        now,
        existing.lease_ms,
      );

      return { task: attachClaim(taskMatch), changed: true, resumedExpiredClaim };
    });
  },
  /** Removes the actor's claim. A task without a claim is left unchanged. */
  release: (taskKey: string, actor: Actor): TaskChange => {
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() => {
      const taskMatch = getTaskByKey(taskKey);
      const now = Date.now();
      const existing = dbClaim.getByTaskId(taskMatch.id);

      if (existing == null) {
        return { task: attachClaim(taskMatch), changed: false };
      }

      if (!isClaimHolder(existing, validActor)) {
        throw claimedByOther(taskMatch, existing);
      }

      releaseTaskClaim(taskMatch, validActor, "release", now);
      return { task: attachClaim(taskMatch), changed: true };
    });
  },
  /**
   * The live claims made from exactly the actor's directory that the actor does not hold, in every project.
   * A claim that cannot be compared with the actor counts as someone else's.
   */
  nearbyClaims: (actor: Actor): Array<NearbyClaim> => {
    const validActor = validateTaskInput(actorSchema, actor);
    const { directory } = validActor;

    if (directory == null) {
      return [];
    }

    return readSnapshot(() => {
      const claimsByTaskId = new Map(
        dbClaim
          .getAllLive(Date.now())
          .filter((claim) => !isClaimHolder(claim, validActor))
          .map((claim) => [claim.task_id, claim]),
      );

      // Reading the directories scans the activity table
      if (claimsByTaskId.size === 0) {
        return [];
      }

      const directories = getClaimDirectories([...claimsByTaskId.keys()]);
      const nearbyTaskIds = [...claimsByTaskId.keys()].filter(
        (taskId) => directories.get(taskId) === directory,
      );

      return dbTask.getAllByIds(nearbyTaskIds).map((taskMatch) => ({
        key: attachTaskKey(taskMatch, taskMatch.project_key).key,
        ...describeClaim(claimsByTaskId.get(taskMatch.id)!),
      }));
    });
  },
};
