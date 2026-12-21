import type { Runner } from "../quiet-session/runner.ts";

import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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
      nodePath: process.execPath,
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

test("a published CLI that bundles core gets the core version it reports", async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "zinn-bundled-install-")));
  try {
    const installDirectory = path.join(root, "install");
    const scope = path.join(installDirectory, "node_modules", "@zinn-dev");
    const readDependencies = () =>
      (
        JSON.parse(readFileSync(path.join(installDirectory, "package.json"), "utf8")) as {
          dependencies: Record<string, string>;
        }
      ).dependencies;
    const runner = {
      capture: async (command: readonly string[]) => {
        const dependencies = readDependencies();
        if (command[1] === "install") {
          mkdirSync(path.join(scope, "cli"), { recursive: true });
          writeFileSync(
            path.join(scope, "cli", "index.js"),
            'console.log(JSON.stringify({ versions: { core: "1.2.4" } }));',
          );
          if (dependencies["@zinn-dev/core"] !== undefined) {
            mkdirSync(path.join(scope, "core"), { recursive: true });
            writeFileSync(path.join(scope, "core", "index.js"), "");
          }
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        const listed = Object.fromEntries(
          Object.entries(dependencies).map(([name, version]) => [name, { version }]),
        );
        return { exitCode: 0, stdout: JSON.stringify([{ dependencies: listed }]), stderr: "" };
      },
    } as unknown as Runner;

    const install = await ensureInstall({
      version: "1.2.3",
      workDirectory: root,
      runner,
      nodePath: process.execPath,
    });

    expect(readDependencies()).toEqual({ "@zinn-dev/cli": "1.2.3", "@zinn-dev/core": "1.2.4" });
    expect(install.cliVersion).toBe("1.2.3");
    expect(install.coreVersion).toBe("1.2.4");
    expect(install.coreIndex).toBe(path.join(scope, "core", "index.js"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
