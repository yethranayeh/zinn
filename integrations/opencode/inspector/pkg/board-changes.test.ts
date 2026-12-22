import type { BoardEntry } from "./board-changes.ts";
import type { TaskClaim } from "./types.ts";

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { TEST_ENVIRONMENT } from "../../../../scripts/test-isolation.ts";
import {
  boardChangesText,
  changedColumns,
  claimsReleased,
  claimsTakenAway,
  claimToastText,
  releasedToastText,
  toastText,
} from "./board-changes.ts";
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

function entry(column: string, holder: TaskClaim | null = null): BoardEntry {
  return { column, claim: holder };
}

function board(entries: Record<string, BoardEntry>): Map<string, BoardEntry> {
  return new Map(Object.entries(entries));
}

const all = new Set(["ZTP-1", "ZTP-2", "ZTP-3"]);

test("changed columns report listed moves in next map order", () => {
  const previous = board({
    "ZTP-1": entry("TODO"),
    "ZTP-2": entry("TODO"),
    "ZTP-3": entry("TODO"),
  });
  const next = board({
    "ZTP-3": entry("Done"),
    "ZTP-2": entry("TODO"),
    "ZTP-1": entry("Doing"),
    "ZTP-4": entry("Review"),
  });
  expect(changedColumns(previous, next, all)).toEqual([
    { key: "ZTP-3", from: "TODO", to: "Done" },
    { key: "ZTP-1", from: "TODO", to: "Doing" },
  ]);
  expect(changedColumns(previous, next, new Set(["ZTP-2"]))).toEqual([]);
  expect(changedColumns(previous, next, new Set(["ZTP-4"]))).toEqual([]);
});

test("edits that keep the column and claim do not report changes", () => {
  const holder = claim({ sessionId: "ses_other" });
  const previous = board({ "ZTP-1": entry("Doing", holder) });
  const next = board({ "ZTP-1": entry("Doing", holder) });
  expect(changedColumns(previous, next, all)).toEqual([]);
  expect(claimsTakenAway(previous, next, all, FAMILY, NOW)).toEqual([]);
  expect(claimsReleased(previous, next, all, NOW)).toEqual([]);
});

test("a missing key in either map reports nothing", () => {
  const previous = board({ "ZTP-1": entry("TODO") });
  const next = board({ "ZTP-2": entry("Done", claim({ sessionId: "ses_other" })) });
  expect(changedColumns(previous, next, all)).toEqual([]);
  expect(claimsTakenAway(previous, next, all, FAMILY, NOW)).toEqual([]);
  expect(claimsReleased(previous, next, all, NOW)).toEqual([]);
});

test("claims taken away name new, taken-over and passed claims", () => {
  const other = claim({ sessionId: "ses_other" });
  const nextOther = claim({ sessionId: "ses_third" });
  const mine = claim();
  const previous = board({
    "ZTP-1": entry("TODO", null),
    "ZTP-2": entry("TODO", mine),
    "ZTP-3": entry("TODO", other),
  });
  const next = board({
    "ZTP-1": entry("TODO", other),
    "ZTP-2": entry("TODO", other),
    "ZTP-3": entry("TODO", nextOther),
  });
  expect(claimsTakenAway(previous, next, all, FAMILY, NOW)).toEqual(["ZTP-1", "ZTP-2", "ZTP-3"]);
});

test("the same other holder continuing reports nothing", () => {
  const holder = claim({ sessionId: "ses_other" });
  const renewed = claim({ sessionId: "ses_other", renewedAt: NOW + 1000 });
  const previously = board({ "ZTP-1": entry("TODO", holder) });
  const now = board({ "ZTP-1": entry("TODO", renewed) });
  expect(claimsTakenAway(previously, now, all, FAMILY, NOW)).toEqual([]);

  const threadedBefore = claim({ sessionId: null, threadId: "ses_thread" });
  const threadedAfter = claim({
    sessionId: null,
    threadId: "ses_thread",
    renewedAt: NOW + 1000,
  });
  const threadBefore = board({ "ZTP-2": entry("TODO", threadedBefore) });
  const threadAfter = board({ "ZTP-2": entry("TODO", threadedAfter) });
  expect(claimsTakenAway(threadBefore, threadAfter, all, FAMILY, NOW)).toEqual([]);
});

