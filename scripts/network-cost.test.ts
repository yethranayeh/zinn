import { expect, test } from "bun:test";

import { ALLOW_METERED_VARIABLE, isMeteredRating, shouldSkipDownloads } from "./network-cost.ts";

test("expensive and constrained networks count as metered, others do not", () => {
  expect(isMeteredRating("expensive\n")).toBe(true);
  expect(isMeteredRating("constrained")).toBe(true);
  expect(isMeteredRating("normal")).toBe(false);
  expect(isMeteredRating("unknown")).toBe(false);
});

test("the allow variable runs downloading checks on any network", () => {
  expect(shouldSkipDownloads({ [ALLOW_METERED_VARIABLE]: "1" })).toBe(false);
});
