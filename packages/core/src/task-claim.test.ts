import type { TaskListInput } from "./schemas/task";
import type { Actor, TaskClaimRecord, TaskRelationType } from "./types";

import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openDatabase } from "#sqlite";
import { recordingHookCommand } from "../../../scripts/recording-hook.ts";
import {
  activityActionSchema,
  column,
  comment,
  label,
  matchClaimHolder,
  project,
  relation,
  task,
} from "../index";
import { getDb, writeTransaction } from "./db";
import * as dbClaim from "./db/claim";
import { BASELINE_VERSION } from "./migrations/baseline";
import { MIGRATIONS } from "./migrations/registry";
import { upgradeSchema } from "./migrations/runner";
import { taskClaimMigration } from "./migrations/task-claim";
import { seedBaseline } from "./migrations/testing";
import { recordTaskActivity } from "./operations/shared";
import { CLAIM_WORK_LIMIT_MS, MIN_CLAIM_LEASE_MS } from "./schemas/task";
import { storagePaths } from "./storage";
import { withEnvironment, withTestStore } from "./testing";

const START = Date.UTC(2026, 10, 1);
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const LEASE_MS = HOUR_MS;
const CONCURRENT_CLAIMS = 8;

const agentA: Actor = { name: "Agent", email: null, kind: "agent", sessionId: "session-a" };
const agentB: Actor = { name: "Agent", email: null, kind: "agent", sessionId: "session-b" };
const alice: Actor = { name: "Alice", email: null, kind: "human" };
const bob: Actor = { name: "Bob", email: null, kind: "human" };

afterEach(() => {
  setSystemTime();
});

function at(time: number) {
  setSystemTime(new Date(time));
  return time;
}

/** A store with project APP and task APP-1, created at START. */
function withClaimStore(check: (taskKey: string, projectId: string) => void) {
  withTestStore(() => {
    at(START);
    const app = project.create({ key: "APP" }, alice);
    const created = task.create({ project_id: app.id, title: "Claimed" }, alice);
    check(created.key, app.id);
  });
}

function claimRows() {
  return getDb().query<TaskClaimRecord, []>("SELECT * FROM task_claim").all();
}

function claimActivity(taskKey: string) {
  return task.activity(taskKey).filter((event) => event.action.startsWith("claim"));
}

function taskRow(taskKey: string) {
  const { claim, ...row } = task.getByKey(taskKey);
  return row;
}

function failureOf(call: () => unknown) {
  try {
    call();
  } catch (error) {
    return error as { kind: string; facts: Record<string, unknown>; message: string };
  }

  throw new Error("Expected the call to fail");
}

/** Asserts that a call fails and writes nothing, and returns the failure. */
function expectRefused(taskKey: string, call: () => unknown) {
  const rows = claimRows();
  const events = task.activity(taskKey);
  const failure = failureOf(call);

  expect(claimRows()).toEqual(rows);
  expect(task.activity(taskKey)).toEqual(events);
  return failure;
}

test("ZINN-585: a claim on an unclaimed task records the holder, the lease and a claim row, and leaves the task row alone", () => {
  withClaimStore((taskKey) => {
    const before = taskRow(taskKey);
    const now = at(START + MINUTE_MS);
    const result = task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);

    expect(result.changed).toBe(true);
    expect(result.task.claim).toEqual({
      state: "live",
      actor_kind: "agent",
      actor_name: "Agent",
      actor_session_id: "session-a",
      actor_thread_id: null,
      claimed_at: now,
      renewed_at: now,
      worked_at: now,
      lease_ms: LEASE_MS,
      expires_at: now + LEASE_MS,
    });
    expect(claimRows()).toHaveLength(1);
    expect(taskRow(taskKey)).toEqual(before);
    expect(claimActivity(taskKey)).toMatchObject([
      {
        action: "claim",
        actor_session_id: "session-a",
        changes: { lease_ms: LEASE_MS, replaced: null },
      },
    ]);
  });
});

test("ZINN-585: the holder's repeated claim renews with the new lease and keeps claimed_at, also once the lease ran out", () => {
  withClaimStore((taskKey) => {
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    const later = at(START + 2 * LEASE_MS);
    expect(task.getByKey(taskKey).claim?.state).toBe("expired");

    const result = task.claim({ taskKey, leaseMs: 2 * LEASE_MS }, agentA);

    expect(result.task.claim).toMatchObject({
      state: "live",
      claimed_at: START,
      renewed_at: later,
      worked_at: START,
      lease_ms: 2 * LEASE_MS,
      expires_at: later + 2 * LEASE_MS,
    });
    expect(claimRows()).toHaveLength(1);
    expect(claimActivity(taskKey).at(-1)).toMatchObject({
      action: "claim_heartbeat",
      changes: { lease_ms: 2 * LEASE_MS, previous_expires_at: START + LEASE_MS },
    });
  });
});

for (const command of ["claim", "heartbeat"] as const) {
  test.each([-1, 0, 1])(
    `ZINN-649: ${command} reports resumption at expiry offset %i ms`,
    (offset) => {
      withClaimStore((taskKey) => {
        const initial = task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
        expect(initial.resumedExpiredClaim).toBe(false);
        const expiry = initial.task.claim!.expires_at;
        const now = at(expiry + offset);
        const result =
          command === "heartbeat"
            ? task.heartbeat(taskKey, agentA)
            : task.claim({ taskKey, leaseMs: 2 * LEASE_MS }, agentA);

        expect(result.resumedExpiredClaim).toBe(offset >= 0);
        expect(result.task.claim).toMatchObject({
          claimed_at: START,
          worked_at: START,
          renewed_at: now,
        });
        expect(claimActivity(taskKey).at(-1)).toMatchObject({
          action: "claim_heartbeat",
          created_at: now,
          changes: { previous_expires_at: expiry },
        });
      });
    },
  );
}

test("ZINN-585: a claim replaces another holder's expired claim and records the replaced claim", () => {
  withClaimStore((taskKey) => {
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    const later = at(START + LEASE_MS);

    const result = task.claim({ taskKey, leaseMs: LEASE_MS }, agentB);

    expect(result.task.claim).toMatchObject({ actor_session_id: "session-b", claimed_at: later });
    expect(claimRows()).toHaveLength(1);
    expect(claimActivity(taskKey).at(-1)).toMatchObject({
      action: "claim",
      changes: {
        lease_ms: LEASE_MS,
        replaced: {
          actor_kind: "agent",
          actor_name: "Agent",
          actor_session_id: "session-a",
          actor_thread_id: null,
          claimed_at: START,
          expires_at: START + LEASE_MS,
        },
      },
    });
  });
});

test("ZINN-585: another holder's live claim refuses a claim unless force takes it over", () => {
  withClaimStore((taskKey) => {
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    at(START + MINUTE_MS);

    const failure = expectRefused(taskKey, () =>
      task.claim({ taskKey, leaseMs: LEASE_MS }, agentB),
    );
    expect(failure).toMatchObject({
      kind: "conflict",
      facts: { entity: "task", key: taskKey, reason: "claimed", claimExpiresAt: START + LEASE_MS },
    });
    expect(failure.message).toContain("session-a");

    const taken = task.claim({ taskKey, leaseMs: LEASE_MS, force: true }, agentB);
    expect(taken.task.claim).toMatchObject({ state: "live", actor_session_id: "session-b" });
    expect(claimRows()).toHaveLength(1);
    expect(claimActivity(taskKey).at(-1)).toMatchObject({
      action: "claim_take",
      actor_session_id: "session-b",
      changes: {
        lease_ms: LEASE_MS,
        replaced: { actor_session_id: "session-a", claimed_at: START },
      },
    });
  });
});

test("ZINN-585: an archived task cannot be claimed", () => {
  withClaimStore((taskKey) => {
    task.archive(taskKey, alice);

    const failure = expectRefused(taskKey, () =>
      task.claim({ taskKey, leaseMs: LEASE_MS }, agentA),
    );
    expect(failure).toMatchObject({
      kind: "conflict",
      facts: { key: taskKey, reason: "archived" },
    });
  });
});