test("mine, expired, released and unlisted next claims are not taken away", () => {
  const mine = claim();
  const other = claim({ sessionId: "ses_other" });
  const expiredState = claim({ sessionId: "ses_other", state: "expired" });
  const pastExpiry = claim({ sessionId: "ses_other", expiresAt: NOW - 1 });
  const previous = board({
    "ZTP-1": entry("TODO", null),
    "ZTP-2": entry("TODO", other),
    "ZTP-3": entry("TODO", other),
  });
  const next = board({
    "ZTP-1": entry("TODO", mine),
    "ZTP-2": entry("TODO", expiredState),
    "ZTP-3": entry("TODO", pastExpiry),
  });
  expect(claimsTakenAway(previous, next, all, FAMILY, NOW)).toEqual([]);
  expect(claimsTakenAway(previous, next, new Set(["ZTP-1"]), FAMILY, NOW)).toEqual([]);
  expect(
    claimsTakenAway(
      board({ "ZTP-1": entry("TODO", other) }),
      board({ "ZTP-1": entry("TODO", null) }),
      all,
      FAMILY,
      NOW,
    ),
  ).toEqual([]);
});

test("released claims report live, unexpired claims that become empty", () => {
  const mine = claim();
  const other = claim({ sessionId: "ses_other" });
  const noExpiry = claim({ sessionId: "ses_other", expiresAt: null });
  const previous = board({
    "ZTP-1": entry("TODO", mine),
    "ZTP-2": entry("TODO", other),
    "ZTP-3": entry("TODO", noExpiry),
  });
  const next = board({
    "ZTP-1": entry("TODO", null),
    "ZTP-2": entry("TODO", null),
    "ZTP-3": entry("TODO", null),
  });
  expect(claimsReleased(previous, next, all, NOW)).toEqual(["ZTP-1", "ZTP-2", "ZTP-3"]);
  expect(claimsReleased(previous, next, new Set(["ZTP-2"]), NOW)).toEqual(["ZTP-2"]);
});

test("expired, taken-away, still-held and absent claims are not released", () => {
  const other = claim({ sessionId: "ses_other" });
  const previous = board({
    "ZTP-1": entry("TODO", claim({ state: "expired" })),
    "ZTP-2": entry("TODO", claim({ expiresAt: NOW - 1 })),
    "ZTP-3": entry("TODO", other),
  });
  const next = board({
    "ZTP-1": entry("TODO", null),
    "ZTP-2": entry("TODO", null),
    "ZTP-3": entry("TODO", claim({ sessionId: "ses_third" })),
  });
  expect(claimsReleased(previous, next, all, NOW)).toEqual([]);
  expect(
    claimsReleased(
      board({ "ZTP-1": entry("TODO", other) }),
      board({ "ZTP-1": entry("TODO", other) }),
      all,
      NOW,
    ),
  ).toEqual([]);
  expect(
    claimsReleased(
      board({ "ZTP-1": entry("TODO", null) }),
      board({ "ZTP-1": entry("TODO", null) }),
      all,
      NOW,
    ),
  ).toEqual([]);
  expect(
    claimsReleased(
      board({ "ZTP-1": entry("TODO", other) }),
      board({ "ZTP-2": entry("TODO", null) }),
      all,
      NOW,
    ),
  ).toEqual([]);
});

test("toast text names at most three entries then the overflow count", () => {
  expect(toastText([{ key: "ABC-7", to: "Review" }])).toBe("zinn: ABC-7 -> Review");
  expect(
    toastText([
      { key: "ABC-1", to: "Doing" },
      { key: "ABC-2", to: "Done" },
      { key: "ABC-3", to: "Review" },
      { key: "ABC-4", to: "TODO" },
    ]),
  ).toBe("zinn: ABC-1 -> Doing, ABC-2 -> Done, ABC-3 -> Review, +1 more");
});

test("claim and release toast text share the overflow pattern", () => {
  expect(claimToastText(["ABC-7"])).toBe("zinn: ABC-7 claimed by another session");
  expect(claimToastText(["ABC-1", "ABC-2", "ABC-3", "ABC-4"])).toBe(
    "zinn: ABC-1, ABC-2, ABC-3 +1 more claimed by another session",
  );
  expect(releasedToastText(["ABC-7"])).toBe("zinn: ABC-7 claim released");
  expect(releasedToastText(["ABC-1", "ABC-2", "ABC-3", "ABC-4"])).toBe(
    "zinn: ABC-1, ABC-2, ABC-3 +1 more claim released",
  );
});

test("board changes text is undefined with no changes and keeps single-category wording", () => {
  expect(boardChangesText({ moved: [], taken: [], released: [] })).toBeUndefined();
  expect(
    boardChangesText({ moved: [{ key: "ZTP-1", to: "Review" }], taken: [], released: [] }),
  ).toBe("zinn: ZTP-1 -> Review");
  expect(boardChangesText({ moved: [], taken: ["ZTP-2"], released: [] })).toBe(
    "zinn: ZTP-2 claimed by another session",
  );
  expect(boardChangesText({ moved: [], taken: [], released: ["ZTP-3"] })).toBe(
    "zinn: ZTP-3 claim released",
  );
});

