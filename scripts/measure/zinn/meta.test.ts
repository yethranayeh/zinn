import type { Runner } from "../runner.ts";
import type { MetaOptions } from "./meta.ts";
import type { InstallInfo } from "./setup.ts";

import { expect, test } from "bun:test";

import { buildMeta } from "./meta.ts";

const REPLY = "reply";

const runner: Runner = {
  capture: async () => ({ exitCode: 0, stdout: REPLY, stderr: "" }),
  interactive: async () => {
    throw new Error("not used");
  },
  spawn: () => {
    throw new Error("not used");
  },
  pipe: () => {
    throw new Error("not used");
  },
};

const PUBLISHED_INSTALL: InstallInfo = {
  installDirectory: "/cache/0.47.0/install",
  cliIndex: "/cache/0.47.0/install/node_modules/@zinn-dev/cli/index.js",
  cliVersion: "0.47.0",
  coreVersion: "0.36.0",
  coreIndex: "/cache/0.47.0/install/core/index.js",
};

const LOCAL_BUILD = {
  checksum: "0123456789abcdef".repeat(4),
  workTreeVersions: { cli: "0.48.0-dev", core: "0.37.0-dev" },
  packedVersions: { cli: "0.48.0", core: "0.37.0" },
};

function metaOptions(install: InstallInfo): MetaOptions {
  return {
    mode: "time",
    version: "any",
    arguments: [],
    runner,
    repositoryRoot: "/repository",
    install,
    nodePath: "/node",
    nodeVersion: "v1",
    loadStart: [1, 1, 1],
    loadEnd: [1, 1, 1],
    startedAt: new Date(0),
    endedAt: new Date(0),
  };
}

test("a local build's meta.json carries its checksum and both sets of versions", async () => {
  const meta = (await buildMeta(
    metaOptions({ ...PUBLISHED_INSTALL, localBuild: LOCAL_BUILD }),
  )) as Record<string, unknown>;
  expect(meta.localBuild).toEqual(LOCAL_BUILD);
});

test("a published version's meta.json has no local build entry", async () => {
  const meta = (await buildMeta(metaOptions(PUBLISHED_INSTALL))) as Record<string, unknown>;
  expect("localBuild" in meta).toBe(false);
});
