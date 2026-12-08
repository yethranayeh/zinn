import { describe, expect, test } from "bun:test";

import type { SessionKey } from "../rpc.ts";

import {
  KEYS_POLL_MS,
  ageOf,
  handledKeys,
  keysCell,
  keysDue,
  mentionsLabel,
  newestFirst,
  oldestFirst,
} from "./keys.ts";

const NOW = Date.parse("2026-10-28T08:00:00.000Z");
const key = (name: string, at: string, source = "claim"): SessionKey => ({
  key: name,
  source,
  pinned: false,
  at,
});
const pinned = (name: string, at: string): SessionKey => ({
  key: name,
  source: "pinned",
  pinned: true,
  at,
});
const secondsAgo = (seconds: number) => ageOf(new Date(NOW - seconds * 1_000).toISOString(), NOW);

describe("oldestFirst", () => {
  test("orders by at, oldest first", () => {
    const ordered = oldestFirst([
      key("A-3", "2026-10-28T08:02:00.000Z"),
      key("A-1", "2026-10-28T08:00:00.000Z"),
      key("A-2", "2026-10-28T08:01:00.000Z"),
    ]);

    expect(ordered.map((entry) => entry.key)).toEqual(["A-1", "A-2", "A-3"]);
  });

  test("breaks a tie on at by key", () => {
    const ordered = oldestFirst([
      key("B-2", "2026-10-28T08:00:00.000Z"),
      key("A-1", "2026-10-28T08:00:00.000Z"),
    ]);

    expect(ordered.map((entry) => entry.key)).toEqual(["A-1", "B-2"]);
  });

  test("leaves the input alone", () => {
    const input = [key("A-2", "2026-10-28T08:02:00.000Z"), key("A-1", "2026-10-28T08:00:00.000Z")];
    oldestFirst(input);

    expect(input.map((entry) => entry.key)).toEqual(["A-2", "A-1"]);
  });
});

describe("newestFirst", () => {
  test("orders by at, newest first", () => {
    const ordered = newestFirst([
      key("A-1", "2026-10-28T08:00:00.000Z"),
      key("A-3", "2026-10-28T08:02:00.000Z"),
      key("A-2", "2026-10-28T08:01:00.000Z"),
    ]);

    expect(ordered.map((entry) => entry.key)).toEqual(["A-3", "A-2", "A-1"]);
  });

  test("leaves the input alone", () => {
    const input = [key("A-1", "2026-10-28T08:00:00.000Z"), key("A-2", "2026-10-28T08:02:00.000Z")];
    newestFirst(input);

    expect(input.map((entry) => entry.key)).toEqual(["A-1", "A-2"]);
  });
});

describe("keysCell", () => {
  test("has no cell without keys", () => {
    expect(keysCell([])).toBeUndefined();
  });

  test("shows one key with no extra", () => {
    expect(keysCell([key("A-1", "2026-10-28T08:00:00.000Z")])).toEqual({ key: "A-1", extra: 0 });
  });

  test("shows the newest key and counts the others", () => {
    const cell = keysCell([
      key("A-2", "2026-10-28T08:01:00.000Z"),
      key("A-3", "2026-10-28T08:02:00.000Z"),
      key("A-1", "2026-10-28T08:00:00.000Z"),
    ]);

    expect(cell).toEqual({ key: "A-3", extra: 2 });
  });

  test("shows a pin ahead of a newer claim", () => {
    const cell = keysCell([
      key("A-2", "2026-10-28T08:02:00.000Z"),
      pinned("A-1", "2026-10-28T08:00:00.000Z"),
    ]);

    expect(cell).toEqual({ key: "A-1", extra: 1 });
  });

  test("drops a lapsed claim that a tool call keeps on the sidecar", () => {
    const cell = keysCell([key("A-1", "2026-10-28T08:00:00.000Z", "tool")]);

    expect(cell).toBeUndefined();
  });
});

