import type { LeftHeldRecord } from "./claim-notices.ts";
import type { TaskClaim } from "./types.ts";

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { TEST_ENVIRONMENT } from "../../../../scripts/test-isolation.ts";
import {
  CLEARED_HOLDER,
  EARLIER_HOLDER,
  WARN_LEAD_MAX_MS,
  claimAlertId,
  claimAlertText,
  claimAlerts,
  heldNoticeText,
  isLeftHeldOver,
  leftHeldRecordOf,
  liveHeldClaims,
  stillHeldClaims,
  warnLeadMs,
} from "./claim-notices.ts";
import { formatLocalTime } from "./detail.ts";
import { parseTasks } from "./snapshot.ts";

const LEASE = 30 * 60_000;
const NOW = 1_800_000_000_000;
const EXPIRES = NOW + LEASE;
const FAMILY = new Set(["ses_root", "ses_child"]);

function claim(over: Partial<TaskClaim> = {}): TaskClaim {
  return {
    state: "live",
    sessionId: "ses_root",
    threadId: null,
    renewedAt: NOW,
    leaseMs: LEASE,
    expiresAt: EXPIRES,
    ...over,
  };
}

function board(
  entries: Record<string, TaskClaim | null> = { "ZTP-1": claim() },
): Map<string, { claim: TaskClaim | null }> {
  return new Map(Object.entries(entries).map(([key, value]) => [key, { claim: value }]));
}

test("warning lead: a tenth of a short lease, at least one mark-clock tick, up to five minutes", () => {
  expect(warnLeadMs(60_000)).toBe(30_000);
  expect(warnLeadMs(2 * 60_000)).toBe(30_000);
  expect(warnLeadMs(30 * 60_000)).toBe(3 * 60_000);
  expect(warnLeadMs(60 * 60_000)).toBe(WARN_LEAD_MAX_MS);
  expect(warnLeadMs(null)).toBe(WARN_LEAD_MAX_MS);
  expect(warnLeadMs(0)).toBe(WARN_LEAD_MAX_MS);
  expect(warnLeadMs(-60_000)).toBe(WARN_LEAD_MAX_MS);
});

test("an alert waits for the warning lead and does not repeat once done", () => {
  const tasks = board();
  const warningAt = EXPIRES - 3 * 60_000;
  expect(claimAlerts(tasks, FAMILY, warningAt - 1, NOW, new Set())).toEqual([]);
  const due = claimAlerts(tasks, FAMILY, warningAt, NOW, new Set());
  expect(due).toEqual([{ kind: "expiring", key: "ZTP-1", expiresAt: EXPIRES, at: warningAt }]);
  const done = new Set([claimAlertId(due[0]!)]);
  expect(claimAlerts(tasks, FAMILY, warningAt, NOW, done)).toEqual([]);
});

test("an expired claim is named once at its expiry", () => {
  const done = new Set([`expiring:ZTP-1:${EXPIRES}`]);
  const expired = claimAlerts(board(), FAMILY, EXPIRES, NOW, done);
  expect(expired).toEqual([{ kind: "expired", key: "ZTP-1", expiresAt: EXPIRES, at: EXPIRES }]);
  done.add(claimAlertId(expired[0]!));
  expect(claimAlerts(board(), FAMILY, EXPIRES + 1, NOW, done)).toEqual([]);
});

test("alerts never name another holder, a released claim or a taken-over one", () => {
  const otherSession = board({ "ZTP-1": claim({ sessionId: "ses_other" }) });
  const otherThread = board({ "ZTP-1": claim({ sessionId: null, threadId: "ses_other" }) });
  const released = board({ "ZTP-1": null });
  for (const tasks of [otherSession, otherThread, released]) {
    expect(claimAlerts(tasks, FAMILY, EXPIRES, NOW, new Set())).toEqual([]);
  }
  const ownThread = board({ "ZTP-1": claim({ sessionId: null, threadId: "ses_child" }) });
  expect(
    claimAlerts(ownThread, FAMILY, EXPIRES - 3 * 60_000, NOW, new Set()).map((a) => a.kind),
  ).toEqual(["expiring"]);
});

