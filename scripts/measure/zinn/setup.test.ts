import type { Runner } from "../quiet-session/runner.ts";

import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ensureInstall, findCoreIndex } from "./setup.ts";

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

test("a local build whose CLI does not depend on core takes core from the install folder", async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "zinn-local-install-")));
  try {
    const scope = path.join(root, "install", "node_modules", "@zinn-dev");
    const realCore = path.join(root, "elsewhere", "core");
    mkdirSync(path.join(scope, "cli"), { recursive: true });
    mkdirSync(realCore, { recursive: true });
    writeFileSync(path.join(scope, "cli", "index.js"), "");
    writeFileSync(path.join(realCore, "index.js"), "");
    symlinkSync(realCore, path.join(scope, "core"));
    const listing = [
      {
        dependencies: {
          "@zinn-dev/cli": { version: "1.2.3" },
          "@zinn-dev/core": { version: "1.2.4" },
        },
      },
    ];
    const runner = {
      capture: async () => ({ exitCode: 0, stdout: JSON.stringify(listing), stderr: "" }),
    } as unknown as Runner;
    const versions = { cli: "1.2.3", core: "1.2.4" };

    const install = await ensureInstall({
      version: "local-0123456789ab",
      workDirectory: root,
      runner,
      localBuild: {
        checksum: "0123456789ab",
        workTreeVersions: versions,
        packedVersions: versions,
        tarballs: { cli: "unused.tgz", core: "unused.tgz" },
      },
    });

    expect(install.coreIndex).toBe(path.join(realCore, "index.js"));
    expect(install.cliVersion).toBe("1.2.3");
    expect(install.coreVersion).toBe("1.2.4");
    expect(install.cliIndex).toBe(path.join(scope, "cli", "index.js"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