test("ZINN-585: a heartbeat renews the holder's claim with its stored lease and never creates one", () => {
  withClaimStore((taskKey) => {
    expect(expectRefused(taskKey, () => task.heartbeat(taskKey, agentA))).toMatchObject({
      kind: "conflict",
      facts: { key: taskKey, reason: "not_claimed" },
    });
    expect(claimRows()).toEqual([]);

    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    const later = at(START + 2 * LEASE_MS);
    const result = task.heartbeat(taskKey, agentA);

    expect(result).toMatchObject({ changed: true });
    expect(result.task.claim).toMatchObject({
      state: "live",
      renewed_at: later,
      worked_at: START,
      lease_ms: LEASE_MS,
      expires_at: later + LEASE_MS,
    });
    expect(claimActivity(taskKey).at(-1)).toMatchObject({
      action: "claim_heartbeat",
      changes: { lease_ms: LEASE_MS, previous_expires_at: START + LEASE_MS },
    });
  });
});

test("ZINN-585: a heartbeat or release by another holder is refused, whether the claim is live or expired", () => {
  withClaimStore((taskKey) => {
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);

    for (const time of [START + MINUTE_MS, START + 2 * LEASE_MS]) {
      at(time);
      for (const call of [
        () => task.heartbeat(taskKey, agentB),
        () => task.release(taskKey, agentB),
      ]) {
        expect(expectRefused(taskKey, call)).toMatchObject({
          kind: "conflict",
          facts: { key: taskKey, reason: "claimed", claimExpiresAt: START + LEASE_MS },
        });
      }
    }
  });
});

test("ZINN-585: release deletes the holder's claim and records it, and an unclaimed task is left unchanged", () => {
  withClaimStore((taskKey) => {
    const unclaimed = task.release(taskKey, agentA);
    expect(unclaimed).toMatchObject({ changed: false, task: { key: taskKey, claim: null } });
    expect(claimActivity(taskKey)).toEqual([]);

    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    at(START + MINUTE_MS);
    const before = taskRow(taskKey);
    const released = task.release(taskKey, agentA);

    expect(released).toMatchObject({ changed: true, task: { claim: null } });
    expect(claimRows()).toEqual([]);
    expect(taskRow(taskKey)).toEqual(before);
    expect(claimActivity(taskKey).at(-1)).toMatchObject({
      action: "claim_release",
      actor_session_id: "session-a",
      changes: {
        actor_kind: "agent",
        actor_name: "Agent",
        actor_session_id: "session-a",
        actor_thread_id: null,
        claimed_at: START,
        expires_at: START + LEASE_MS,
        cause: "release",
      },
    });
  });
});

test("ZINN-585: holders match by session, else thread, else kind and name, and an agent with neither cannot claim", () => {
  withClaimStore((taskKey) => {
    const renamed = { ...agentA, name: "Other name", threadId: "other-thread" };
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    expect(task.heartbeat(taskKey, renamed).changed).toBe(true);
    // A session that returns under a new id is a different holder.
    expect(
      failureOf(() => task.heartbeat(taskKey, { ...agentA, sessionId: "session-a2" })),
    ).toMatchObject({
      facts: { reason: "claimed" },
    });
    task.release(taskKey, agentA);

    const threadOnly: Actor = { name: null, email: null, kind: "agent", threadId: "thread-1" };
    task.claim({ taskKey, leaseMs: LEASE_MS }, threadOnly);
    expect(task.getByKey(taskKey).claim).toMatchObject({
      actor_session_id: null,
      actor_thread_id: "thread-1",
    });
    expect(task.heartbeat(taskKey, { ...threadOnly, sessionId: "any-session" }).changed).toBe(true);
    expect(
      failureOf(() => task.heartbeat(taskKey, { ...threadOnly, threadId: "thread-2" })),
    ).toMatchObject({
      facts: { reason: "claimed" },
    });
    expect(task.release(taskKey, threadOnly).changed).toBe(true);
  });
});

test("ZINN-585: a person holds a claim by name, and an agent without a session or thread is refused", () => {
  withClaimStore((taskKey) => {
    task.claim({ taskKey, leaseMs: LEASE_MS }, alice);
    expect(task.heartbeat(taskKey, alice).changed).toBe(true);
    for (const other of [bob, { ...agentA, name: "Alice" }]) {
      expect(failureOf(() => task.heartbeat(taskKey, other))).toMatchObject({
        facts: { reason: "claimed" },
      });
    }
    expect(failureOf(() => task.claim({ taskKey, leaseMs: LEASE_MS }, bob)).message).toContain(
      "Alice",
    );
    task.release(taskKey, alice);

    const anonymous: Actor = { name: "Agent", email: null, kind: "agent" };
    const failure = expectRefused(taskKey, () =>
      task.claim({ taskKey, leaseMs: LEASE_MS }, anonymous),
    );
    expect(failure.kind).toBe("input");
    expect(failure.message).toContain("ZINN_SESSION_ID");
  });
});

test("ZINN-648: a claim's holder compares by session, else thread, else kind and name, and an ID the caller lacks is unknown", () => {
  const holder = (actor: Actor) => ({
    actor_kind: actor.kind,
    actor_name: actor.name,
    actor_session_id: actor.sessionId ?? null,
    actor_thread_id: actor.threadId ?? null,
  });
  const threadOnly: Actor = { name: "Agent", email: null, kind: "agent", threadId: "thread-1" };

  expect(matchClaimHolder(holder(agentA), agentA)).toBe("holder");
  expect(
    matchClaimHolder(holder(agentA), { ...agentA, name: "Renamed", threadId: "thread-9" }),
  ).toBe("holder");
  // The same name in another session is a different holder.
  expect(matchClaimHolder(holder(agentA), agentB)).toBe("other");
  expect(matchClaimHolder(holder(agentA), { ...threadOnly, sessionId: undefined })).toBe("unknown");
  expect(matchClaimHolder(holder(agentA), alice)).toBe("unknown");

  expect(matchClaimHolder(holder(threadOnly), { ...threadOnly, sessionId: "any-session" })).toBe(
    "holder",
  );
  expect(matchClaimHolder(holder(threadOnly), { ...threadOnly, threadId: "thread-2" })).toBe(
    "other",
  );
  expect(matchClaimHolder(holder(threadOnly), agentA)).toBe("unknown");

  expect(matchClaimHolder(holder(alice), alice)).toBe("holder");
  expect(matchClaimHolder(holder(alice), { ...alice, sessionId: "session-x" })).toBe("holder");
  expect(matchClaimHolder(holder(alice), bob)).toBe("other");
  expect(matchClaimHolder(holder(alice), { ...agentA, name: "Alice" })).toBe("other");
});

test("ZINN-585: a lease is an integer from one minute through the work limit", () => {
  withClaimStore((taskKey) => {
    for (const leaseMs of [
      MIN_CLAIM_LEASE_MS - 1,
      CLAIM_WORK_LIMIT_MS + 1,
      MIN_CLAIM_LEASE_MS + 0.5,
      Number.NaN,
    ]) {
      expect(expectRefused(taskKey, () => task.claim({ taskKey, leaseMs }, agentA))).toMatchObject({
        kind: "input",
        facts: { field: ["leaseMs"] },
      });
    }
    expect(failureOf(() => task.claim({ taskKey } as never, agentA))).toMatchObject({
      kind: "input",
    });

    expect(task.claim({ taskKey, leaseMs: MIN_CLAIM_LEASE_MS }, agentA).task.claim?.lease_ms).toBe(
      MIN_CLAIM_LEASE_MS,
    );
    expect(task.claim({ taskKey, leaseMs: CLAIM_WORK_LIMIT_MS }, agentA).task.claim?.lease_ms).toBe(
      CLAIM_WORK_LIMIT_MS,
    );
  });
});

test("ZINN-585: every task activity action by the holder renews the claim, and every one but a heartbeat counts as work", () => {
  withClaimStore((taskKey) => {
    const { id } = task.claim({ taskKey, leaseMs: LEASE_MS }, agentA).task;
    let time = START;

    for (const action of activityActionSchema.options) {
      const previous = claimRows()[0]!;
      time = at(time + MINUTE_MS);
      writeTransaction(() =>
        recordTaskActivity(agentA, { taskId: id, action, changes: null, createdAt: time }),
      );

      const isWork = action !== "claim_heartbeat";
      expect({ action, claim: claimRows()[0] }).toEqual({
        action,
        claim: { ...previous, renewed_at: time, worked_at: isWork ? time : previous.worked_at },
      });
    }
  });
});