test("an expiry before the panel started is not news", () => {
  const lapsed = board({
    "ZTP-1": claim({ state: "expired", renewedAt: NOW - 60_000 - LEASE, expiresAt: NOW - 60_000 }),
  });
  expect(claimAlerts(lapsed, FAMILY, NOW, NOW, new Set())).toEqual([]);
  expect(claimAlerts(lapsed, FAMILY, NOW, NOW - 120_000, new Set()).map((a) => a.kind)).toEqual([
    "expired",
  ]);
  const pastByClock = board({ "ZTP-1": claim({ expiresAt: NOW - 1 }) });
  expect(claimAlerts(pastByClock, FAMILY, NOW, NOW - 60_000, new Set()).map((a) => a.kind)).toEqual(
    ["expired"],
  );
});

test("a local renewal moves the warning and expiry to the extended lease", () => {
  const local = NOW + LEASE / 2;
  const renewedExpiry = local + LEASE;
  const renewals = new Map([["ZTP-1", local]]);
  expect(claimAlerts(board(), FAMILY, EXPIRES - 3 * 60_000, NOW, new Set(), renewals)).toEqual([]);
  const warningAt = renewedExpiry - 3 * 60_000;
  const due = claimAlerts(board(), FAMILY, warningAt, NOW, new Set(), renewals);
  expect(due).toEqual([
    { kind: "expiring", key: "ZTP-1", expiresAt: renewedExpiry, at: warningAt },
  ]);
  const oldDone = new Set([`expiring:ZTP-1:${EXPIRES}`, `expired:ZTP-1:${EXPIRES}`]);
  expect(claimAlerts(board(), FAMILY, warningAt, NOW, oldDone, renewals)).toHaveLength(1);
  expect(claimAlerts(board(), FAMILY, EXPIRES, NOW, oldDone, renewals)).toEqual([]);
});

test("two claims each get their own once-only notices", () => {
  const secondExpiry = NOW + 2 * LEASE;
  const tasks = board({
    "ZTP-1": claim(),
    "ZTP-2": claim({ expiresAt: secondExpiry }),
  });
  const done = new Set<string>();
  const firstWarning = claimAlerts(tasks, FAMILY, EXPIRES - 3 * 60_000, NOW, done);
  expect(firstWarning.map((a) => [a.kind, a.key])).toEqual([["expiring", "ZTP-1"]]);
  for (const alert of firstWarning) {
    done.add(claimAlertId(alert));
  }
  const firstExpired = claimAlerts(tasks, FAMILY, EXPIRES, NOW, done);
  expect(firstExpired.map((a) => [a.kind, a.key])).toEqual([["expired", "ZTP-1"]]);
  for (const alert of firstExpired) {
    done.add(claimAlertId(alert));
  }
  expect(claimAlerts(tasks, FAMILY, EXPIRES, NOW, done)).toEqual([]);
  const secondWarning = claimAlerts(tasks, FAMILY, secondExpiry - 3 * 60_000, NOW, done);
  expect(secondWarning.map((a) => [a.kind, a.key])).toEqual([["expiring", "ZTP-2"]]);
  for (const alert of secondWarning) {
    done.add(claimAlertId(alert));
  }
  expect(claimAlerts(tasks, FAMILY, secondExpiry - 3 * 60_000, NOW, done)).toEqual([]);
  const secondExpired = claimAlerts(tasks, FAMILY, secondExpiry, NOW, done);
  expect(secondExpired.map((a) => [a.kind, a.key])).toEqual([["expired", "ZTP-2"]]);
  for (const alert of secondExpired) {
    done.add(claimAlertId(alert));
  }
  expect(claimAlerts(tasks, FAMILY, secondExpiry + 1, NOW, done)).toEqual([]);
});

test("alerts sort by due time, then key", () => {
  const later = board({
    "ZTP-2": claim({ expiresAt: NOW + 2 * LEASE }),
    "ZTP-1": claim(),
  });
  expect(
    claimAlerts(later, FAMILY, NOW + 2 * LEASE - 3 * 60_000, NOW, new Set()).map((a) => a.key),
  ).toEqual(["ZTP-1", "ZTP-2"]);
  const same = board({ "ZTP-2": claim(), "ZTP-1": claim() });
  expect(claimAlerts(same, FAMILY, EXPIRES - 3 * 60_000, NOW, new Set()).map((a) => a.key)).toEqual(
    ["ZTP-1", "ZTP-2"],
  );
});

