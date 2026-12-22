import { expect, test } from "bun:test";

import { errorJson, errorText, zinnErrorChangedFields } from "./parse.ts";

function expectFallback(text: string) {
  expect(text.trim().length).toBeGreaterThan(0);
  expect(text).toBe(errorText(undefined));
  expect(text).not.toContain("[object Object]");
}

test("reads the reason the host gives for a failed read", () => {
  expect(errorText(new Error("boom", { cause: new Error("inner") }))).toBe("boom");
  expect(errorText("the host said no")).toBe("the host said no");
  expect(errorText({ message: "from the host" })).toBe("from the host");
  expect(errorText({ cause: new Error("inner") })).toBe("inner");
  expect(errorText({ message: "", cause: { message: "deep" } })).toBe("deep");
});

test("falls back to the object's own fields as JSON", () => {
  expect(errorText({ code: "board", reason: "nope" })).toBe('{"code":"board","reason":"nope"}');
  expect(errorText({ _tag: "ParseError", data: { path: ["board"] } })).toBe(
    'ParseError: {"path":["board"]}',
  );
  expect(errorText({ _tag: "Abort" })).toBe("Abort");
  expect(errorText(404)).toBe("404");
});

test("gives a non-blank text for a value with no reason in it", () => {
  expectFallback(errorText({}));
  expectFallback(errorText(undefined));
  expectFallback(errorText(null));
  expect(errorText(undefined)).not.toBe("undefined");
  expect(errorText(null)).not.toBe("null");
});

test("survives a self-referencing object", () => {
  const cycle: Record<string, unknown> = {};
  cycle["cause"] = cycle;
  expectFallback(errorText(cycle));
});

test("renders a log field as one-line JSON", () => {
  expect(errorJson({ code: "board", reason: "nope" })).toBe('{"code":"board","reason":"nope"}');
  expect(errorJson(new Error("boom"))).toContain('"message":"boom"');
});

test("reads changed fields from a CLI error envelope and rejects other shapes", () => {
  const envelope = JSON.stringify({
    error: {
      code: "conflict",
      details: { reason: "value_changed", changedFields: ["title", "priority"] },
      message: "Expected values no longer match APP-1: title, priority",
    },
  });
  expect(zinnErrorChangedFields(envelope)).toEqual(["title", "priority"]);
  expect(
    zinnErrorChangedFields(
      JSON.stringify({ error: { code: "conflict", details: { reason: "claimed" } } }),
    ),
  ).toBeUndefined();
  expect(
    zinnErrorChangedFields(
      JSON.stringify({ error: { code: "conflict", details: { changedFields: ["title", 2] } } }),
    ),
  ).toBeUndefined();
  expect(zinnErrorChangedFields("not json")).toBeUndefined();
  expect(zinnErrorChangedFields("")).toBeUndefined();
});