test("ZINN-585: the holder's edits, comments, relations and moves renew the claim", () => {
  withClaimStore((taskKey, projectId) => {
    const other = task.create({ project_id: projectId, title: "Other" }, alice);
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    const writes = [
      () => task.edit({ taskKey, title: "Renamed" }, agentA),
      () => comment.create({ taskKey, text: "Progress" }, agentA),
      () =>
        relation.create(
          { sourceTaskKey: taskKey, targetTaskKey: other.key, relation_type: "related" },
          agentA,
        ),
      () => task.move({ taskKey, targetColumn: "Doing" }, agentA),
    ];
    let time = START;

    for (const write of writes) {
      time = at(time + MINUTE_MS);
      write();
      expect(claimRows()[0]).toMatchObject({ renewed_at: time, worked_at: time });
    }
  });
});

test("ZINN-585: no renewal from another session, a no-op edit, a refused expected-value write or a read", () => {
  withClaimStore((taskKey) => {
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    const claimed = claimRows();
    at(START + MINUTE_MS);

    task.edit({ taskKey, title: "By someone else" }, agentB);
    task.edit({ taskKey, title: "By someone else" }, agentA);
    const stale = expectRefused(taskKey, () =>
      task.edit({ taskKey, title: "Stale", expected: { title: "Claimed" } }, agentA),
    );
    task.getByKey(taskKey);
    task.getAll();
    task.search({ query: "someone" });

    expect(stale).toMatchObject({ kind: "conflict", facts: { reason: "value_changed" } });
    expect(claimRows()).toEqual(claimed);
  });
});

test("ZINN-585: a guarded move refused for the task's column neither renews nor releases the claim", () => {
  withClaimStore((taskKey) => {
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    at(START + MINUTE_MS);

    for (const targetColumn of ["Doing", "Done"]) {
      const failure = expectRefused(taskKey, () =>
        task.move({ taskKey, targetColumn, fromColumn: "Review" }, agentA),
      );
      expect(failure).toMatchObject({ kind: "conflict", facts: { reason: "column_changed" } });
    }

    expect(claimRows()).toMatchObject([{ renewed_at: START, worked_at: START }]);
  });
});

test("ZINN-585: heartbeats stop extending a claim 24 hours after the holder's last work, and work revives it", () => {
  withClaimStore((taskKey) => {
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    const heartbeatInterval = LEASE_MS / 2;
    let time = START;

    while (time + heartbeatInterval < START + CLAIM_WORK_LIMIT_MS) {
      time = at(time + heartbeatInterval);
      expect(task.heartbeat(taskKey, agentA).task.claim?.expires_at).toBe(
        Math.min(time + LEASE_MS, START + CLAIM_WORK_LIMIT_MS),
      );
    }

    at(START + CLAIM_WORK_LIMIT_MS);
    expect(task.getByKey(taskKey).claim?.state).toBe("expired");
    for (const call of [
      () => task.heartbeat(taskKey, agentA),
      () => task.claim({ taskKey, leaseMs: LEASE_MS }, agentA),
    ]) {
      expect(expectRefused(taskKey, call)).toMatchObject({
        kind: "conflict",
        facts: { key: taskKey, reason: "claim_limit", claimExpiresAt: START + CLAIM_WORK_LIMIT_MS },
      });
    }

    const workedAt = at(START + CLAIM_WORK_LIMIT_MS + MINUTE_MS);
    task.edit({ taskKey, title: "Back at it" }, agentA);
    expect(task.getByKey(taskKey).claim).toMatchObject({
      state: "live",
      worked_at: workedAt,
      expires_at: workedAt + LEASE_MS,
    });
    expect(task.heartbeat(taskKey, agentA).changed).toBe(true);
  });
});

test("ZINN-585, ZINN-682: archiving, closing moves and review moves release the claim under the acting actor", () => {
  withClaimStore((taskKey, projectId) => {
    const keys = [
      taskKey,
      ...["Done", "Cancelled", "Review"].map(
        (title) => task.create({ project_id: projectId, title }, alice).key,
      ),
    ];
    for (const key of keys) {
      task.claim({ taskKey: key, leaseMs: LEASE_MS }, agentA);
    }

    const archived = task.archive(keys[0]!, alice);
    task.move({ taskKey: keys[1]!, targetColumn: "Done" }, alice);
    const [cancelled] = task.moveMany({ taskKeys: [keys[2]!], targetColumn: "Cancelled" }, alice);
    const reviewed = task.move({ taskKey: keys[3]!, targetColumn: "Review" }, alice);

    expect(archived.claim).toBeNull();
    expect(cancelled!.task.claim).toBeNull();
    expect(reviewed.claim).toBeNull();
    expect(claimRows()).toEqual([]);
    for (const [key, cause] of [
      [keys[0]!, "archive"],
      [keys[1]!, "closed"],
      [keys[2]!, "closed"],
      [keys[3]!, "review"],
    ] as const) {
      expect(claimActivity(key).at(-1)).toMatchObject({
        action: "claim_release",
        actor_name: "Alice",
        actor_kind: "human",
        changes: { actor_session_id: "session-a", cause },
      });
    }
  });
});

test("ZINN-750: single and bulk releases return someone else's live claim, and no other", () => {
  withClaimStore((taskKey, projectId) => {
    const unclaimedKey = task.create({ project_id: projectId, title: "Unclaimed" }, alice).key;
    const claimAs = (actor: Actor) => {
      if (task.getByKey(taskKey).archived_at != null) {
        task.unarchive(taskKey, alice);
      }
      task.move({ taskKey, targetColumn: "Doing" }, alice);
      task.claim({ taskKey, leaseMs: LEASE_MS }, actor);
    };
    const releases = [
      ...["Review", "Done", "Cancelled"].flatMap((targetColumn) => [
        (actor: Actor) => task.move({ taskKey, targetColumn }, actor),
        (actor: Actor) =>
          task.moveMany({ taskKeys: [taskKey, unclaimedKey], targetColumn }, actor)[0]!,
      ]),
      (actor: Actor) => task.archive(taskKey, actor),
      (actor: Actor) => task.archiveMany([taskKey], actor)[0]!,
    ];

    for (const release of releases) {
      claimAs(agentA);
      expect(release(agentB).releasedClaim).toEqual({
        key: taskKey,
        actor_kind: "agent",
        actor_name: "Agent",
        actor_session_id: "session-a",
        actor_thread_id: null,
        claimed_at: START,
        expires_at: START + LEASE_MS,
      });
      // Repeating it changes nothing
      expect(release(agentB)).not.toHaveProperty("releasedClaim");

      claimAs(agentA);
      expect(release(agentA)).not.toHaveProperty("releasedClaim");

      claimAs(agentA);
      at(START + LEASE_MS);
      expect(release(agentB)).not.toHaveProperty("releasedClaim");
      at(START);
    }

    // An actor without a session cannot be compared with the holder
    claimAs(agentA);
    const incomparable: Actor = { name: "Agent", email: null, kind: "agent" };
    expect(task.archive(taskKey, incomparable).releasedClaim?.key).toBe(taskKey);
  });
});

test("ZINN-750: comment writes return the live claim someone else holds, which stays", () => {
  withClaimStore((taskKey) => {
    const commentKey = `${taskKey}#1`;
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    const held = { key: taskKey, actor_session_id: "session-a", expires_at: START + LEASE_MS };

    const created = comment.create({ taskKey, text: "One" }, agentB);
    expect(created.othersClaim).toMatchObject(held);
    const edited = comment.edit({ commentKey, text: "Two" }, agentB);
    expect(edited.othersClaim).toMatchObject(held);
    expect(comment.edit({ commentKey, text: "Two" }, agentB)).not.toHaveProperty("othersClaim");
    expect(comment.delete({ commentKey }, agentB).othersClaim).toMatchObject(held);
    expect(task.getByKey(taskKey).claim).toMatchObject({ state: "live", renewed_at: START });

    expect(comment.create({ taskKey, text: "Mine" }, agentA)).not.toHaveProperty("othersClaim");
    at(START + LEASE_MS);
    expect(comment.create({ taskKey, text: "Late" }, agentB)).not.toHaveProperty("othersClaim");
  });
});