test("a claimed task moved to Done combines its move and released claim", () => {
  expect(
    boardChangesText({
      moved: [{ key: "ZTP-1", to: "Done" }],
      taken: [],
      released: ["ZTP-1"],
    }),
  ).toBe("zinn: ZTP-1 -> Done, claim released");
});

test("the same moved and taken key drops the repeated key in the claim clause", () => {
  expect(
    boardChangesText({
      moved: [{ key: "ZTP-1", to: "Doing" }],
      taken: ["ZTP-1"],
      released: [],
    }),
  ).toBe("zinn: ZTP-1 -> Doing, claimed by another session");
});

test("combined move, take and release clauses keep their own keys in order", () => {
  expect(
    boardChangesText({
      moved: [{ key: "ZTP-1", to: "Done" }],
      taken: ["ZTP-2"],
      released: ["ZTP-3"],
    }),
  ).toBe("zinn: ZTP-1 -> Done, ZTP-2 claimed by another session, ZTP-3 claim released");
});

test("each combined category keeps its own max-three overflow wording", () => {
  expect(
    boardChangesText({
      moved: [
        { key: "ZTP-1", to: "Done" },
        { key: "ZTP-2", to: "Done" },
        { key: "ZTP-3", to: "Done" },
        { key: "ZTP-4", to: "Done" },
      ],
      taken: ["ZTP-5", "ZTP-6", "ZTP-7", "ZTP-8"],
      released: ["ZTP-9", "ZTP-10", "ZTP-11", "ZTP-12"],
    }),
  ).toBe(
    "zinn: ZTP-1 -> Done, ZTP-2 -> Done, ZTP-3 -> Done, +1 more, " +
      "ZTP-5, ZTP-6, ZTP-7 +1 more claimed by another session, " +
      "ZTP-9, ZTP-10, ZTP-11 +1 more claim released",
  );
});

const directory = mkdtempSync(join(tmpdir(), "zinn-board-changes-"));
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

test("cli moves, claims away and releases diff against a read map", () => {
  mkdirSync(store, { recursive: true });
  const me = "ses_me";
  const other = "ses_other";
  runCli(["project", "create", "MOVE", "--json"], me);
  runCli(["task", "create", "MOVE", "--title", "Moves", "--json"], me);
  runCli(["task", "create", "MOVE", "--title", "Claims", "--json"], me);
  const family = new Set([me]);
  const listed = new Set(["MOVE-1", "MOVE-2"]);
  const read = () => parseTasks(runCli(["task", "list", "--all", "--json"], me));

  const initial = read();
  expect(initial.get("MOVE-1")?.column).toBe("Backlog");
  expect(initial.get("MOVE-2")?.column).toBe("Backlog");

  runCli(["task", "edit", "MOVE-1", "--priority", "high", "--json"], me);
  const edited = read();
  const editedAt = Date.now();
  expect(changedColumns(initial, edited, listed)).toEqual([]);
  expect(claimsTakenAway(initial, edited, listed, family, editedAt)).toEqual([]);
  expect(claimsReleased(initial, edited, listed, editedAt)).toEqual([]);

  runCli(["task", "move", "MOVE-1", "Doing", "--json"], other);
  const moved = read();
  const movedAt = Date.now();
  expect(changedColumns(edited, moved, listed)).toEqual([
    { key: "MOVE-1", from: "Backlog", to: "Doing" },
  ]);
  expect(changedColumns(edited, moved, new Set(["MOVE-2"]))).toEqual([]);
  expect(claimsTakenAway(edited, moved, listed, family, movedAt)).toEqual([]);

  runCli(["task", "claim", "MOVE-2", "--lease", "1h", "--json"], other);
  const claimed = read();
  const claimedAt = Date.now();
  expect(claimsTakenAway(moved, claimed, listed, family, claimedAt)).toEqual(["MOVE-2"]);
  expect(claimsReleased(moved, claimed, listed, claimedAt)).toEqual([]);
  expect(changedColumns(moved, claimed, listed)).toEqual([]);

  runCli(["task", "release", "MOVE-2", "--json"], other);
  const released = read();
  const releasedAt = Date.now();
  expect(claimsReleased(claimed, released, listed, releasedAt)).toEqual(["MOVE-2"]);
  expect(claimsTakenAway(claimed, released, listed, family, releasedAt)).toEqual([]);
  expect(claimsReleased(claimed, released, new Set(["MOVE-1"]), releasedAt)).toEqual([]);
});