test("claim alert text names the key and local expiry", () => {
  const expiresAt = NOW + LEASE;
  expect(claimAlertText({ kind: "expiring", key: "ZTP-1", expiresAt })).toBe(
    `zinn: this session's claim on ZTP-1 expires at ${formatLocalTime(expiresAt)}`,
  );
  expect(claimAlertText({ kind: "expired", key: "ZTP-2", expiresAt })).toBe(
    `zinn: this session's claim on ZTP-2 expired at ${formatLocalTime(expiresAt)}`,
  );
});

test("held notice text names at most three keys, their expiry and the holder", () => {
  const held: Record<string, { expiresAt: number }> = {};
  for (let n = 1; n <= 5; n++) {
    held[`ZTP-${n}`] = { expiresAt: NOW + n * 60_000 };
  }
  const cleared = heldNoticeText(held, CLEARED_HOLDER);
  expect(cleared).toContain(`ZTP-1 (until ${formatLocalTime(NOW + 60_000)})`);
  expect(cleared).toContain(`ZTP-3 (until ${formatLocalTime(NOW + 3 * 60_000)})`);
  expect(cleared).toContain("+2 more");
  expect(cleared).not.toContain("ZTP-4");
  expect(cleared.startsWith(`zinn: ${CLEARED_HOLDER} still holds `)).toBe(true);
  expect(cleared).toContain("the cleared conversation");
  expect(heldNoticeText({ "ZTP-1": { expiresAt: NOW } }, EARLIER_HOLDER)).toBe(
    `zinn: an earlier session still holds ZTP-1 (until ${formatLocalTime(NOW)})`,
  );
});

test("live held claims record only this family's live, unexpired claims and holder ids", () => {
  const tasks = board({
    "ZTP-1": claim(),
    "ZTP-2": claim({ sessionId: null, threadId: "ses_child" }),
    "ZTP-3": claim({ sessionId: "ses_other" }),
    "ZTP-4": claim({ expiresAt: NOW - 1 }),
    "ZTP-5": claim({ state: "expired" }),
    "ZTP-6": null,
  });
  expect(liveHeldClaims(tasks, FAMILY, NOW)).toEqual({
    "ZTP-1": { expiresAt: EXPIRES, holder: "ses_root" },
    "ZTP-2": { expiresAt: EXPIRES, holder: "ses_child" },
  });
  const renewals = new Map([["ZTP-1", NOW + LEASE / 2]]);
  expect(liveHeldClaims(board(), FAMILY, NOW, renewals)).toEqual({
    "ZTP-1": { expiresAt: NOW + 1.5 * LEASE, holder: "ses_root" },
  });
});

test("stored left-held records are validated", () => {
  const valid = {
    sessionId: "ses_a",
    database: "/repo",
    keys: { "ZTP-1": { expiresAt: NOW, holder: "ses_a" } },
  };
  expect(leftHeldRecordOf(valid)).toEqual(valid);
  expect(leftHeldRecordOf(null)).toBeNull();
  expect(leftHeldRecordOf([])).toBeNull();
  expect(leftHeldRecordOf({ ...valid, database: null })).toBeNull();
  expect(leftHeldRecordOf({ ...valid, keys: null })).toBeNull();
  expect(
    leftHeldRecordOf({ ...valid, keys: { "ZTP-1": { expiresAt: "soon", holder: "ses_a" } } }),
  ).toBeNull();
  expect(
    leftHeldRecordOf({ ...valid, keys: { "ZTP-1": { expiresAt: NOW, holder: "" } } }),
  ).toBeNull();
});

