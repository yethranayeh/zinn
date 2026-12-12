import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "bun:test";

import { findCoreIndex } from "./setup.ts";

test("core is found beside the CLI's real folder, however the package manager links them", () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "zinn-core-index-")));
  try {
    const store = path.join(root, "store", "node_modules", "@zinn-dev");
    const cliDirectory = path.join(store, "cli");
    const coreDirectory = path.join(root, "elsewhere", "core");
    mkdirSync(cliDirectory, { recursive: true });
    mkdirSync(coreDirectory, { recursive: true });
    writeFileSync(path.join(cliDirectory, "index.js"), "");
    writeFileSync(path.join(coreDirectory, "index.js"), "");
    symlinkSync(coreDirectory, path.join(store, "core"));
    const linked = path.join(root, "install", "node_modules", "@zinn-dev");
    mkdirSync(linked, { recursive: true });
    symlinkSync(cliDirectory, path.join(linked, "cli"));

    expect(findCoreIndex(path.join(linked, "cli", "index.js"))).toBe(
      path.join(coreDirectory, "index.js"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an install with no core beside the CLI is refused", () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "zinn-core-index-")));
  try {
    const cliDirectory = path.join(root, "node_modules", "@zinn-dev", "cli");
    mkdirSync(cliDirectory, { recursive: true });
    writeFileSync(path.join(cliDirectory, "index.js"), "");

    expect(() => findCoreIndex(path.join(cliDirectory, "index.js"))).toThrow("core");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
