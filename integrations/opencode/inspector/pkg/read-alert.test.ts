import { expect, test } from "bun:test";

import { createReadAlert } from "./read-alert.ts";

test("the first failure returns its reason", () => {
  const alert = createReadAlert();

  expect(alert.observe({ kind: "failed", reason: "zinn read failed" })).toBe("zinn read failed");
});
test("a second failure returns undefined", () => {
  const alert = createReadAlert();

  expect(alert.observe({ kind: "failed", reason: "first" })).toBe("first");
  expect(alert.observe({ kind: "failed", reason: "second" })).toBeUndefined();
});
test("a success then a failure returns the reason", () => {
  const alert = createReadAlert();

  expect(alert.observe({ kind: "failed", reason: "first" })).toBe("first");
  expect(alert.observe({ kind: "ok" })).toBeUndefined();
  expect(alert.observe({ kind: "failed", reason: "second" })).toBe("second");
});
test("a skipped read changes nothing", () => {
  const alert = createReadAlert();

  expect(alert.observe({ kind: "failed", reason: "first" })).toBe("first");
  expect(alert.observe({ kind: "skipped" })).toBeUndefined();
  expect(alert.observe({ kind: "failed", reason: "second" })).toBeUndefined();

  const fresh = createReadAlert();
  expect(fresh.observe({ kind: "skipped" })).toBeUndefined();
  expect(fresh.observe({ kind: "failed", reason: "first" })).toBe("first");
});
test("a lone success returns undefined", () => {
  const alert = createReadAlert();

  expect(alert.observe({ kind: "ok" })).toBeUndefined();
});