test("ZINN-753: a new blocker or duplicate returns the live claim someone else holds on the source task", () => {
  withClaimStore((taskKey, projectId) => {
    const otherKey = task.create({ project_id: projectId, title: "Other" }, alice).key;
    const link = (
      relation_type: TaskRelationType,
      actor: Actor,
      [sourceTaskKey, targetTaskKey] = [taskKey, otherKey],
    ) => relation.create({ sourceTaskKey, targetTaskKey, relation_type, replace: true }, actor);
    const held = {
      key: taskKey,
      actor_kind: "agent" as const,
      actor_name: "Agent",
      actor_session_id: "session-a",
      actor_thread_id: null,
      claimed_at: START,
      expires_at: START + LEASE_MS,
    };
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);

    // Each creation after the first replaces the previous link
    expect(link("dependency", agentB).othersClaim).toEqual(held);
    expect(link("duplicate", agentB).othersClaim).toEqual(held);
    expect(link("dependency", agentB).othersClaim).toEqual(held);
    for (const relationType of ["subtask", "related"] as const) {
      expect(link(relationType, agentB)).not.toHaveProperty("othersClaim");
    }

    for (const relationType of ["dependency", "duplicate"] as const) {
      const reversed = link(relationType, agentB, [otherKey, taskKey]);
      expect(reversed).not.toHaveProperty("othersClaim");
      expect(link(relationType, agentA)).not.toHaveProperty("othersClaim");
    }
    expect(task.getByKey(taskKey).claim).toMatchObject({ state: "live" });

    at(START + LEASE_MS);
    for (const relationType of ["dependency", "duplicate"] as const) {
      const late = link(relationType, agentB);
      expect(late).not.toHaveProperty("othersClaim");
    }
  });
});

test("ZINN-753: a closed or archived blocker returns no claim, and a duplicate of it does", () => {
  withClaimStore((taskKey, projectId) => {
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);

    for (const [state, isOpen] of [
      ["Review", true],
      ["Done", false],
      ["Cancelled", false],
      ["archived", false],
    ] as const) {
      const targetTaskKey = task.create({ project_id: projectId, title: state }, alice).key;
      if (state === "archived") {
        task.archive(targetTaskKey, alice);
      } else {
        task.move({ taskKey: targetTaskKey, targetColumn: state }, alice);
      }

      const pair = { sourceTaskKey: taskKey, targetTaskKey, replace: true };
      const blocked = relation.create({ ...pair, relation_type: "dependency" }, agentB);
      expect(blocked.othersClaim?.key, state).toBe(isOpen ? taskKey : undefined);
      const duplicate = relation.create({ ...pair, relation_type: "duplicate" }, agentB);
      expect(duplicate.othersClaim?.key, state).toBe(taskKey);
    }
  });
});

test("ZINN-682: a move into a review column releases a live or expired claim once, and a move out creates none", () => {
  withClaimStore((taskKey, projectId) => {
    column.create({ projectKey: "APP", name: "Second review", category: "review" }, alice);
    const expiredKey = task.create({ project_id: projectId, title: "Expired" }, alice).key;
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    task.claim({ taskKey: expiredKey, leaseMs: LEASE_MS }, agentB);
    at(START + LEASE_MS);
    expect(task.getByKey(expiredKey).claim?.state).toBe("expired");

    const [live, expired] = task.moveMany(
      { taskKeys: [taskKey, expiredKey], targetColumn: "Review" },
      bob,
    );
    expect([live!.task.claim, expired!.task.claim]).toEqual([null, null]);
    for (const [key, session] of [
      [taskKey, "session-a"],
      [expiredKey, "session-b"],
    ] as const) {
      expect(claimActivity(key)).toMatchObject([
        { action: "claim" },
        {
          action: "claim_release",
          actor_name: "Bob",
          actor_kind: "human",
          changes: { actor_session_id: session, cause: "review" },
        },
      ]);
    }

    task.move({ taskKey, targetColumn: "Second review" }, agentA);
    task.move({ taskKey, targetColumn: "Doing" }, agentA);
    expect(claimRows()).toEqual([]);
    expect(claimActivity(taskKey)).toHaveLength(2);
  });
});

test("ZINN-585: deleting a task or its project removes the claim without a release record", () => {
  withClaimStore((taskKey, projectId) => {
    const other = task.create({ project_id: projectId, title: "Other" }, alice);
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    task.claim({ taskKey: other.key, leaseMs: LEASE_MS }, agentA);

    task.delete(taskKey, alice);
    expect(claimRows().map((row) => row.task_id)).toEqual([other.id]);
    project.delete("APP", alice);
    expect(claimRows()).toEqual([]);

    const releases = getDb().query("SELECT * FROM activity WHERE action = 'claim_release'").all();
    expect(releases).toEqual([]);
  });
});

test("ZINN-585: a holder with a stale expected value is refused with value_changed and the claim stays as it was", () => {
  withClaimStore((taskKey) => {
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    task.edit({ taskKey, title: "Changed" }, alice);
    const claimed = claimRows();
    at(START + MINUTE_MS);

    const failure = expectRefused(taskKey, () =>
      task.edit({ taskKey, title: "Mine", expected: { title: "Claimed" } }, agentA),
    );

    expect(failure).toMatchObject({
      kind: "conflict",
      facts: { reason: "value_changed", changedFields: ["title"] },
    });
    expect(claimRows()).toEqual(claimed);
  });
});

test("ZINN-585: every kind of task result carries the task's claim", () => {
  withClaimStore((taskKey, projectId) => {
    const other = task.create({ project_id: projectId, title: "Other" }, alice);
    relation.create(
      { sourceTaskKey: taskKey, targetTaskKey: other.key, relation_type: "related" },
      alice,
    );
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    const live = { state: "live", actor_session_id: "session-a" };
    const claimOf = (results: Array<{ key: string; claim: unknown }>) =>
      Object.fromEntries(
        results.map((result) => [result.key, result.claim == null ? null : "claimed"]),
      );
    const both = { [taskKey]: "claimed", [other.key]: null };

    expect(claimOf(task.getAll())).toEqual(both);
    expect(claimOf(task.getPage({ limit: 1 }).tasks)).toEqual({ [taskKey]: "claimed" });
    expect(claimOf(task.search({ query: "Claimed" }).tasks)).toEqual({ [taskKey]: "claimed" });
    expect(task.next()).toMatchObject({ key: other.key, claim: null });
    at(START + LEASE_MS);
    expect(task.next()).toMatchObject({
      key: taskKey,
      claim: { state: "expired", actor_session_id: "session-a" },
    });
    at(START);
    expect(task.getByKey(taskKey).claim).toMatchObject(live);
    expect(task.create({ project_id: projectId, title: "New" }, alice).claim).toBeNull();
    expect(task.edit({ taskKey, title: "Edited" }, agentA).task.claim).toMatchObject(live);
    label.create({ name: "bug" }, alice);
    expect(task.label.add({ taskKey, labelNames: ["bug"] }, agentA).task.claim).toMatchObject(live);
    expect(task.move({ taskKey, targetColumn: "TODO" }, agentA).claim).toMatchObject(live);
    expect(
      task.moveMany({ taskKeys: [taskKey], targetColumn: "Doing" }, agentA)[0]!.task.claim,
    ).toMatchObject(live);
    expect(task.order({ taskKey, direction: "top" }, agentA).task.claim).toMatchObject(live);
    expect(
      task.orderMany({ taskKeys: [taskKey], direction: "bottom" }, agentA)[0]!.task.claim,
    ).toMatchObject(live);
    expect(task.unarchive(taskKey, agentA).claim).toMatchObject(live);
    expect(task.unarchiveMany([taskKey], agentA)[0]!.task.claim).toMatchObject(live);

    const [related] = relation.getAll(taskKey, { include: { tasks: true } });
    expect(claimOf([related!.source!, related!.target!])).toEqual(both);
    const [conflict] = relation.getConflicts({
      sourceTaskKey: taskKey,
      targetTaskKey: other.key,
      relation_type: "dependency",
    });
    expect(claimOf([conflict!.source!, conflict!.target!])).toEqual(both);

    expect(task.archiveMany([taskKey], agentA)[0]!.task.claim).toBeNull();
    expect(task.deleteMany([other.key], agentA)[0]!.claim).toBeNull();
  });
});