test("still held claims keep only keys the recorded holder still holds live", () => {
  const record = {
    sessionId: "ses_a",
    database: "/repo",
    keys: {
      "ZTP-1": { expiresAt: NOW + LEASE, holder: "ses_a" },
      "ZTP-2": { expiresAt: NOW + LEASE, holder: "ses_a" },
      "ZTP-3": { expiresAt: NOW + LEASE, holder: "ses_a" },
      "ZTP-4": { expiresAt: NOW + LEASE, holder: "ses_a" },
    },
  } satisfies LeftHeldRecord;
  const tasks = board({
    "ZTP-1": claim({ sessionId: "ses_a", expiresAt: NOW + LEASE }),
    "ZTP-2": claim({ sessionId: "ses_other", expiresAt: NOW + LEASE }),
    "ZTP-3": null,
    "ZTP-4": claim({ sessionId: "ses_a", expiresAt: NOW - 1 }),
  });
  expect(stillHeldClaims(record, tasks, NOW)).toEqual({
    "ZTP-1": { expiresAt: NOW + LEASE, holder: "ses_a" },
  });
  expect(isLeftHeldOver(record, NOW)).toBe(false);
  expect(isLeftHeldOver(record, NOW + LEASE)).toBe(true);
});

const directory = mkdtempSync(join(tmpdir(), "zinn-claim-notices-"));
const store = join(directory, "store");
const cli = resolve(import.meta.dir, "../../../../packages/cli/index.ts");

function runCli(args: Array<string>, session: string): string {
  const result = Bun.spawnSync([process.execPath, cli, ...args], {
    env: { ...TEST_ENVIRONMENT, ZINN_DIR: store, ZINN_SESSION_ID: session, ZINN_AGENT: "opencode" },
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return result.stdout.toString();
}

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

test("a short lease warns, expires, and a second claim does not repeat the first", () => {
  mkdirSync(store, { recursive: true });
  const session = "ses_notice";
  const family = new Set([session]);
  runCli(["project", "create", "NOTICE", "--json"], session);
  runCli(["task", "create", "NOTICE", "--title", "First claim", "--json"], session);
  runCli(["task", "create", "NOTICE", "--title", "Second claim", "--json"], session);
  runCli(["task", "claim", "NOTICE-1", "--lease", "1m", "--json"], session);
  const since = Date.now();
  const map = parseTasks(runCli(["task", "list", "--all", "--json"], session));
  const first = map.get("NOTICE-1")?.claim;
  expect(first?.leaseMs).toBe(60_000);
  expect(first?.expiresAt).toBeNumber();
  const firstExpiry = first!.expiresAt!;
  const firstWarningAt = firstExpiry - warnLeadMs(first!.leaseMs);
  const done = new Set<string>();

  expect(claimAlerts(map, family, firstWarningAt - 1, since, done)).toEqual([]);
  const firstWarning = claimAlerts(map, family, firstWarningAt, since, done);
  expect(firstWarning.map((a) => [a.kind, a.key])).toEqual([["expiring", "NOTICE-1"]]);
  for (const alert of firstWarning) {
    done.add(claimAlertId(alert));
  }
  expect(claimAlerts(map, family, firstWarningAt + 1000, since, done)).toEqual([]);

  const firstExpired = claimAlerts(map, family, firstExpiry, since, done);
  expect(firstExpired.map((a) => [a.kind, a.key])).toEqual([["expired", "NOTICE-1"]]);
  for (const alert of firstExpired) {
    done.add(claimAlertId(alert));
  }
  expect(claimAlerts(map, family, firstExpiry + 1000, since, done)).toEqual([]);

  runCli(["task", "claim", "NOTICE-2", "--lease", "1m", "--json"], session);
  const nextMap = parseTasks(runCli(["task", "list", "--all", "--json"], session));
  const second = nextMap.get("NOTICE-2")?.claim;
  expect(second?.leaseMs).toBe(60_000);
  const secondExpiry = second!.expiresAt!;
  const secondWarningAt = secondExpiry - warnLeadMs(second!.leaseMs);
  const secondWarning = claimAlerts(nextMap, family, secondWarningAt, since, done);
  expect(secondWarning.map((a) => [a.kind, a.key])).toEqual([["expiring", "NOTICE-2"]]);
  for (const alert of secondWarning) {
    done.add(claimAlertId(alert));
  }
  expect(claimAlerts(nextMap, family, secondWarningAt, since, done)).toEqual([]);
  const secondExpired = claimAlerts(nextMap, family, secondExpiry, since, done);
  expect(secondExpired.map((a) => [a.kind, a.key])).toEqual([["expired", "NOTICE-2"]]);
  for (const alert of secondExpired) {
    done.add(claimAlertId(alert));
  }
  expect(claimAlerts(nextMap, family, secondExpiry + 50_000, since, done)).toEqual([]);
});
