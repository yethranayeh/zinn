import { expect, test } from "bun:test";

import { findReleases } from "./release-push.ts";

const PATH = "packages/cli/package.json";

test.each([
  { previous: "0.50.0-dev", version: "0.50.0", isRelease: true },
  { previous: "0.49.0", version: "0.50.0", isRelease: true },
  { previous: "0.50.0-dev", version: "0.51.0-dev", isRelease: true },
  { previous: "0.50.0", version: "0.51.0-dev", isRelease: false },
  { previous: "0.50.0-dev", version: "0.50.0-dev", isRelease: false },
  { previous: "0.50.0", version: "0.50.0", isRelease: false },
])(
  "a push from $previous to $version is a release: $isRelease",
  ({ previous, version, isRelease }) => {
    const releases = findReleases(new Map([[PATH, previous]]), new Map([[PATH, version]]));
    expect(releases).toEqual(isRelease ? [{ path: PATH, previous, version }] : []);
  },
);

test("one released package is enough, and a package that is new or removed is not a release", () => {
  const before = new Map([
    ["packages/core/package.json", "0.39.0-dev"],
    [PATH, "0.50.0-dev"],
    ["packages/removed/package.json", "1.0.0"],
  ]);
  const after = new Map([
    ["packages/core/package.json", "0.39.0"],
    [PATH, "0.50.0-dev"],
    ["packages/new/package.json", "0.1.0"],
  ]);
  expect(findReleases(before, after).map(({ path }) => path)).toEqual([
    "packages/core/package.json",
  ]);
});
