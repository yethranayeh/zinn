import type { ClaimedTask } from "../src/inspector/references";

import { expect, test } from "bun:test";

import { ClaimNotices } from "../src/inspector/claim-notices";

const minute = 60_000;
const now = 1_800_000_000_000;
const task: ClaimedTask = {
  id: "task-id",
  key: "APP-1",
  claim: {
    state: "live",
    ownership: "chat",
    holder: "codex (agent)",
    sessionId: "chat-one",
    threadId: "chat-one",
    claimedAt: now,
    expiresAt: now + minute,
    leaseMs: minute,
  },
};

test("a short held lease warns on the local clock and renews past the old warning and expiry", () => {
  const notices = new ClaimNotices();
  notices.observe("scope", [task], now);
  expect(notices.update(now)).toEqual({ notices: [], nextAt: now + 54_000 });
  expect(notices.update(now + 54_000)).toMatchObject({
    notices: [{ key: "APP-1", kind: "expiring", expiresAt: now + minute }],
    nextAt: now + minute,
  });

  const renewed = { ...task, claim: { ...task.claim, expiresAt: now + 2 * minute } };
  notices.observe("scope", [renewed], now + 55_000);
  expect(notices.update(now + minute)).toEqual({ notices: [], nextAt: now + 114_000 });
  expect(notices.update(now + 114_000).notices).toMatchObject([{ kind: "expiring" }]);
  expect(notices.update(now + 2 * minute)).toMatchObject({
    notices: [{ id: task.id, key: task.key, kind: "expired", expiresAt: renewed.claim.expiresAt }],
    nextAt: Infinity,
  });
  const expired = { ...renewed, claim: { ...renewed.claim, state: "expired" as const } };
  const afterExpiry = now + 2 * minute + 1;
  const seen = notices.update(afterExpiry);
  notices.observe("scope", [expired], afterExpiry);
  expect(notices.update(afterExpiry)).toEqual(seen);

  notices.observe("another-scope", [expired], afterExpiry);
  expect(notices.update(afterExpiry).notices).toEqual([]);
});

test("another holder raises a takeover notice only for a previously held claim", () => {
  const notices = new ClaimNotices();
  const taken = {
    ...task,
    claim: {
      ...task.claim,
      ownership: "other" as const,
      sessionId: "chat-two",
      claimedAt: now + 1,
    },
  };
  const unrelated = { ...taken, id: "unrelated-task-id", key: "APP-2" };
  notices.observe("scope", [task, unrelated], now);
  expect(notices.taskIds()).toEqual([task.id]);
  expect(notices.update(now).notices).toEqual([]);

  notices.observe("scope", [taken, unrelated], now + 1);
  const takeover = notices.update(now + 1);
  expect(takeover).toMatchObject({ notices: [{ key: task.key, kind: "taken_over" }] });
  notices.observe("scope", [taken, unrelated], now + 2);
  expect(notices.update(now + 2)).toEqual(takeover);

  notices.observe("other-chat-or-store", [taken, unrelated], now + 3);
  expect(notices.update(now + 3).notices).toEqual([]);

  notices.observe("scope", [task], now + 4);
  notices.observe("scope", [], now + 5);
  expect(notices.taskIds()).toEqual([]);
  expect(notices.update(now + minute)).toEqual({ notices: [], nextAt: Infinity });
  notices.observe("scope", [taken], now + 6);
  expect(notices.update(now + 6).notices).toEqual([]);
});