describe("handledKeys", () => {
  test("has nothing without keys", () => {
    expect(handledKeys([])).toEqual([]);
  });

  test("keeps one claim", () => {
    const shown = handledKeys([key("A-1", "2026-10-28T08:00:00.000Z")]);

    expect(shown.map((entry) => entry.key)).toEqual(["A-1"]);
  });

  test("orders several claims newest first", () => {
    const shown = handledKeys([
      key("A-1", "2026-10-28T08:00:00.000Z"),
      key("A-3", "2026-10-28T08:02:00.000Z"),
      key("A-2", "2026-10-28T08:01:00.000Z"),
    ]);

    expect(shown.map((entry) => entry.key)).toEqual(["A-3", "A-2", "A-1"]);
  });

  test("puts a pin ahead of a newer claim", () => {
    const shown = handledKeys([
      key("A-2", "2026-10-28T08:02:00.000Z"),
      pinned("A-1", "2026-10-28T08:00:00.000Z"),
    ]);

    expect(shown.map((entry) => entry.key)).toEqual(["A-1", "A-2"]);
  });

  test("drops a key that is neither pinned nor on a claim", () => {
    const shown = handledKeys([
      key("A-1", "2026-10-28T08:00:00.000Z"),
      key("A-2", "2026-10-28T08:01:00.000Z", "tool"),
    ]);

    expect(shown.map((entry) => entry.key)).toEqual(["A-1"]);
  });
});

describe("mentionsLabel", () => {
  test("is empty without keys", () => {
    expect(mentionsLabel([])).toBeUndefined();
  });

  test("counts one key and names it", () => {
    expect(mentionsLabel([key("A-1", "2026-10-28T08:00:00.000Z")])).toEqual({
      text: "Mentions: 1",
      aria: "Mentions: 1. A-1.",
    });
  });

  test("counts several keys and names them newest first", () => {
    expect(
      mentionsLabel([
        key("A-2", "2026-10-28T08:01:00.000Z"),
        key("A-3", "2026-10-28T08:02:00.000Z"),
        key("A-1", "2026-10-28T08:00:00.000Z"),
      ]),
    ).toEqual({
      text: "Mentions: 3",
      aria: "Mentions: 3. A-3, A-2, A-1.",
    });
  });

  test("lists a pinned key", () => {
    expect(
      mentionsLabel([
        { ...key("A-2", "2026-10-28T08:01:00.000Z"), pinned: true },
        key("A-1", "2026-10-28T08:00:00.000Z"),
      ]),
    ).toEqual({
      text: "Mentions: 2",
      aria: "Mentions: 2. A-2, A-1.",
    });
  });
});

describe("keysDue", () => {
  const due = { session: "ses_1", at: 1_000 };

  test("is not due inside the interval", () => {
    expect(keysDue({ ...due, now: 1_000 + KEYS_POLL_MS - 1 })).toBe(false);
  });

  test("is due at the interval", () => {
    expect(keysDue({ ...due, now: 1_000 + KEYS_POLL_MS })).toBe(true);
  });

  test("is never due without a session", () => {
    expect(keysDue({ ...due, session: "", now: 1_000_000 })).toBe(false);
  });
});

describe("ageOf", () => {
  test("reads an empty or unparseable time as nothing", () => {
    expect(ageOf("", NOW)).toBe("");
    expect(ageOf("yesterday", NOW)).toBe("");
  });

  test("reads under a minute as just now", () => {
    expect(secondsAgo(0)).toBe("just now");
    expect(secondsAgo(59)).toBe("just now");
  });

  test("reads minutes under an hour", () => {
    expect(secondsAgo(60)).toBe("1 min ago");
    expect(secondsAgo(200)).toBe("3 min ago");
  });

  test("reads hours under a day", () => {
    expect(secondsAgo(60 * 60)).toBe("1 h ago");
    expect(secondsAgo(2 * 60 * 60)).toBe("2 h ago");
  });

  test("reads days past a day", () => {
    expect(secondsAgo(24 * 60 * 60)).toBe("1 d ago");
    expect(secondsAgo(3 * 24 * 60 * 60)).toBe("3 d ago");
  });
});