test("ZINN-585: a task list reads its claims in one query", () => {
  withClaimStore((taskKey, projectId) => {
    for (const title of ["Second", "Third"]) {
      task.claim(
        { taskKey: task.create({ project_id: projectId, title }, alice).key, leaseMs: LEASE_MS },
        agentA,
      );
    }
    const reads = spyOn(dbClaim, "getByTaskIds");

    try {
      expect(task.getAll()).toHaveLength(3);
      expect(reads).toHaveBeenCalledTimes(1);
    } finally {
      reads.mockRestore();
    }
  });
});

test("ZINN-718 and ZINN-729: claim-selected lists and pages intersect all filters before pagination", () => {
  withTestStore(() => {
    at(START);
    const app = project.create({ key: "APP" }, alice);
    const other = project.create({ key: "OTHER" }, alice);
    label.create({ name: "selected" }, alice);
    const create = (
      projectId: string,
      title: string,
      columnName: string,
      selected: boolean,
      dueAt: number,
    ) =>
      task.create(
        {
          project_id: projectId,
          title,
          columnName,
          due_at: dueAt,
          labelNames: selected ? ["selected"] : [],
        },
        alice,
      );
    const absent = create(app.id, "Absent", "Backlog", true, START);
    const expired = create(app.id, "Expired", "Backlog", true, START);
    const first = create(app.id, "Live first", "Backlog", true, START);
    const second = create(app.id, "Live second", "Doing", false, START + HOUR_MS);
    const closed = create(app.id, "Live closed", "Done", true, START + HOUR_MS);
    const archived = create(app.id, "Live archived", "Doing", true, START);
    const elsewhere = create(other.id, "Live elsewhere", "Backlog", true, START);
    const absentClosed = create(app.id, "Absent closed", "Done", true, START + HOUR_MS);
    const absentArchived = create(app.id, "Absent archived", "Doing", true, START);
    const absentElsewhere = create(other.id, "Absent elsewhere", "Backlog", false, START);
    task.archive(absentArchived.key, alice);
    relation.create(
      { sourceTaskKey: absent.key, targetTaskKey: first.key, relation_type: "dependency" },
      alice,
    );

    task.claim({ taskKey: expired.key, leaseMs: MIN_CLAIM_LEASE_MS }, agentA);
    for (const match of [first, second, closed, archived, elsewhere]) {
      task.claim({ taskKey: match.key, leaseMs: LEASE_MS }, agentA);
    }
    // Archive normally releases a claim. Keep the claim in this fixture to exercise the intersection.
    getDb().query("UPDATE task SET archived_at = ? WHERE id = ?").run(START, archived.id);
    const now = at(START + MINUTE_MS);
    const before = claimRows();
    expect(task.getAll({ claimed: true }).map(({ key }) => key)).toEqual([
      first.key,
      second.key,
      closed.key,
      elsewhere.key,
    ]);
    expect(task.getAll({ unclaimed: true }).map(({ key }) => key)).toEqual([
      absent.key,
      expired.key,
      absentClosed.key,
      absentElsewhere.key,
    ]);
    expect(task.next({ projectKey: app.key, columnName: "Backlog" })?.key).toBe(expired.key);

    const selections: Array<TaskListInput> = [
      {},
      { projectKey: app.key },
      { columnName: "Backlog" },
      { labelNames: ["selected"] },
      { dueSince: START + HOUR_MS, dueUntil: START + HOUR_MS },
      { state: "open" },
      { state: "closed" },
      { archive: "archived" },
      { archive: "all" },
      {
        projectKey: app.key,
        columnName: "Backlog",
        labelNames: ["selected"],
        dueUntil: START,
        state: "open",
      },
    ];
    for (const filters of selections) {
      for (const sort of [undefined, "due", "activity"] as const) {
        const selection = { ...filters, sort };
        const unrestricted = task.getAll(selection);
        expect(task.getAll({ ...selection, claimed: false, unclaimed: false })).toEqual(
          unrestricted,
        );
        expect(task.getPage({ ...selection, claimed: false, unclaimed: false })).toEqual({
          tasks: unrestricted,
          hasMore: false,
        });
        for (const claimFilter of [
          { claimed: true, unclaimed: false },
          { claimed: false, unclaimed: true },
        ]) {
          const expected = unrestricted.filter(
            ({ claim }) => (claim?.state === "live") === claimFilter.claimed,
          );
          const selected = { ...selection, ...claimFilter };
          expect(task.getAll(selected)).toEqual(expected);
          expect(task.getAll({ ...selected, limit: 1 })).toEqual(expected.slice(0, 1));

          let startingAfter: string | undefined;
          for (let index = 0; index < Math.max(expected.length, 1); index++) {
            const page = task.getPage({ ...selected, limit: 1, startingAfter });
            expect(page.tasks).toEqual(expected.slice(index, index + 1));
            expect(page.hasMore).toBe(index + 1 < expected.length);
            expect(page.claimReadAt).toBe(now);
            expect(typeof page.nextCursor).toBe(page.hasMore ? "string" : "undefined");
            startingAfter = page.nextCursor;
          }
        }
      }
    }
    expect(claimRows()).toEqual(before);
  });
});

