import { describe, expect, test } from "bun:test";

import type { SessionKey } from "../rpc.ts";

import { cardRowKey, cardRows } from "./card-rows.ts";

const key = (name: string): SessionKey => ({
  key: name,
  source: "claim",
  pinned: false,
  at: "2026-10-28T08:00:00.000Z",
});

describe("cardRows", () => {
  test("keeps the entry order and appends no more row when nothing is hidden", () => {
    const rows = cardRows([key("A-1"), key("A-2")], 0);

    expect(rows).toEqual([
      { kind: "key", entry: key("A-1") },
      { kind: "key", entry: key("A-2") },
    ]);
  });

  test("ends in a more row when older keys are hidden", () => {
    const rows = cardRows([key("A-1"), key("A-2")], 3);

    expect(rows).toEqual([
      { kind: "key", entry: key("A-1") },
      { kind: "key", entry: key("A-2") },
      { kind: "more", hidden: 3 },
    ]);
  });
});

describe("cardRowKey", () => {
  test("returns each key in order and undefined for the more row", () => {
    const rows = cardRows([key("A-1"), key("A-2")], 2);

    expect(rows.map(cardRowKey)).toEqual(["A-1", "A-2", undefined]);
  });
});
