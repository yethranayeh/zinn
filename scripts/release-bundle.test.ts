import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkBundleInputs } from "./release-bundle.ts";

/** Writes each file, with the folders it needs, and returns the paths. */
function writeFiles(files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return Object.keys(files);
}

function withInputs(check: (layout: ReturnType<typeof createLayout>) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zinn-release-bundle-")));
  try {
    check(createLayout(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** A staged CLI and core with their identities, and one copy of zod in a package store. */
function createLayout(root: string) {
  const stagedCli = join(root, "inputs", "cli");
  const stagedCore = join(stagedCli, "node_modules", "@zinn-dev", "core");
  const zod = join(root, "store", "node_modules", "zod");
  const inputs = writeFiles({
    [join(stagedCli, "src", "cli.js")]: "",
    [join(stagedCli, "src", "release-identity.js")]: "",
    [join(stagedCli, "package.json")]: "{}",
    [join(stagedCore, "index.js")]: "",
    [join(stagedCore, "src", "release-identity.js")]: "",
    [join(zod, "package.json")]: JSON.stringify({ name: "zod", version: "4.0.0", license: "MIT" }),
    [join(zod, "index.js")]: "",
  });
  const check = (extra: Array<string>, removed: Array<string> = []) =>
    checkBundleInputs({
      inputs: [...inputs.filter((input) => !removed.includes(input)), ...extra],
      stagedCli,
      stagedCore,
      allowedPackages: ["zod"],
    });
  return { root, stagedCli, stagedCore, zod, check };
}

test("staged CLI and core inputs with one copy of an allowed package give that package", () => {
  withInputs(({ zod, check }) => {
    expect(check([])).toEqual([{ name: "zod", version: "4.0.0", license: "MIT", directory: zod }]);
  });
});

test.each([
  { name: "workspace TypeScript", path: ["packages", "core", "src", "db.ts"] },
  { name: "a development link to built core", path: ["packages", "core", "dist", "src", "db.js"] },
  {
    name: "a second copy of zod",
    path: ["other", "node_modules", "zod", "index.js"],
    manifest: { name: "zod", version: "4.0.1" },
  },
  {
    name: "a package that is no runtime dependency",
    path: ["store", "node_modules", "left-pad", "index.js"],
    manifest: { name: "left-pad", version: "1.0.0" },
  },
  {
    name: "core reached through a node_modules link",
    path: ["packages", "cli", "dist", "node_modules", "@zinn-dev", "core", "index.js"],
    manifest: { name: "@zinn-dev/core", version: "1.0.0" },
  },
])("an input from $name fails the bundle", ({ path, manifest }) => {
  withInputs(({ root, check }) => {
    const input = join(root, ...path);
    writeFiles({
      [input]: "",
      ...(manifest === undefined
        ? {}
        : { [join(dirname(input), "package.json")]: JSON.stringify(manifest) }),
    });
    expect(() => check([input])).toThrow(manifest?.name ?? input);
  });
});

test("a bundle without either published identity fails", () => {
  withInputs(({ stagedCli, stagedCore, check }) => {
    for (const identity of [stagedCli, stagedCore].map((staged) =>
      join(staged, "src", "release-identity.js"),
    )) {
      expect(() => check([], [identity])).toThrow(identity);
    }
  });
});
