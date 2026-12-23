import type { Actor } from "./types";

import { afterEach, expect, setSystemTime, test } from "bun:test";

import { project, task } from "../index";
import { getDb } from "./db";
import { withTestStore } from "./testing";

const START = Date.UTC(2026, 11, 1);
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const FOLDER = "/work/app";

const agent = { name: "Agent", email: null, kind: "agent", directory: FOLDER } as const;
const agentA: Actor = { ...agent, sessionId: "session-a" };
const agentB: Actor = { ...agent, sessionId: "session-b" };
const threadOnly: Actor = { ...agent, threadId: "thread-1" };
const alice: Actor = { name: "Alice", email: null, kind: "human", directory: FOLDER };

afterEach(() => {
  setSystemTime();
});

/** A store with tasks APP-1, APP-2 and OTHER-1, created at START */
function withTasks(check: () => void) {
  withTestStore(() => {
    setSystemTime(new Date(START));
    const app = project.create({ key: "APP" }, alice);
    const other = project.create({ key: "OTHER" }, alice);
    task.create({ project_id: app.id, title: "One" }, alice);
    task.create({ project_id: app.id, title: "Two" }, alice);
    task.create({ project_id: other.id, title: "Elsewhere" }, alice);
    check();
  });
}

function claim(taskKey: string, actor: Actor, options: { force?: boolean } = {}) {
  task.claim({ taskKey, leaseMs: HOUR_MS, ...options }, actor);
}

function nearbyKeys(actor: Actor) {
  return task.nearbyClaims(actor).map((entry) => entry.key);
}

test("ZINN-720: nearby claims are others' live claims from the same directory, in every project", () => {
  withTasks(() => {
    claim("APP-1", agentA);
    claim("OTHER-1", alice);
    claim("APP-2", agentB);

    expect(task.nearbyClaims(agentB)).toEqual([
      {
        key: "APP-1",
        actor_kind: "agent",
        actor_name: "Agent",
        actor_session_id: "session-a",
        actor_thread_id: null,
        claimed_at: START,
        expires_at: START + HOUR_MS,
      },
      {
        key: "OTHER-1",
        actor_kind: "human",
        actor_name: "Alice",
        actor_session_id: null,
        actor_thread_id: null,
        claimed_at: START,
        expires_at: START + HOUR_MS,
      },
    ]);

    // The end of the lease is no longer live
    setSystemTime(new Date(START + HOUR_MS));
    expect(nearbyKeys(agentB)).toEqual([]);
  });
});

test("ZINN-720: only an exactly equal directory is nearby, and a missing one never matches", () => {
  withTasks(() => {
    claim("APP-1", agentA);
    claim("APP-2", { ...agentA, directory: null });

    for (const directory of [`${FOLDER}/src`, "/work", `${FOLDER}/`, null, undefined]) {
      expect(nearbyKeys({ ...agentB, directory })).toEqual([]);
    }
    expect(nearbyKeys(agentB)).toEqual(["APP-1"]);
  });
});

test("ZINN-720: the directory is that of the newest claim or takeover, not of a renewal or another change", () => {
  withTasks(() => {
    claim("APP-1", { ...agentA, directory: "/elsewhere" });
    task.heartbeat("APP-1", agentA);
    task.edit({ taskKey: "APP-1", title: "Renamed" }, agentA);
    claim("APP-1", agentA);
    expect(nearbyKeys(agentB)).toEqual([]);

    setSystemTime(new Date(START + MINUTE_MS));
    claim("APP-1", alice, { force: true });
    expect(nearbyKeys(agentB)).toEqual(["APP-1"]);
    expect(task.nearbyClaims(agentB)[0]!.claimed_at).toBe(START + MINUTE_MS);
  });
});

test("ZINN-720: activity without a claim and a released claim are not nearby", () => {
  withTasks(() => {
    claim("APP-1", agentA);
    task.release("APP-1", agentA);
    task.edit({ taskKey: "APP-2", title: "Changed" }, agentA);

    expect(nearbyKeys(agentB)).toEqual([]);
  });
});

test("ZINN-720: a holder that cannot be compared with the caller counts as someone else", () => {
  withTasks(() => {
    claim("APP-1", agentA);
    claim("APP-2", threadOnly);

    expect(nearbyKeys(threadOnly)).toEqual(["APP-1"]);
    expect(nearbyKeys(agentA)).toEqual(["APP-2"]);
    expect(nearbyKeys({ ...agentA, threadId: "thread-1" })).toEqual([]);
  });
});

test("ZINN-720: a read-only version 7 database, whose activity has no directories, has no nearby claims", () => {
  withTasks(() => {
    claim("APP-1", agentA);
    getDb().exec("ALTER TABLE activity DROP COLUMN actor_directory");
    getDb().exec("PRAGMA user_version = 7");
    getDb().exec("PRAGMA query_only = ON");

    expect(nearbyKeys(agentB)).toEqual([]);
  });
});