test("ZINN-718 and ZINN-729: claim-selected search filters exact pins, ranked text, archived counts and excerpts", () => {
  withTestStore(() => {
    at(START);
    const app = project.create({ key: "APP" }, alice);
    const other = project.create({ key: "OTHER" }, alice);
    label.create({ name: "selected" }, alice);
    const absent = task.create({ project_id: app.id, title: "needle" }, alice);
    const expired = task.create(
      {
        project_id: app.id,
        title: "needle expired",
        columnName: "Doing",
        due_at: START,
        labelNames: ["selected"],
      },
      alice,
    );
    const first = task.create(
      {
        project_id: app.id,
        title: "First live match",
        description: `needle ${absent.key} ${expired.key}`,
        labelNames: ["selected"],
        columnName: "Doing",
        due_at: START,
      },
      alice,
    );
    const second = task.create(
      { project_id: other.id, title: "Live elsewhere", description: "needle" },
      alice,
    );
    const archived = task.create({ project_id: app.id, title: "needle archive" }, alice);
    const archivedWithoutClaim = task.create(
      { project_id: app.id, title: "needle archive without claim" },
      alice,
    );
    task.archive(archivedWithoutClaim.key, alice);
    relation.create(
      { sourceTaskKey: absent.key, targetTaskKey: first.key, relation_type: "dependency" },
      alice,
    );
    const firstComment = comment.create({ taskKey: first.key, text: "needle evidence" }, alice);
    task.edit({ taskKey: absent.key, description: `See ${first.key}` }, alice);
    task.claim({ taskKey: expired.key, leaseMs: MIN_CLAIM_LEASE_MS }, agentA);
    for (const match of [first, second, archived]) {
      task.claim({ taskKey: match.key, leaseMs: LEASE_MS }, agentA);
    }
    getDb().query("UPDATE task SET archived_at = ? WHERE id = ?").run(START, archived.id);
    const now = at(START + MINUTE_MS);
    const ordinary = task.search({ query: "needle", includeMatches: true });
    const filtered = task.search({ query: "needle", includeMatches: true, claimed: true });
    expect(task.search({ query: "needle", includeMatches: true, claimed: false })).toEqual(
      ordinary,
    );
    expect(filtered.tasks).toEqual(ordinary.tasks.filter(({ claim }) => claim?.state === "live"));
    expect(filtered.tasks.map(({ key }) => key).sort()).toEqual([first.key, second.key]);
    expect(filtered.claimReadAt).toBe(now);
    expect(filtered.hiddenArchivedCount).toBe(1);
    expect(ordinary.hiddenArchivedCount).toBe(2);
    expect([...filtered.matchesByTaskId!.keys()].sort()).toEqual([first.id, second.id].sort());
    expect(filtered.matchesByTaskId!.get(first.id)).toEqual(
      ordinary.matchesByTaskId!.get(first.id),
    );
    expect(filtered.matchesByTaskId!.get(first.id)).toContainEqual({
      field: "comment",
      comment_key: firstComment.key,
      snippet: "needle evidence",
      highlights: [[0, 6]],
    });
    expect(task.search({ query: "needle", claimed: true, limit: 1 }).tasks).toEqual(
      filtered.tasks.slice(0, 1),
    );
    expect(task.search({ query: "needle", claimed: true, archive: "archived" })).toMatchObject({
      tasks: [{ key: archived.key }],
      hiddenArchivedCount: 0,
    });
    expect(
      task
        .search({ query: "needle", claimed: true, archive: "all" })
        .tasks.map(({ key }) => key)
        .sort(),
    ).toEqual([first.key, archived.key, second.key]);
    expect(
      task.search({
        query: "needle",
        claimed: true,
        projectKey: app.key,
        columnName: "Doing",
        labelNames: ["selected"],
        dueSince: START,
        dueUntil: START,
        limit: 1,
      }).tasks,
    ).toEqual([task.getByKey(first.key)]);

    for (const excludedPin of [absent, expired]) {
      const result = task.search({
        query: excludedPin.key,
        claimed: true,
        includeMatches: true,
        limit: 1,
      });
      expect(result.tasks.map(({ key }) => key)).toEqual([first.key]);
      expect(result.matchesByTaskId!.get(first.id)?.map(({ field }) => field)).toEqual([
        "description",
      ]);
    }
    const pinned = task.search({ query: first.key, claimed: true, includeMatches: true });
    expect(pinned.tasks).toEqual([task.getByKey(first.key)]);
    expect(pinned.matchesByTaskId!.get(first.id)).toEqual([
      { field: "key", snippet: first.key, highlights: [[0, first.key.length]] },
    ]);
    expect(task.search({ query: first.key, claimed: true, projectKey: other.key }).tasks).toEqual(
      [],
    );
    expect(task.search({ query: archived.key, claimed: true }).hiddenArchivedCount).toBe(1);

    expect(task.search({ query: "needle", includeMatches: true, unclaimed: false })).toEqual(
      ordinary,
    );
    const unclaimed = task.search({ query: "needle", includeMatches: true, unclaimed: true });
    expect(unclaimed.tasks).toEqual(ordinary.tasks.filter(({ claim }) => claim?.state !== "live"));
    expect(unclaimed.tasks.map(({ key }) => key).sort()).toEqual([absent.key, expired.key]);
    expect(unclaimed.claimReadAt).toBe(now);
    expect(unclaimed.hiddenArchivedCount).toBe(
      ordinary.hiddenArchivedCount - filtered.hiddenArchivedCount,
    );
    expect(unclaimed.matchesByTaskId).toEqual(
      new Map(unclaimed.tasks.map(({ id }) => [id, ordinary.matchesByTaskId!.get(id)!])),
    );
    expect(task.search({ query: "needle", unclaimed: true, limit: 1 }).tasks).toEqual(
      unclaimed.tasks.slice(0, 1),
    );
    expect(task.search({ query: "needle", unclaimed: true, archive: "archived" })).toMatchObject({
      tasks: [{ key: archivedWithoutClaim.key, claim: null }],
      hiddenArchivedCount: 0,
    });
    const selections = [
      { archive: "all" as const },
      { projectKey: app.key },
      { projectKey: other.key },
      { columnName: "Doing", labelNames: ["selected"], dueSince: START, dueUntil: START },
    ];
    for (const selection of selections) {
      const unrestricted = task.search({ query: "needle", ...selection });
      const expected = unrestricted.tasks.filter(({ claim }) => claim?.state !== "live");
      expect(task.search({ query: "needle", unclaimed: true, ...selection }).tasks).toEqual(
        expected,
      );
    }
    expect(
      task.search({
        query: "needle",
        projectKey: app.key,
        unclaimed: true,
        columnName: "Doing",
        labelNames: ["selected"],
        dueSince: START,
        dueUntil: START,
        limit: 1,
      }).tasks,
    ).toEqual([task.getByKey(expired.key)]);

    const excludedPin = task.search({
      query: first.key,
      unclaimed: true,
      includeMatches: true,
      limit: 1,
    });
    expect(excludedPin.tasks).toEqual([task.getByKey(absent.key)]);
    expect(excludedPin.matchesByTaskId!.get(absent.id)?.map(({ field }) => field)).toEqual([
      "description",
    ]);
    for (const match of [absent, expired]) {
      const pinned = task.search({ query: match.key, unclaimed: true, includeMatches: true });
      expect(pinned.tasks).toEqual([task.getByKey(match.key)]);
      expect(pinned.matchesByTaskId!.get(match.id)).toEqual([
        { field: "key", snippet: match.key, highlights: [[0, match.key.length]] },
      ]);
      expect(
        task.search({ query: match.key, unclaimed: true, projectKey: other.key }).tasks,
      ).toEqual([]);
    }
    expect(task.search({ query: archived.key, unclaimed: true }).hiddenArchivedCount).toBe(0);
    expect(
      task.search({ query: archivedWithoutClaim.key, unclaimed: true }).hiddenArchivedCount,
    ).toBe(1);
  });
});

test("ZINN-719: holder selection matches effective IDs and applies the ownership matcher to actors", () => {
  withTestStore(() => {
    at(START);
    const app = project.create({ key: "APP" }, alice);
    const other = project.create({ key: "OTHER" }, alice);
    const root: Actor = { ...agentA, sessionId: "S1", threadId: "T1" };
    const delegated: Actor = { ...root, threadId: "T2" };
    const differentSession: Actor = { ...root, sessionId: "S2" };
    const threadOnly: Actor = { ...root, sessionId: undefined };
    const createClaimed = (title: string, holder: Actor, projectId = app.id) => {
      const { key } = task.create({ project_id: projectId, title: `Needle ${title}` }, alice);
      task.claim({ taskKey: key, leaseMs: LEASE_MS }, holder);
      return key;
    };

    task.create({ project_id: app.id, title: "Needle absent" }, alice);
    const expired = task.create({ project_id: app.id, title: "Needle expired" }, alice);
    task.claim({ taskKey: expired.key, leaseMs: MIN_CLAIM_LEASE_MS }, root);
    const rootKey = createClaimed("root", root);
    const delegatedKey = createClaimed("delegated", delegated);
    const differentKey = createClaimed("different session", differentSession);
    const threadKey = createClaimed("thread only", threadOnly);
    const sharedIdKey = createClaimed("matching thread ID", { ...threadOnly, threadId: "S1" });
    const literalAliasKey = createClaimed("literal alias", { ...root, sessionId: "@me" });
    const humanKey = createClaimed("human", alice);
    const otherKey = createClaimed("elsewhere", root, other.id);
    const now = at(START + MINUTE_MS);
    const before = claimRows();

    const selections: Array<[string | Actor, Array<string>]> = [
      [root, [rootKey, delegatedKey, threadKey, otherKey]],
      [delegated, [rootKey, delegatedKey, otherKey]],
      [differentSession, [differentKey, threadKey]],
      [threadOnly, [threadKey]],
      [{ ...root, threadId: undefined }, [rootKey, delegatedKey, otherKey]],
      [{ ...root, name: "Renamed" }, [rootKey, delegatedKey, threadKey, otherKey]],
      [{ ...root, sessionId: undefined, threadId: undefined }, []],
      [alice, [humanKey]],
      [{ ...alice, sessionId: "unmatched-session" }, [humanKey]],
      [bob, []],
      [{ ...root, name: "Alice", sessionId: "S3", threadId: "T3" }, []],
      ["S1", [rootKey, delegatedKey, sharedIdKey, otherKey]],
      ["T1", [threadKey]],
      ["T2", []],
      ["S2", [differentKey]],
      ["@me", [literalAliasKey]],
      ["s1", []],
      ["S", []],
      [" S1 ", []],
      ["Agent", []],
      ["Alice", []],
    ];

    for (const [claimedBy, expected] of selections) {
      const keys = (matches: Array<{ key: string }>) => matches.map(({ key }) => key).sort();
      const listed = task.getAll({ claimedBy });
      expect(keys(listed)).toEqual([...expected].sort());
      expect(listed.every(({ claim }) => claim?.state === "live")).toBe(true);
      expect(task.getAll({ claimedBy, claimed: false })).toEqual(listed);
      expect(task.getAll({ claimedBy, claimed: true })).toEqual(listed);
      expect(task.getPage({ claimedBy })).toEqual({
        tasks: listed,
        hasMore: false,
        claimReadAt: now,
      });
      const searched = task.search({ query: "Needle", claimedBy });
      expect(keys(searched.tasks)).toEqual([...expected].sort());
      expect(searched.claimReadAt).toBe(now);
    }

    expect(() => task.getAll({ claimedBy: "" })).toThrow();
    expect(() => task.getPage({ claimedBy: { ...root, sessionId: "" } })).toThrow();
    expect(() => task.search({ query: "Needle", claimedBy: "" })).toThrow();
    expect(claimRows()).toEqual(before);
  });
});

