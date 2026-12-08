import { describe, expect, test } from "bun:test";

import type { SessionKey, TaskEntry } from "../rpc.ts";

import { currentPill, rungText } from "./pill.ts";

const key = (name: string, source = "tool"): SessionKey => ({
  key: name,
  source,
  pinned: source === "pinned",
  at: "2026-10-28T08:00:00.000Z",
});

const task = (name: string, title: string): TaskEntry => ({
  id: name,
  key: name,
  title,
  status: "Active",
  column: "Todo",
  columnCategory: "todo",
  priority: null,
  labels: [],
  claim: null,
});

const base = {
  session: "ses_1",
  routed: "ses_1",
  keysFor: "ses_1",
  current: key("APP-1"),
  task: task("APP-1", "Wire the pill"),
};

describe("rungText", () => {
  test("names a known source in the hover card's words", () => {
    expect(rungText("pinned")).toBe("pinned here");
    expect(rungText("claim")).toBe("from a live claim");
  });

  test("falls back to the source itself", () => {
    expect(rungText("elsewhere")).toBe("elsewhere");
  });
});

describe("currentPill", () => {
  test("labels the pill with the current key", () => {
    expect(currentPill(base)?.label).toBe("APP-1");
  });

  test("titles the pill with the key and the board task's title", () => {
    expect(currentPill(base)?.title).toBe("APP-1 · Wire the pill");
  });

  test("titles the pill with just the key when the board has no task", () => {
    expect(currentPill({ ...base, task: undefined })?.title).toBe("APP-1");
  });

  test("titles the pill with just the key when the task's title is empty", () => {
    expect(currentPill({ ...base, task: task("APP-1", "") })?.title).toBe("APP-1");
  });

  test("names the source of the current key", () => {
    const expected: Array<[string, string]> = [
      ["pinned", "pinned here"],
      ["claim", "from a live claim"],
      ["tool", "via a tool call"],
      ["explicit", "mentioned by key"],
      ["title", "named in the session title"],
      ["prompt", "from a prompt"],
      ["elsewhere", "elsewhere"],
    ];
    for (const [source, rung] of expected) {
      expect(currentPill({ ...base, current: key("APP-1", source) })?.rung).toBe(rung);
    }
  });

  test("carries the current key's pinned state", () => {
    expect(currentPill({ ...base, current: key("APP-1", "pinned") })?.pinned).toBe(true);
    expect(currentPill(base)?.pinned).toBe(false);
  });

  test("has no pill without a current task", () => {
    expect(currentPill({ ...base, current: undefined })).toBeUndefined();
  });

  test("has no pill when the composer's session is not the routed one", () => {
    expect(currentPill({ ...base, session: "ses_2" })).toBeUndefined();
    expect(currentPill({ ...base, routed: "" })).toBeUndefined();
  });

  test("has no pill when the keys belong to another session", () => {
    expect(currentPill({ ...base, keysFor: "ses_2" })).toBeUndefined();
    expect(currentPill({ ...base, keysFor: "" })).toBeUndefined();
  });

  test("has no pill without a composer session", () => {
    expect(currentPill({ ...base, session: "" })).toBeUndefined();
  });
});
