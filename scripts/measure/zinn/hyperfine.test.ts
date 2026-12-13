import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildCommandLine,
  buildCompileCacheResetCommand,
  buildHyperfineArguments,
  buildPrepareCommand,
  joinPrepareCommands,
  readHyperfineSummary,
} from "./hyperfine.ts";

const environment = {
  PATH: "/usr/bin:/bin",
  HOME: "/Users/test",
  ZINN_DIR: "/cache/0.44.0/runs/t100",
};
const nodePath = "/usr/local/bin/node";
const cliIndex = "/cache/0.44.0/install/node_modules/@zinn-dev/cli/index.js";

test("a measured command runs under env -i with only PATH, HOME and ZINN_DIR", () => {
  expect(
    buildCommandLine({
      environment,
      argv: [nodePath, cliIndex, "task", "create", "BNCH", "--title", "one two three"],
    }),
  ).toBe(
    "env -i PATH=/usr/bin:/bin HOME=/Users/test ZINN_DIR=/cache/0.44.0/runs/t100 " +
      "/usr/local/bin/node /cache/0.44.0/install/node_modules/@zinn-dev/cli/index.js " +
      "task create BNCH --title 'one two three'",
  );
});

test("the prepare command resets the database and the backups folder", () => {
  expect(
    buildPrepareCommand({
      databasePath: "/cache/0.44.0/runs/t100/data/zinn.sqlite",
      backupDirectory: "/cache/0.44.0/runs/t100/backups",
      fixtureDatabasePath: "/cache/0.44.0/fixtures/t100-c1/data/zinn.sqlite",
    }),
  ).toBe(
    "rm -rf /cache/0.44.0/runs/t100/data/zinn.sqlite " +
      "/cache/0.44.0/runs/t100/data/zinn.sqlite-wal " +
      "/cache/0.44.0/runs/t100/data/zinn.sqlite-shm " +
      "/cache/0.44.0/runs/t100/backups && cp " +
      "/cache/0.44.0/fixtures/t100-c1/data/zinn.sqlite " +
      "/cache/0.44.0/runs/t100/data/zinn.sqlite",
  );
});

test("one hyperfine call carries each named command and its prepare step", () => {
  const args = buildHyperfineArguments({
    runs: 3,
    warmup: 1,
    prepare: "prepare here",
    exportPath: "/results/t100.json",
    entries: [
      { name: "list", command: "env -i list" },
      { name: "view", command: "env -i view" },
    ],
  });
  expect(args).toEqual([
    "hyperfine",
    "-N",
    "--warmup",
    "1",
    "--runs",
    "3",
    "--prepare",
    "prepare here",
    "--export-json",
    "/results/t100.json",
    "-n",
    "list",
    "env -i list",
    "-n",
    "view",
    "env -i view",
  ]);
});

test("a startup call has no prepare step", () => {
  const args = buildHyperfineArguments({
    runs: 30,
    warmup: 3,
    exportPath: "/results/startup.json",
    entries: [{ name: "node -e 0", command: "env -i node -e 0" }],
  });
  expect(args).not.toContain("--prepare");
  expect(args.slice(0, 6)).toEqual(["hyperfine", "-N", "--warmup", "3", "--runs", "30"]);
});

test("the hyperfine export is read from measurements, not the times array", async () => {
  const root = mkdtempSync(join(tmpdir(), "zinn-hyperfine-"));
  try {
    const filePath = join(root, "t100.json");
    writeFileSync(
      filePath,
      JSON.stringify({
        schema_version: 2,
        results: [
          {
            command: "env -i task list BNCH",
            name: "list",
            measurements: [
              {
                time_wall_clock: { value: 1, unit: "second" },
                memory_peak_resident: { value: 100, unit: "byte" },
              },
              {
                time_wall_clock: { value: 3, unit: "second" },
                memory_peak_resident: { value: 300, unit: "byte" },
              },
              {
                time_wall_clock: { value: 2, unit: "second" },
                memory_peak_resident: { value: 200, unit: "byte" },
              },
            ],
          },
        ],
      }),
    );
    expect(await readHyperfineSummary(filePath, ["list"])).toEqual({
      list: { p50WallSeconds: 2, p95WallSeconds: 3, medianPeakBytes: 200 },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a compile cache run adds NODE_COMPILE_CACHE and nothing else to the measured environment", () => {
  expect(
    buildCommandLine({
      environment: { ...environment, NODE_COMPILE_CACHE: "/cache/0.44.0/runs/compile-cache" },
      argv: [nodePath, cliIndex, "--help"],
    }),
  ).toBe(
    "env -i PATH=/usr/bin:/bin HOME=/Users/test ZINN_DIR=/cache/0.44.0/runs/t100 " +
      "NODE_COMPILE_CACHE=/cache/0.44.0/runs/compile-cache " +
      "/usr/local/bin/node /cache/0.44.0/install/node_modules/@zinn-dev/cli/index.js --help",
  );
});

test("a disabled compile cache run adds NODE_DISABLE_COMPILE_CACHE to the measured environment", () => {
  expect(
    buildCommandLine({
      environment: { ...environment, NODE_DISABLE_COMPILE_CACHE: "1" },
      argv: [nodePath, cliIndex, "--help"],
    }),
  ).toBe(
    "env -i PATH=/usr/bin:/bin HOME=/Users/test ZINN_DIR=/cache/0.44.0/runs/t100 " +
      "NODE_DISABLE_COMPILE_CACHE=1 " +
      "/usr/local/bin/node /cache/0.44.0/install/node_modules/@zinn-dev/cli/index.js --help",
  );
});

test("the cold cache reset removes only the one quoted cache folder", () => {
  expect(buildCompileCacheResetCommand("/cache/a b/runs/compile-cache")).toBe(
    "rm -rf '/cache/a b/runs/compile-cache'",
  );
  expect(joinPrepareCommands(["reset database", "reset cache"])).toBe(
    "reset database && reset cache",
  );
  expect(joinPrepareCommands([])).toBeUndefined();
});

test("running the cold cache reset leaves its neighbours and a linked folder's contents alone", async () => {
  const root = mkdtempSync(join(tmpdir(), "zinn-cache-reset-"));
  try {
    const runs = join(root, "runs");
    const cache = join(runs, "compile-cache");
    const outside = join(root, "outside");
    mkdirSync(join(cache, "v26"), { recursive: true });
    writeFileSync(join(cache, "v26", "entry"), "cache");
    mkdirSync(join(runs, "t100"), { recursive: true });
    writeFileSync(join(runs, "t100", "keep"), "neighbour");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep"), "outside");
    symlinkSync(outside, join(cache, "v26", "link"));

    const reset = Bun.spawnSync(["sh", "-c", buildCompileCacheResetCommand(cache)]);
    expect(reset.exitCode).toBe(0);
    expect(existsSync(cache)).toBe(false);
    expect(readFileSync(join(runs, "t100", "keep"), "utf8")).toBe("neighbour");
    expect(readFileSync(join(outside, "keep"), "utf8")).toBe("outside");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