test("ZINN-719: holder selection composes with list and search filters before limits and exact-key pins", () => {
  withTestStore(() => {
    at(START);
    const app = project.create({ key: "APP" }, alice);
    const other = project.create({ key: "OTHER" }, alice);
    label.create({ name: "selected" }, alice);
    const excluded = task.create(
      { project_id: app.id, title: "Needle", labelNames: ["selected"], due_at: START },
      alice,
    );
    const first = task.create(
      {
        project_id: app.id,
        title: "First live match",
        description: `needle ${excluded.key}`,
        labelNames: ["selected"],
        due_at: START,
      },
      alice,
    );
    const second = task.create(
      {
        project_id: app.id,
        title: "Second live needle",
        columnName: "Doing",
        due_at: START + HOUR_MS,
      },
      alice,
    );
    const archived = task.create(
      { project_id: app.id, title: "Needle archived", due_at: START },
      alice,
    );
    const closed = task.create(
      { project_id: app.id, title: "Needle closed", columnName: "Done", due_at: START },
      alice,
    );
    const elsewhere = task.create({ project_id: other.id, title: "Needle elsewhere" }, alice);
    const firstComment = comment.create({ taskKey: first.key, text: "needle evidence" }, alice);
    task.claim({ taskKey: excluded.key, leaseMs: LEASE_MS }, agentB);
    for (const match of [first, second, archived, closed, elsewhere]) {
      task.claim({ taskKey: match.key, leaseMs: LEASE_MS }, agentA);
    }
    // Archive normally releases a claim. Keep the claim in this fixture to exercise the intersection.
    getDb().query("UPDATE task SET archived_at = ? WHERE id = ?").run(START, archived.id);
    const claimedBy = agentA.sessionId!;
    const now = at(START + MINUTE_MS);

    const selections: Array<TaskListInput> = [
      {},
      { projectKey: app.key },
      { columnName: "Doing" },
      { labelNames: ["selected"] },
      { dueSince: START + HOUR_MS, dueUntil: START + HOUR_MS },
      { archive: "archived" },
      { archive: "all" },
      { state: "open" },
      { state: "closed" },
    ];
    for (const filters of selections) {
      for (const sort of [undefined, "due", "activity"] as const) {
        const selection = { ...filters, sort };
        const expected = task
          .getAll(selection)
          .filter(({ claim }) => claim?.actor_session_id === claimedBy);
        expect(task.getAll({ ...selection, claimedBy })).toEqual(expected);
        expect(task.getAll({ ...selection, claimedBy, limit: 1 })).toEqual(expected.slice(0, 1));
        let startingAfter: string | undefined;
        for (let index = 0; index < Math.max(expected.length, 1); index++) {
          const page = task.getPage({ ...selection, claimedBy, limit: 1, startingAfter });
          expect(page.tasks).toEqual(expected.slice(index, index + 1));
          expect(page.hasMore).toBe(index + 1 < expected.length);
          expect(page.claimReadAt).toBe(now);
          expect(typeof page.nextCursor).toBe(page.hasMore ? "string" : "undefined");
          startingAfter = page.nextCursor;
        }
      }
    }

    const ordinary = task.search({ query: "needle", includeMatches: true });
    const filtered = task.search({ query: "needle", claimedBy, includeMatches: true });
    expect(filtered.tasks).toEqual(ordinary.tasks.filter(({ key }) => key !== excluded.key));
    expect(filtered.claimReadAt).toBe(now);
    expect(filtered.hiddenArchivedCount).toBe(1);
    expect([...filtered.matchesByTaskId!.keys()].sort()).toEqual(
      filtered.tasks.map(({ id }) => id).sort(),
    );
    expect(filtered.matchesByTaskId!.get(first.id)).toEqual(
      ordinary.matchesByTaskId!.get(first.id),
    );
    expect(filtered.matchesByTaskId!.get(first.id)).toContainEqual({
      field: "comment",
      comment_key: firstComment.key,
      snippet: "needle evidence",
      highlights: [[0, 6]],
    });
    expect(task.search({ query: "needle", claimedBy, limit: 1 }).tasks).toEqual(
      filtered.tasks.slice(0, 1),
    );
    expect(
      task.search({
        query: "needle",
        claimedBy,
        projectKey: app.key,
        labelNames: ["selected"],
        columnName: "Backlog",
        dueSince: START,
        dueUntil: START,
        limit: 1,
      }).tasks,
    ).toEqual([task.getByKey(first.key)]);
    expect(task.search({ query: "needle", claimedBy: agentB }).hiddenArchivedCount).toBe(0);
    expect(task.search({ query: "needle", claimedBy, archive: "archived" }).tasks).toEqual([
      task.getByKey(archived.key),
    ]);

    const excludedPin = task.search({
      query: excluded.key,
      claimedBy,
      includeMatches: true,
      limit: 1,
    });
    expect(excludedPin.tasks).toEqual([task.getByKey(first.key)]);
    expect(excludedPin.matchesByTaskId!.get(first.id)?.map(({ field }) => field)).toEqual([
      "description",
    ]);
    const includedPin = task.search({ query: first.key, claimedBy: agentA, includeMatches: true });
    expect(includedPin.tasks).toEqual([task.getByKey(first.key)]);
    expect(includedPin.matchesByTaskId!.get(first.id)).toEqual([
      { field: "key", snippet: first.key, highlights: [[0, first.key.length]] },
    ]);
    expect(task.search({ query: first.key, claimedBy, projectKey: other.key }).tasks).toEqual([]);
  });
});

test("ZINN-729: mutually exclusive claim inputs are rejected by list, page and search", () => {
  withClaimStore((taskKey) => {
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    for (const filters of [
      { unclaimed: true, claimed: true },
      { unclaimed: true, claimedBy: agentA },
      { unclaimed: true, claimedBy: "absent-holder", claimed: false },
    ]) {
      for (const read of [
        () => task.getAll(filters),
        () => task.getPage(filters),
        () => task.search({ query: taskKey, ...filters }),
      ]) {
        expect(failureOf(read)).toMatchObject({ kind: "input", facts: { field: ["unclaimed"] } });
      }
    }

    const allowed = { claimed: true, claimedBy: agentA, unclaimed: false };
    expect(task.getAll(allowed)).toEqual([task.getByKey(taskKey)]);
    expect(task.getPage(allowed).tasks).toEqual(task.getAll(allowed));
    expect(task.search({ query: taskKey, ...allowed }).tasks).toEqual(task.getAll(allowed));
  });
});

test("ZINN-718 and ZINN-729: claim filtering, returned state and read time agree across lease and work-limit expiry", () => {
  withClaimStore((taskKey, projectId) => {
    const working = task.create({ project_id: projectId, title: "Claimed work" }, alice);
    const leaseExpiresAt = START + LEASE_MS;
    task.claim({ taskKey, leaseMs: LEASE_MS }, agentA);
    task.claim({ taskKey: working.key, leaseMs: CLAIM_WORK_LIMIT_MS }, agentB);
    at(START + CLAIM_WORK_LIMIT_MS - MINUTE_MS);
    task.heartbeat(working.key, agentB);
    const workExpiresAt = START + CLAIM_WORK_LIMIT_MS;
    const stored = claimRows();

    for (const [key, expiresAt, holder] of [
      [taskKey, leaseExpiresAt, agentA],
      [working.key, workExpiresAt, agentB],
    ] as const) {
      for (const filters of [
        { claimed: true },
        { claimedBy: holder },
        { claimedBy: holder.sessionId! },
        { unclaimed: true },
      ]) {
        const readList = () => ({ tasks: task.getAll(filters) });
        const readPage = () => task.getPage(filters);
        const readSearch = () => task.search({ query: key, ...filters });
        const readTextSearch = () => task.search({ query: "Claimed", ...filters });
        for (const read of [readList, readPage, readSearch, readTextSearch]) {
          // Simulate time passing between selection and claim attachment.
          const clock = spyOn(Date, "now")
            .mockReturnValueOnce(expiresAt - 1)
            .mockReturnValue(expiresAt);
          try {
            const result = read();
            if (filters.unclaimed) {
              expect(result.tasks.map((match) => match.key)).not.toContain(key);
            } else {
              expect(result.tasks.find((match) => match.key === key)?.claim).toMatchObject({
                state: "live",
                expires_at: expiresAt,
              });
            }
            if ("claimReadAt" in result) {
              expect(result.claimReadAt).toBe(expiresAt - 1);
            }
            const atExpiry = read();
            if (filters.unclaimed) {
              expect(atExpiry.tasks.find((match) => match.key === key)?.claim).toMatchObject({
                state: "expired",
                expires_at: expiresAt,
              });
              if ("claimReadAt" in atExpiry) {
                expect(atExpiry.claimReadAt).toBe(expiresAt);
              }
            } else {
              expect(atExpiry.tasks.map((match) => match.key)).not.toContain(key);
            }
          } finally {
            clock.mockRestore();
          }
        }
      }
    }
    expect(claimRows()).toEqual(stored);
  });
});

test("ZINN-585: hooks receive the claim actions", () => {
  withTestStore((directory) => {
    writeFileSync(
      join(directory, "settings.json"),
      JSON.stringify({ hooks: { log: { command: recordingHookCommand(directory, "log") } } }),
    );
    withEnvironment({ ZINN_DIR: directory }, () => {
      const app = project.create({ key: "APP" }, alice);
      const { key } = task.create({ project_id: app.id, title: "Hooked" }, alice);
      task.claim({ taskKey: key, leaseMs: LEASE_MS }, agentA);
      task.claim({ taskKey: key, leaseMs: LEASE_MS, force: true }, agentB);
      task.heartbeat(key, agentB);
      task.release(key, agentB);
    });

    const actions = readFileSync(join(directory, "log.stdin"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).action);
    expect(actions.slice(-4)).toEqual(["claim", "claim_take", "claim_heartbeat", "claim_release"]);
  });
});

test("ZINN-585: of eight concurrent claims on one task from separate processes, one succeeds", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zinn-claims-"));

  try {
    const taskKey = withEnvironment({ ZINN_DIR: directory }, () => {
      const app = project.create({ key: "APP" }, alice);
      return task.create({ project_id: app.id, title: "Contended" }, alice).key;
    });
    const indexPath = JSON.stringify(join(import.meta.dir, "../index.ts"));
    const children = Array.from({ length: CONCURRENT_CLAIMS }, (_, index) =>
      Bun.spawn(
        [
          process.execPath,
          "--eval",
          `
        const core = await import(${indexPath});
        const actor = { name: "Agent", email: null, kind: "agent", sessionId: "session-${index}" };
        try {
          core.task.claim({ taskKey: ${JSON.stringify(taskKey)}, leaseMs: ${LEASE_MS} }, actor);
          console.log(JSON.stringify({ claimed: true }));
        } catch (error) {
          console.log(JSON.stringify({ claimed: false, reason: error.facts?.reason ?? error.message }));
        }
      `,
        ],
        { env: { ...process.env, ZINN_DIR: directory }, stdout: "pipe", stderr: "pipe" },
      ),
    );

    const outcomes = [];
    for (const child of children) {
      expect(await new Response(child.stderr).text()).toBe("");
      expect(await child.exited).toBe(0);
      outcomes.push(JSON.parse(await new Response(child.stdout).text()));
    }

    expect(outcomes.filter((outcome) => outcome.claimed)).toHaveLength(1);
    expect(outcomes.filter((outcome) => !outcome.claimed)).toEqual(
      Array.from({ length: CONCURRENT_CLAIMS - 1 }, () => ({ claimed: false, reason: "claimed" })),
    );
    withEnvironment({ ZINN_DIR: directory }, () => {
      expect(claimRows()).toHaveLength(1);
      expect(claimActivity(taskKey).map((event) => event.action)).toEqual(["claim"]);
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);

test.each([BASELINE_VERSION, taskClaimMigration.version - 1])(
  "ZINN-585 and ZINN-718: reads on schema %i without claims, opened read-only, return no claims",
  (version) => {
    const home = mkdtempSync(join(tmpdir(), "zinn-claim-home-"));

    try {
      const { dataDirectory, databasePath } = storagePaths(join(home, ".zinn"));
      mkdirSync(dataDirectory, { recursive: true });
      const db = openDatabase(databasePath);
      try {
        db.exec("PRAGMA journal_mode = WAL");
        seedBaseline(db);
        upgradeSchema(
          db,
          MIGRATIONS.filter((migration) => migration.version <= version),
        );
      } finally {
        db.close();
      }

      withEnvironment({ HOME: home, ZINN_DIR: undefined }, () => {
        expect(task.getAll().map((match) => match.claim)).toEqual([null, null, null]);
        expect(task.getPage({ archive: "all" }).tasks.map((match) => match.claim)).toEqual([
          null,
          null,
          null,
        ]);
        expect(task.getByKey("APP-1").claim).toBeNull();
        expect(task.next()?.claim).toBeNull();
        expect(task.search({ query: "First" }).tasks.map((match) => match.claim)).toEqual([null]);
        expect(task.getAll({ claimed: true })).toEqual([]);
        expect(task.getPage({ archive: "all", claimed: true })).toMatchObject({
          tasks: [],
          hasMore: false,
        });
        expect(task.getAll({ claimed: true, sort: "due", dueSince: START })).toEqual([]);
        expect(task.getPage({ claimed: true, sort: "due", dueSince: START })).toMatchObject({
          tasks: [],
          hasMore: false,
        });
        expect(task.search({ query: "First", claimed: true })).toMatchObject({
          tasks: [],
          hiddenArchivedCount: 0,
        });
        expect(task.search({ query: "APP-1", claimed: true, includeMatches: true })).toMatchObject({
          tasks: [],
          hiddenArchivedCount: 0,
          matchesByTaskId: new Map(),
        });
        expect(task.getAll({ unclaimed: true })).toEqual(task.getAll());
        expect(task.getPage({ unclaimed: true, archive: "all" }).tasks).toEqual(
          task.getPage({ archive: "all" }).tasks,
        );
        expect(task.getPage({ unclaimed: true, limit: 1 })).toMatchObject({
          ...task.getPage({ limit: 1 }),
          claimReadAt: expect.any(Number),
        });
        for (const query of ["First", "APP-1"]) {
          expect(task.search({ query, unclaimed: true, includeMatches: true })).toMatchObject({
            ...task.search({ query, includeMatches: true }),
            claimReadAt: expect.any(Number),
          });
        }
        for (const claimedBy of [agentA, agentA.sessionId!]) {
          expect(task.getAll({ claimedBy })).toEqual([]);
          expect(task.getPage({ claimedBy })).toMatchObject({ tasks: [], hasMore: false });
          expect(task.search({ query: "First", claimedBy })).toMatchObject({
            tasks: [],
            hiddenArchivedCount: 0,
          });
          expect(task.search({ query: "APP-1", claimedBy, includeMatches: true })).toMatchObject({
            tasks: [],
            hiddenArchivedCount: 0,
            matchesByTaskId: new Map(),
          });
        }
        expect(relation.getAll("APP-1", { include: { tasks: true } })[0]!.source!.claim).toBeNull();
        expect(
          failureOf(() => task.claim({ taskKey: "APP-1", leaseMs: LEASE_MS }, alice)),
        ).toMatchObject({
          facts: { reason: "older_database" },
        });
      });
      expect(existsSync(join(home, ".zinn", "backups"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
