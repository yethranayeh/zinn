import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  checkCapabilityDiscovery,
  checkCapabilityConsumer,
} from "../packages/cli/capability-checks.ts";
import { runCli } from "../packages/cli/testing.ts";
import { BASELINE_VERSION } from "../packages/core/src/migrations/baseline.ts";
import { latestVersion, MIGRATIONS } from "../packages/core/src/migrations/registry.ts";
import { readSchemaVersion } from "../packages/core/src/migrations/runner.ts";
import { count, seedBaseline, snapshot } from "../packages/core/src/migrations/testing.ts";
import { openDatabase } from "../packages/core/src/sqlite/bun.ts";
import { resolveStorage } from "../packages/core/src/storage.ts";
import { createPackageTestCopy, PACKAGE_NAMES } from "./package-fixture.ts";
import { checkSkillExamples } from "./skill-checks.ts";
import { homeEnvironment, TEST_ENVIRONMENT } from "./test-isolation.ts";

const REPOSITORY_DIRECTORY = fileURLToPath(new URL("..", import.meta.url));
// The fixture runs both release builds and prepares the packed consumer layout.
const PACK_FIXTURE_TIMEOUT_MS = 120_000;
// Each check reuses the fixture, so only its own work counts against this budget.
const PACK_PHASE_TIMEOUT_MS = 60_000;

type PackedPackage = {
  name: (typeof PACKAGE_NAMES)[number];
  directory: string;
  version: string;
  archive: string;
  extracted: string;
  members: Array<string>;
};

type PackFixture = {
  root: string;
  /** Holds the extracted CLI alone, outside any folder with node_modules, so nothing but the package resolves. */
  cliConsumer: string;
  consumer: string;
  stagedCoreIdentityUrl: string;
  sourceSnapshots: Array<{ directory: string; manifest: string; identity: string }>;
  core: PackedPackage;
  cli: PackedPackage;
};

let fixture: PackFixture | undefined;

function packedFixture() {
  if (fixture === undefined) {
    throw new Error("The pack fixture did not run.");
  }
  return fixture;
}

function run(command: Array<string>, cwd: string, env = TEST_ENVIRONMENT) {
  const result = Bun.spawnSync(command, { cwd, env });
  expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0);
  return result.stdout.toString();
}

/** Copies the working tree, packs both packages and extracts them into a consumer layout. */
function createPackFixture(): PackFixture {
  if (!Bun.which("pnpm")) {
    throw new Error("pnpm is required for packing checks. Install pnpm and rerun bun test.");
  }

  const root = mkdtempSync(join(tmpdir(), "zinn-pack-"));
  const cliConsumer = realpathSync(mkdtempSync(join(tmpdir(), "zinn-pack-cli-")));

  try {
    createPackageTestCopy(REPOSITORY_DIRECTORY, root);
    for (const name of PACKAGE_NAMES) {
      const directory = join(root, "packages", name);
      const manifestPath = join(directory, "package.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.version = manifest.version.replace(/-dev$/, "");
      if (name === "core") {
        manifest.files.push("included.txt");
        appendFileSync(
          join(directory, "build.ts"),
          `
          const { writeFileSync } = await import("node:fs");
          writeFileSync(new URL("./dist/included.txt", import.meta.url), "selected by the package files list");
          writeFileSync(new URL("./dist/excluded.txt", import.meta.url), "not selected by the package files list");
        `,
        );
      }
      writeFileSync(manifestPath, JSON.stringify(manifest));
    }
    const coreDirectory = join(root, "packages", "core");
    const cliDirectory = join(root, "packages", "cli");
    const sourceSnapshots = [coreDirectory, cliDirectory].map((directory) => ({
      directory,
      manifest: readFileSync(join(directory, "package.json"), "utf8"),
      identity: readFileSync(join(directory, "src/release-identity.ts"), "utf8"),
    }));
    const packDirectory = join(root, "tarballs");
    mkdirSync(packDirectory);
    const consumer = join(root, "consumer", "node_modules", "@zinn-dev");
    mkdirSync(consumer, { recursive: true });

    const packages = new Map<PackedPackage["name"], PackedPackage>();
    for (const name of PACKAGE_NAMES) {
      const directory = join(root, "packages", name);
      const sourceManifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
      const version = sourceManifest.version;
      const stagingDirectory = join(directory, sourceManifest.publishConfig.directory);
      // Packing must build, even when a previous output is incomplete.
      mkdirSync(stagingDirectory, { recursive: true });
      writeFileSync(join(stagingDirectory, "obsolete.js"), "throw new Error('stale release');");
      run(["pnpm", "pack", "--pack-destination", packDirectory], directory);
      const archive = join(packDirectory, `zinn-dev-${name}-${version}.tgz`);
      const members = run(["tar", "-tzf", archive], root).trim().split("\n");
      // The CLI bundles its dependencies, so it is extracted with no core, zod or other package beside it.
      const extracted =
        name === "core"
          ? join(consumer, name)
          : join(cliConsumer, "node_modules", "@zinn-dev", name);
      mkdirSync(extracted, { recursive: true });
      run(["tar", "-xzf", archive, "-C", extracted, "--strip-components=1"], root);
      if (name === "core") {
        symlinkSync(
          join(REPOSITORY_DIRECTORY, "packages", "core", "node_modules"),
          join(extracted, "node_modules"),
          "junction",
        );
      }
      packages.set(name, { name, directory, version, archive, extracted, members });
    }

    const core = packages.get("core");
    const cli = packages.get("cli");
    if (core === undefined || cli === undefined) {
      throw new Error("The fixture did not pack both packages.");
    }
    const coreManifest = JSON.parse(readFileSync(join(core.directory, "package.json"), "utf8"));
    const coreStagingDirectory = join(core.directory, coreManifest.publishConfig.directory);
    const stagedCoreIdentityUrl = pathToFileURL(
      join(coreStagingDirectory, "src/release-identity.js"),
    ).href;

    return { root, cliConsumer, consumer, stagedCoreIdentityUrl, sourceSnapshots, core, cli };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    rmSync(cliConsumer, { recursive: true, force: true });
    throw error;
  }
}

beforeAll(() => {
  fixture = createPackFixture();
}, PACK_FIXTURE_TIMEOUT_MS);

afterAll(() => {
  if (fixture !== undefined) {
    rmSync(fixture.root, { recursive: true, force: true });
    rmSync(fixture.cliConsumer, { recursive: true, force: true });
  }
});

test(
  "pnpm packs fresh JS artifacts with the declared files and leaves the source tree unchanged",
  () => {
    const { root, core, cli, sourceSnapshots } = packedFixture();

    // A user needs the entry, the workflow skill, the README, the licence and the manifest.
    for (const path of [
      "index.js",
      "skills/zinn/SKILL.md",
      "README.md",
      "LICENSE",
      "package.json",
    ]) {
      expect(cli.members).toContain(`package/${path}`);
    }
    expect(cli.members).not.toContain("package/obsolete.js");
    // The bundle replaces the module tree, so the CLI packs exactly these files.
    expect(cli.members.toSorted()).toEqual(
      [
        "index.js",
        "src/cli.js",
        "src/compile-cache.js",
        "src/entry-spellings.js",
        "skills/zinn/SKILL.md",
        "README.md",
        "LICENSE",
        "THIRD_PARTY_NOTICES.md",
        "package.json",
      ]
        .map((path) => `package/${path}`)
        .toSorted(),
    );

    for (const packed of [core, cli]) {
      expect(packed.members.some((path) => path.endsWith(".ts") && !path.endsWith(".d.ts"))).toBe(
        false,
      );
      expect(
        packed.members.some((path) =>
          /node_modules|obsolete|release-stamp|AGENTS|NOTES|build\.test/.test(path),
        ),
      ).toBe(false);

      const manifest = JSON.parse(readFileSync(join(packed.extracted, "package.json"), "utf8"));
      expect(manifest).not.toHaveProperty("zinnRelease");
      expect(manifest.scripts).toBeUndefined();
    }

    // Core stays a library, so its files and entry points are part of what it publishes.
    const developmentIdentityUrl = pathToFileURL(
      join(core.directory, "dist", "src/release-identity.js"),
    ).href;
    expect(
      run(
        [
          "bun",
          "--eval",
          `console.log((await import(${JSON.stringify(developmentIdentityUrl)})).RELEASE_MODE)`,
        ],
        root,
      ).trim(),
    ).toBe("source");
    for (const path of [
      "index.js",
      "index.d.ts",
      "README.md",
      "LICENSE",
      "src/release-identity.js",
    ]) {
      expect(core.members).toContain(`package/${path}`);
    }
    expect(
      core.members.some((path) =>
        /testing[./]|schema-snapshots|node\.check|sqlite\/contract\./.test(path),
      ),
    ).toBe(false);
    expect(core.members).toContain("package/included.txt");
    expect(core.members).not.toContain("package/excluded.txt");

    const packedCoreManifest = JSON.parse(
      readFileSync(join(core.extracted, "package.json"), "utf8"),
    );
    expect(packedCoreManifest.exports).toEqual({
      ".": { types: "./index.d.ts", import: "./index.js" },
    });
    expect(packedCoreManifest.types).toBe("./index.d.ts");
    expect(packedCoreManifest.imports["#sqlite"]).toEqual({
      bun: "./src/sqlite/bun.js",
      default: "./src/sqlite/node.js",
    });
    const packedCliManifest = JSON.parse(readFileSync(join(cli.extracted, "package.json"), "utf8"));
    // The bundle names its modules by package-relative paths, never by build-machine folders.
    const bundle = readFileSync(join(cli.extracted, "src/cli.js"), "utf8");
    for (const buildFolder of [homedir(), tmpdir()]) {
      expect(bundle).not.toContain(buildFolder);
    }
    // The CLI bundles core and the registry packages, and it has no library API to declare.
    expect(packedCliManifest.dependencies).toBeUndefined();
    expect(packedCliManifest.types).toBeUndefined();
    expect(packedCliManifest.exports).toEqual({ ".": { import: "./index.js" } });
    expect(packedCliManifest.type).toBe("module");
    expect(packedCliManifest.bin.zinn).toBe("./index.js");
    expect(readFileSync(join(cli.extracted, "index.js"), "utf8")).toStartWith(
      "#!/usr/bin/env node",
    );
    expect(readFileSync(join(cli.extracted, "skills/zinn/SKILL.md"))).toEqual(
      readFileSync(join(cli.directory, "skills/zinn/SKILL.md")),
    );

    for (const { directory, manifest, identity } of sourceSnapshots) {
      expect(readFileSync(join(directory, "package.json"), "utf8")).toBe(manifest);
      expect(readFileSync(join(directory, "src/release-identity.ts"), "utf8")).toBe(identity);
    }
  },
  PACK_PHASE_TIMEOUT_MS,
);

/** The licence file a package ships, such as LICENSE or LICENSE.md. */
const LICENCE_FILE = /^licen[cs]e(?:\.(?:md|txt))?$/i;

test(
  "the packed CLI's notices give the version and licence text of every package it bundles",
  () => {
    const { core, cli } = packedFixture();
    const notices = readFileSync(join(cli.extracted, "THIRD_PARTY_NOTICES.md"), "utf8");
    const bundled = [core, cli].flatMap(({ name }) => {
      const directory = join(REPOSITORY_DIRECTORY, "packages", name);
      const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
      return Object.entries(manifest.dependencies as Record<string, string>)
        .filter(([, range]) => !range.startsWith("workspace:"))
        .map(([dependency]) => realpathSync(join(directory, "node_modules", dependency)));
    });
    expect(bundled.length).toBeGreaterThan(0);

    for (const directory of new Set(bundled)) {
      const manifest: { name: string; version: string; dependencies?: Record<string, string> } =
        JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
      // A bundled package with dependencies of its own would bundle those too, and this list would miss them.
      expect(manifest.dependencies ?? {}, manifest.name).toEqual({});
      expect(notices).toContain(`## ${manifest.name} ${manifest.version}\n`);
      const licenceFile = readdirSync(directory).find((name) => LICENCE_FILE.test(name));
      expect(licenceFile, manifest.name).toBeDefined();
      expect(notices).toContain(readFileSync(join(directory, licenceFile!), "utf8").trim());
    }
  },
  PACK_PHASE_TIMEOUT_MS,
);

test(
  "the packed CLI answers a lone version flag without loading its bundle",
  () => {
    const { root, cli } = packedFixture();
    const withoutBundle = join(root, "cli-without-bundle");
    cpSync(cli.extracted, withoutBundle, { recursive: true });
    rmSync(join(withoutBundle, "src", "cli.js"));
    for (const runtime of ["bun", "node"]) {
      for (const flag of ["--version", "-v"]) {
        expect(run([runtime, join(withoutBundle, "index.js"), flag], root).trim()).toBe(
          cli.version,
        );
      }
    }
  },
  PACK_PHASE_TIMEOUT_MS,
);

function checkSourceCapabilities(root: string, cli: PackedPackage, suffix: string) {
  return checkCapabilityDiscovery({
    runtime: process.execPath,
    entryPoint: join(cli.directory, "index.ts"),
    packageDirectory: cli.directory,
    directory: join(root, `capabilities-source-${suffix}`),
    env: TEST_ENVIRONMENT,
  });
}

test(
  "the source and development build discover the same capabilities",
  async () => {
    const { root, cli } = packedFixture();
    const sourceContract = await checkSourceCapabilities(root, cli, "build");
    await checkCapabilityDiscovery({
      runtime: process.execPath,
      entryPoint: join(cli.directory, "dist/index.js"),
      packageDirectory: join(cli.directory, "dist"),
      directory: join(root, "capabilities-build"),
      env: TEST_ENVIRONMENT,
      expected: sourceContract,
    });
  },
  PACK_PHASE_TIMEOUT_MS,
);

for (const runtime of ["bun", "node"] as const) {
  test(
    `${runtime}: the packed CLI discovers and consumes the source capabilities`,
    async () => {
      const { root, cli } = packedFixture();
      const sourceContract = await checkSourceCapabilities(root, cli, runtime);
      const contract = await checkCapabilityDiscovery({
        runtime: Bun.which(runtime)!,
        entryPoint: join(cli.extracted, "index.js"),
        packageDirectory: cli.extracted,
        directory: join(root, `capabilities-packed-${runtime}`),
        env: TEST_ENVIRONMENT,
        expected: sourceContract,
      });
      mkdirSync(join(root, `capabilities-consumer-${runtime}`));
      const invokePacked = (args: Array<string>) =>
        runCli(args, {
          runtime: Bun.which(runtime)!,
          cliPath: join(cli.extracted, "index.js"),
          cwd: root,
          env: {
            ...TEST_ENVIRONMENT,
            ZINN_DIR: join(root, `capabilities-consumer-${runtime}`),
            ZINN_DEBUG: undefined,
            DEBUG: undefined,
          },
        });
      await checkCapabilityConsumer(contract, invokePacked);
      // ZINN-711: a consumer narrows a result with the option the manifest describes.
      const { option } = contract.invocation.fieldSelection;
      const narrowed = await invokePacked([
        "task",
        "list",
        "CAP",
        "--json",
        `--${option}=title,key`,
      ]);
      expect(narrowed.code, narrowed.stderr).toBe(0);
      const tasks = JSON.parse(narrowed.stdout);
      expect(tasks.length).toBeGreaterThan(0);
      for (const task of tasks) {
        expect(Object.keys(task)).toEqual(["key", "title"]);
      }
    },
    PACK_PHASE_TIMEOUT_MS,
  );
}

test(
  "the packaged workflow skill's examples run against the packed CLI under Bun and Node",
  async () => {
    const { root, cli } = packedFixture();
    for (const runtime of ["bun", "node"]) {
      await checkSkillExamples({
        packageDirectory: cli.extracted,
        runtime: Bun.which(runtime)!,
        entryPoint: join(cli.extracted, "index.js"),
        directory: join(root, `skill-${runtime}`),
        env: TEST_ENVIRONMENT,
      });
    }
  },
  PACK_PHASE_TIMEOUT_MS,
);

/** The offset the timestamp checks write their arguments in, so a parser that ignored it would be caught. */
const TIMESTAMP_OFFSET = { text: "+01:00", milliseconds: 3_600_000 };

/** Writes an epoch time as an ISO time with a numeric offset and 1 to 3 fractional digits. */
function formatWithOffset(epochMilliseconds: number, fractionDigits: number) {
  const iso = new Date(epochMilliseconds + TIMESTAMP_OFFSET.milliseconds).toISOString();
  const fraction = iso.slice(20, 23).slice(0, fractionDigits);
  return `${iso.slice(0, 19)}.${fraction}${TIMESTAMP_OFFSET.text}`;
}

test(
  "the packed CLI parses timestamp arguments under Bun and Node",
  async () => {
    const { root, cli } = packedFixture();
    for (const runtime of ["bun", "node"]) {
      const timeOptions = {
        runtime: Bun.which(runtime)!,
        cliPath: join(cli.extracted, "index.js"),
        cwd: root,
        env: {
          ...TEST_ENVIRONMENT,
          ZINN_DIR: join(root, `activity-time-${runtime}`),
          TZ: "America/New_York",
        },
      };
      mkdirSync(timeOptions.env.ZINN_DIR);
      const createdProject = await runCli(["project", "create", "CLOCK", "--json"], timeOptions);
      expect(createdProject.code, createdProject.stderr).toBe(0);
      const recorded = JSON.parse(
        (await runCli(["activity", "list", "--json"], timeOptions)).stdout,
      );
      expect(recorded).toHaveLength(1);
      const timestamp: number = recorded[0].created_at;
      const listBetween = async (bounds: Array<string>) => {
        const selected = await runCli(["activity", "list", ...bounds, "--json"], timeOptions);
        expect(selected.code, selected.stderr).toBe(0);
        return JSON.parse(selected.stdout);
      };

      expect(
        await listBetween([
          "--since",
          new Date(timestamp).toISOString(),
          "--until",
          String(timestamp),
        ]),
      ).toEqual(recorded);

      // A fraction of 1, 2 or 3 digits counts tenths, hundredths or thousandths of a second.
      // The time rounded down to that unit is at or before the event, and one unit later is after it.
      for (const fractionDigits of [1, 2, 3]) {
        const unit = 10 ** (3 - fractionDigits);
        const roundedDown = Math.floor(timestamp / unit) * unit;
        expect(
          await listBetween(["--since", formatWithOffset(roundedDown, fractionDigits)]),
          `${fractionDigits} fraction digits, at or before the event`,
        ).toEqual(recorded);
        expect(
          await listBetween(["--since", formatWithOffset(roundedDown + unit, fractionDigits)]),
          `${fractionDigits} fraction digits, after the event`,
        ).toEqual([]);
      }
      const exact = formatWithOffset(timestamp, 3);
      expect(await listBetween(["--since", exact, "--until", exact])).toEqual(recorded);

      for (const invalid of [
        "2026-02-29T00:00:00Z",
        "2026-10-25T24:00:00Z",
        "2016-12-31T23:59:60Z",
        "2026-10-25T12:00:00.1234Z",
        "8640000000000001",
      ]) {
        const refused = await runCli(
          ["activity", "list", "--since", invalid, "--json"],
          timeOptions,
        );
        expect(refused.code, invalid).toBe(1);
        expect(refused.stdout, invalid).toBe("");
        expect(JSON.parse(refused.stderr).error.details.argument, invalid).toBe("--since");
      }
    }
  },
  PACK_PHASE_TIMEOUT_MS,
);

test(
  "the packed core reports a published identity",
  () => {
    const { root, core, stagedCoreIdentityUrl } = packedFixture();
    // The CLI's core rebuild must leave the prepared core release intact.
    expect(
      run(
        [
          "bun",
          "--eval",
          `console.log((await import(${JSON.stringify(stagedCoreIdentityUrl)})).RELEASE_MODE)`,
        ],
        root,
      ).trim(),
    ).toBe("published");
    // Core stays a library, so its packed files are read directly. The CLI's identity is proven by the upgrade checks below.
    const coreReleaseUrl = pathToFileURL(join(core.extracted, "src/release.js")).href;
    const releaseCode = `import(${JSON.stringify(coreReleaseUrl)}).then((core) => console.log(core.readCoreReleaseMode()));`;
    for (const runtime of ["bun", "node"]) {
      expect(run([runtime, "--eval", releaseCode], root).trim()).toBe("published");
    }
  },
  PACK_PHASE_TIMEOUT_MS,
);

/** The agent the upgrade checks run as, so the recorded attribution is known in advance. */
const UPGRADE_CHECK_AGENT = { AI_AGENT: "release-check", ZINN_SESSION_ID: "release-check-session" };

type InstalledRun = { exitCode: number; stdout: string; stderr: string };

/** A new temporary HOME inside the fixture, and the environment that makes its .zinn folder the default store. */
function createDefaultStoreHome(root: string, name: string) {
  const home = join(root, name);
  mkdirSync(home);
  const env = { ...TEST_ENVIRONMENT, ...UPGRADE_CHECK_AGENT, ...homeEnvironment(home) };
  const storage = resolveStorage({ cwd: home, env, home });
  expect(storage.source).toBe("default");
  expect(storage.directory).toBe(join(home, ".zinn"));
  expect(storage.databasePath.startsWith(join(homedir(), ".zinn"))).toBe(false);
  return { home, env, store: storage.directory, databasePath: storage.databasePath };
}

/** Writes the baseline seed into the store's database, then sets its schema version when one is given. */
function seedStore(databasePath: string, version?: number) {
  mkdirSync(join(databasePath, ".."), { recursive: true });
  const db = openDatabase(databasePath);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    seedBaseline(db);
    if (version !== undefined) {
      db.exec(`PRAGMA user_version = ${version}`);
    }
  } finally {
    db.close();
  }
}

function readStore(databasePath: string) {
  const db = openDatabase(databasePath);
  try {
    return snapshot(db);
  } finally {
    db.close();
  }
}

function backupsIn(store: string) {
  const directory = join(store, "backups");
  return existsSync(directory) ? readdirSync(directory) : [];
}

/** Runs an installed entry point under Node, the runtime the published CLI targets. */
function runInstalled(
  entryPoint: string,
  args: Array<string>,
  home: string,
  env: Record<string, string | undefined>,
  cwd = home,
): InstalledRun {
  const result = Bun.spawnSync(["node", entryPoint, ...args], { cwd, env });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function projectKeys(run: InstalledRun) {
  expect(run.exitCode, run.stderr).toBe(0);
  return (JSON.parse(run.stdout) as Array<{ key: string }>).map(({ key }) => key).sort();
}

/** The reason a refused command gives in its --json error. */
function refusalReason(run: InstalledRun) {
  expect(run.exitCode).toBe(1);
  expect(run.stdout).toBe("");
  return JSON.parse(run.stderr).error.details.reason;
}

/** The rows the baseline seed puts in each table. */
function seededCounts(databasePath: string) {
  const db = openDatabase(databasePath);
  try {
    return Object.fromEntries(
      ["project", "project_column", "task", "task_relations", "label", "task_label", "comment"].map(
        (table) => [table, count(db, table)],
      ),
    );
  } finally {
    db.close();
  }
}

test(
  "ZINN-702: the unpatched packed CLI upgrades an older default database once, keeping its data and a backup",
  () => {
    const { root, cli } = packedFixture();
    const entryPoint = join(cli.extracted, "index.js");
    const { home, env, store, databasePath } = createDefaultStoreHome(root, "upgrade-home");
    seedStore(databasePath);
    const seeded = seededCounts(databasePath);
    const targetVersion = latestVersion(MIGRATIONS);

    const first = runInstalled(entryPoint, ["project", "list", "--json"], home, env);
    expect(projectKeys(first)).toEqual(["APP"]);
    const backups = backupsIn(store);
    expect(backups).toHaveLength(1);
    expect(backups[0]).toContain(`-cli-${cli.version}-`);
    const backupPath = join(store, "backups", backups[0]!);
    // The upgrade notice names the backup it saved.
    expect(first.stderr).toContain(backupPath);

    const upgraded = openDatabase(databasePath);
    try {
      expect(readSchemaVersion(upgraded)).toBe(targetVersion);
      expect(upgraded.query("PRAGMA foreign_key_check").all()).toEqual([]);
      const events = upgraded
        .query<Record<string, unknown>, []>(
          "SELECT * FROM activity WHERE entity_type = 'database' AND action = 'upgrade'",
        )
        .all();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        entity_id: "database",
        actor_name: UPGRADE_CHECK_AGENT.AI_AGENT,
        actor_kind: "agent",
        actor_source: "env:AI_AGENT",
        actor_session_id: UPGRADE_CHECK_AGENT.ZINN_SESSION_ID,
        actor_client: `zinn-cli/${cli.version}`,
        actor_directory: realpathSync(home),
      });
      expect(JSON.parse(String(events[0]!.changes))).toEqual({
        previous_version: BASELINE_VERSION,
        version: targetVersion,
        zinn_version: cli.version,
        backup: backups[0],
      });
    } finally {
      upgraded.close();
    }
    expect(seededCounts(databasePath)).toEqual(seeded);

    const backup = openDatabase(backupPath);
    try {
      expect(readSchemaVersion(backup)).toBe(BASELINE_VERSION);
      expect(backup.query("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
    } finally {
      backup.close();
    }
    expect(seededCounts(backupPath)).toEqual(seeded);

    const second = runInstalled(entryPoint, ["project", "create", "NEW", "--json"], home, env);
    expect(second.exitCode, second.stderr).toBe(0);
    expect(second.stderr).toBe("");
    expect(backupsIn(store)).toEqual(backups);
    expect(projectKeys(runInstalled(entryPoint, ["project", "list", "--json"], home, env))).toEqual(
      ["APP", "NEW"],
    );
    const db = openDatabase(databasePath);
    try {
      expect(readSchemaVersion(db)).toBe(targetVersion);
      expect(
        db
          .query("SELECT id FROM activity WHERE entity_type = 'database' AND action = 'upgrade'")
          .all(),
      ).toHaveLength(1);
    } finally {
      db.close();
    }
  },
  PACK_PHASE_TIMEOUT_MS,
);

test(
  "ZINN-702: a development build keeps an older default database read-only and upgrades an older ZINN_DIR database",
  () => {
    const { root, cli } = packedFixture();
    run(["bun", "run", "build"], cli.directory);
    const entryPoint = join(cli.directory, "dist", "index.js");

    const protectedStore = createDefaultStoreHome(root, "development-protected-home");
    seedStore(protectedStore.databasePath);
    const before = readStore(protectedStore.databasePath);
    const { home, env } = protectedStore;
    expect(projectKeys(runInstalled(entryPoint, ["project", "list", "--json"], home, env))).toEqual(
      ["APP"],
    );
    expect(
      refusalReason(
        runInstalled(entryPoint, ["project", "create", "REFUSED", "--json"], home, env),
      ),
    ).toBe("older_database");
    expect(readStore(protectedStore.databasePath)).toEqual(before);
    expect(backupsIn(protectedStore.store)).toEqual([]);

    // The control: the same build upgrades a database that ZINN_DIR keeps away from the default folder.
    const isolated = createDefaultStoreHome(root, "development-isolated-home");
    const isolatedStore = join(isolated.home, "isolated-store");
    const isolatedEnv = { ...isolated.env, ZINN_DIR: isolatedStore };
    const isolatedStorage = resolveStorage({
      cwd: isolated.home,
      env: isolatedEnv,
      home: isolated.home,
    });
    expect(isolatedStorage.source).toBe("env");
    expect(isolatedStorage.directory).toBe(isolatedStore);
    seedStore(isolatedStorage.databasePath);
    const seeded = seededCounts(isolatedStorage.databasePath);
    expect(
      projectKeys(
        runInstalled(entryPoint, ["project", "list", "--json"], isolated.home, isolatedEnv),
      ),
    ).toEqual(["APP"]);
    expect(readStore(isolatedStorage.databasePath).version).toBe(latestVersion(MIGRATIONS));
    expect(seededCounts(isolatedStorage.databasePath)).toEqual(seeded);
    expect(backupsIn(isolatedStore)).toHaveLength(1);
  },
  PACK_PHASE_TIMEOUT_MS,
);

test.each([
  { state: "newer", version: latestVersion(MIGRATIONS) + 1, reads: true, reason: "newer_database" },
  { state: "unmarked", version: 0, reads: false, reason: "unmarked_database" },
] as const)(
  "ZINN-702: the unpatched packed CLI leaves the $state default database unchanged",
  ({ state, version, reads, reason }) => {
    const { root, cli } = packedFixture();
    const entryPoint = join(cli.extracted, "index.js");
    const { home, env, store, databasePath } = createDefaultStoreHome(root, `${state}-home`);
    seedStore(databasePath, version);
    const before = readStore(databasePath);

    const read = runInstalled(entryPoint, ["project", "list", "--json"], home, env);
    if (reads) {
      expect(projectKeys(read)).toEqual(["APP"]);
    } else {
      expect(refusalReason(read)).toBe(reason);
    }
    expect(
      refusalReason(
        runInstalled(entryPoint, ["project", "create", "REFUSED", "--json"], home, env),
      ),
    ).toBe(reason);
    expect(readStore(databasePath)).toEqual(before);
    expect(backupsIn(store)).toEqual([]);
  },
  PACK_PHASE_TIMEOUT_MS,
);

/** The reviewed version a skill file names, which the CLI compares with its bundled skill. */
const REVIEWED_VERSION_LINE = /(zinn-cli-reviewed-version:\s*)"[^"]*"/;
/** A reviewed version that no CLI release has. */
const STALE_REVIEWED_VERSION = "0.0.1";

/** A temporary HOME, a working folder whose path contains a space, and an npx stand-in that records its call. */
function createSkillCommandSetup(root: string, name: string) {
  const home = join(root, `${name}-home`);
  const workingFolder = join(root, `${name} unrelated folder`, "working folder");
  const standInDirectory = join(root, `${name}-bin`);
  const record = join(root, `${name}-npx-call.txt`);
  mkdirSync(join(home, "store"), { recursive: true });
  mkdirSync(workingFolder, { recursive: true });
  mkdirSync(standInDirectory);
  // The stand-in installs nothing and prints nothing, so no network is used.
  writeFileSync(
    join(standInDirectory, "npx"),
    `#!/bin/sh\n{ printf 'cwd=%s\\n' "$PWD"; for argument in "$@"; do printf 'argument=%s\\n' "$argument"; done; } > "$NPX_RECORD"\n`,
    { mode: 0o755 },
  );
  const env = {
    ...TEST_ENVIRONMENT,
    ...UPGRADE_CHECK_AGENT,
    ...homeEnvironment(home),
    ZINN_DIR: join(home, "store"),
    NPX_RECORD: record,
    PATH: `${standInDirectory}:${TEST_ENVIRONMENT.PATH}`,
  };
  return { home, workingFolder, env, record };
}

/** What the npx stand-in recorded: the folder it ran in and its arguments in order. */
function readNpxCall(record: string) {
  const lines = readFileSync(record, "utf8").trimEnd().split("\n");
  return {
    cwd: lines.find((line) => line.startsWith("cwd="))!.slice("cwd=".length),
    args: lines.filter((line) => line.startsWith("argument=")).map((line) => line.slice(9)),
  };
}

test(
  "the packed CLI installs its skill folder through the skills CLI from a folder with a space in its path",
  () => {
    const { root, cli } = packedFixture();
    const entryPoint = join(cli.extracted, "index.js");
    const skillFolder = realpathSync(join(cli.extracted, "skills", "zinn"));
    const { workingFolder, env, record, home } = createSkillCommandSetup(root, "skill-install");

    for (const scope of ["global", "project"] as const) {
      const flags = scope === "project" ? ["--project"] : [];
      const installed = runInstalled(
        entryPoint,
        ["skill", "install", ...flags, "--json"],
        home,
        env,
        workingFolder,
      );
      expect(installed.exitCode, installed.stderr).toBe(0);
      expect(installed.stderr).toBe("");
      const { source } = JSON.parse(installed.stdout);
      expect(realpathSync(source)).toBe(skillFolder);
      expect(existsSync(join(source, "SKILL.md"))).toBe(true);

      const call = readNpxCall(record);
      expect(realpathSync(call.cwd)).toBe(realpathSync(workingFolder));
      expect(call.args).toEqual([
        "--yes",
        "skills",
        "add",
        source,
        ...(scope === "global" ? ["-g"] : []),
        "-y",
      ]);
      rmSync(record);
    }
  },
  PACK_PHASE_TIMEOUT_MS,
);

test(
  "the packed CLI's skill status and doctor compare skill copies with the packed skill",
  () => {
    const { root, cli } = packedFixture();
    const entryPoint = join(cli.extracted, "index.js");
    const skillFolder = realpathSync(join(cli.extracted, "skills", "zinn"));
    const packedSkill = readFileSync(join(skillFolder, "SKILL.md"), "utf8");
    const packedReviewedVersion = REVIEWED_VERSION_LINE.exec(packedSkill)![0].match(/"(.*)"/)![1]!;
    const staleSkill = packedSkill.replace(REVIEWED_VERSION_LINE, `$1"${STALE_REVIEWED_VERSION}"`);
    expect(staleSkill).not.toBe(packedSkill);
    const { home, workingFolder, env } = createSkillCommandSetup(root, "skill-status");
    const homeCopy = join(home, ".agents", "skills", "zinn", "SKILL.md");
    const projectCopy = join(realpathSync(workingFolder), ".agents", "skills", "zinn", "SKILL.md");
    const status = () =>
      runInstalled(entryPoint, ["skill", "status", "--json"], home, env, workingFolder);
    const doctor = () => runInstalled(entryPoint, ["doctor", "--json"], home, env, workingFolder);
    const skillCheck = (run: InstalledRun) =>
      (
        JSON.parse(run.stdout).checks as Array<{
          id: string;
          status: string;
          remedy: string | null;
        }>
      ).find(({ id }) => id === "agent_skill")!;

    // No copy anywhere.
    let result = status();
    expect(result.exitCode, result.stderr).toBe(0);
    let parsed = JSON.parse(result.stdout);
    expect(realpathSync(parsed.bundled.path)).toBe(skillFolder);
    expect(parsed.bundled.reviewedVersion).toBe(packedReviewedVersion);
    expect(parsed.copies).toEqual([]);
    result = doctor();
    expect(result.exitCode, result.stderr).toBe(0);
    expect(skillCheck(result)).toMatchObject({ status: "ok", remedy: null });

    // A home copy that matches the packed skill.
    mkdirSync(join(homeCopy, ".."), { recursive: true });
    writeFileSync(homeCopy, packedSkill);
    result = status();
    expect(result.exitCode, result.stderr).toBe(0);
    parsed = JSON.parse(result.stdout);
    expect(parsed.copies).toEqual([
      {
        path: homeCopy,
        links: [],
        scope: "home",
        reviewedVersion: packedReviewedVersion,
        matches: true,
        readable: true,
        remedy: null,
      },
    ]);
    result = doctor();
    expect(result.exitCode, result.stderr).toBe(0);
    expect(skillCheck(result)).toMatchObject({ status: "ok", remedy: null });

    // A stale copy in the working folder next to the matching home copy.
    mkdirSync(join(projectCopy, ".."), { recursive: true });
    writeFileSync(projectCopy, staleSkill);
    result = status();
    // Status reports a differing copy and still exits 0. Doctor exits 1.
    expect(result.exitCode, result.stderr).toBe(0);
    parsed = JSON.parse(result.stdout);
    expect(parsed.copies).toHaveLength(2);
    expect(parsed.copies[0]).toMatchObject({ path: homeCopy, scope: "home", matches: true });
    expect(parsed.copies[1]).toMatchObject({
      path: projectCopy,
      scope: "project",
      reviewedVersion: STALE_REVIEWED_VERSION,
      matches: false,
      readable: true,
    });
    expect(parsed.copies[1].remedy).toContain("zinn skill install --project");
    expect(parsed.copies[1].remedy).toContain(realpathSync(workingFolder));
    result = doctor();
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout).ok).toBe(false);
    const warning = skillCheck(result);
    expect(warning.status).toBe("warning");
    expect(warning.remedy).toContain("zinn skill install --project");

    // A stale home copy needs the global install command.
    writeFileSync(homeCopy, staleSkill);
    result = status();
    expect(result.exitCode, result.stderr).toBe(0);
    parsed = JSON.parse(result.stdout);
    expect(parsed.copies.map(({ matches }: { matches: boolean }) => matches)).toEqual([
      false,
      false,
    ]);
    expect(parsed.copies[0].remedy).toContain("zinn skill install");
    expect(parsed.copies[0].remedy).not.toContain("--project");
    result = doctor();
    expect(result.exitCode, result.stderr).toBe(1);
    expect(skillCheck(result).status).toBe("warning");
  },
  PACK_PHASE_TIMEOUT_MS,
);

test(
  "rebuilding the CLI leaves the core release and source identities intact",
  () => {
    const { root, core, cli, stagedCoreIdentityUrl } = packedFixture();

    run(["bun", "run", "build"], cli.directory);
    expect(
      run(
        [
          "bun",
          "--eval",
          `console.log((await import(${JSON.stringify(stagedCoreIdentityUrl)})).RELEASE_MODE)`,
        ],
        root,
      ).trim(),
    ).toBe("published");
    for (const directory of [core.directory, cli.directory]) {
      const identityUrl = pathToFileURL(join(directory, "dist", "src/release-identity.js")).href;
      expect(
        run(
          [
            "bun",
            "--eval",
            `console.log((await import(${JSON.stringify(identityUrl)})).RELEASE_MODE)`,
          ],
          root,
        ).trim(),
      ).toBe("source");
      expect(readFileSync(join(directory, "src/release-identity.ts"), "utf8")).toContain(
        '"source"',
      );
    }
    const coreLink = join(cli.directory, "dist", "node_modules", "@zinn-dev", "core");
    const linkedCoreIdentityUrl = pathToFileURL(join(coreLink, "src/release-identity.js")).href;
    expect(
      run(
        [
          "bun",
          "--eval",
          `console.log((await import(${JSON.stringify(linkedCoreIdentityUrl)})).RELEASE_MODE)`,
        ],
        root,
      ).trim(),
    ).toBe("source");
  },
  PACK_PHASE_TIMEOUT_MS,
);

/** A Zinn folder for the compile cache checks, with HOME beside it so nothing reaches the real home. */
function compileCacheHome(root: string, name: string) {
  const home = join(root, name);
  const zinnFolder = join(home, "zinn");
  // The CLI keeps its compile cache only in a Zinn folder that holds a database
  mkdirSync(join(zinnFolder, "data"), { recursive: true });
  writeFileSync(join(zinnFolder, "data", "zinn.sqlite"), "");
  const env = { ...TEST_ENVIRONMENT, ...homeEnvironment(home), ZINN_DIR: zinnFolder };
  const [nodeVersion, arch] = run(["node", "-p", "process.version + ' ' + process.arch"], home)
    .trim()
    .split(" ");
  return { home, zinnFolder, env, nodeVersion: nodeVersion!, arch: arch! };
}

function filesUnder(directory: string): Array<string> {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Commands that load the bundle without opening a database. */
const CACHED_COMMANDS = [["--help"], ["task", "list", "--help"], ["project", "create", "--help"]];

test(
  "ZINN-709: the packed CLI keeps Node's compile cache for its versions in the Zinn folder and removes an older version's",
  () => {
    const { root, cli } = packedFixture();
    const entryPoint = join(cli.extracted, "index.js");
    const { home, zinnFolder, env, nodeVersion, arch } = compileCacheHome(root, "cache-home");
    const compile = join(zinnFolder, "cache", "compile");
    writeFileSync(join(zinnFolder, "settings.json"), "{}");
    mkdirSync(join(compile, "0.1.0-v24.16.0-arm64"), { recursive: true });
    writeFileSync(join(compile, "0.1.0-v24.16.0-arm64", "entry"), "old");
    mkdirSync(join(zinnFolder, "cache", "other"));
    writeFileSync(join(zinnFolder, "cache", "other", "entry"), "kept");

    const help = runInstalled(entryPoint, ["--help"], home, env);
    expect(help.exitCode, help.stderr).toBe(0);

    const current = `${cli.version}-${nodeVersion}-${arch}`;
    expect(readdirSync(compile)).toEqual([current]);
    expect(filesUnder(join(compile, current)).length).toBeGreaterThan(0);
    expect(readFileSync(join(zinnFolder, "cache", "other", "entry"), "utf8")).toBe("kept");
    expect(readFileSync(join(zinnFolder, "settings.json"), "utf8")).toBe("{}");
  },
  PACK_PHASE_TIMEOUT_MS,
);

test(
  "ZINN-709: the packed CLI writes no compile cache without a Zinn folder, in one without a database, with Node's opt-out or for --version",
  () => {
    const { root, cli } = packedFixture();
    const entryPoint = join(cli.extracted, "index.js");
    const { home, zinnFolder, env } = compileCacheHome(root, "no-cache-home");
    const missing = join(home, "missing");

    const withoutFolder = runInstalled(entryPoint, ["--help"], home, { ...env, ZINN_DIR: missing });
    expect(withoutFolder.exitCode, withoutFolder.stderr).toBe(0);
    expect(existsSync(missing)).toBe(false);

    const withoutDatabase = join(home, "without-database");
    mkdirSync(withoutDatabase);
    const empty = runInstalled(entryPoint, ["--help"], home, { ...env, ZINN_DIR: withoutDatabase });
    expect(empty.exitCode, empty.stderr).toBe(0);
    expect(existsSync(join(withoutDatabase, "cache"))).toBe(false);

    const optedOut = runInstalled(entryPoint, ["--help"], home, {
      ...env,
      NODE_DISABLE_COMPILE_CACHE: "1",
    });
    expect(optedOut.exitCode, optedOut.stderr).toBe(0);
    const version = runInstalled(entryPoint, ["--version"], home, env);
    expect(version.exitCode, version.stderr).toBe(0);
    expect(existsSync(join(zinnFolder, "cache"))).toBe(false);
  },
  PACK_PHASE_TIMEOUT_MS,
);

test(
  "ZINN-709: damaged compile cache entries leave every command's output unchanged",
  () => {
    const { root, cli } = packedFixture();
    const entryPoint = join(cli.extracted, "index.js");
    const { home, zinnFolder, env } = compileCacheHome(root, "damaged-cache-home");
    const compile = join(zinnFolder, "cache", "compile");
    const expected = CACHED_COMMANDS.map((args) =>
      runInstalled(entryPoint, args, home, { ...env, NODE_DISABLE_COMPILE_CACHE: "1" }),
    );
    for (const result of expected) {
      expect(result.exitCode, result.stderr).toBe(0);
    }

    const damages: Record<string, (bytes: Buffer) => Buffer> = {
      truncated: (bytes) => bytes.subarray(0, Math.floor(bytes.length / 2)),
      "one byte flipped": (bytes) => {
        const flipped = Buffer.from(bytes);
        const middle = Math.floor(flipped.length / 2);
        flipped[middle] = flipped[middle]! ^ 0xff;
        return flipped;
      },
      empty: () => Buffer.alloc(0),
      garbage: () => Buffer.from("not a compile cache entry"),
    };

    for (const [damage, apply] of Object.entries(damages)) {
      // A clean run fills or rewrites every entry before it is damaged
      runInstalled(entryPoint, ["--help"], home, env);
      const entries = filesUnder(compile);
      expect(entries.length, damage).toBeGreaterThan(0);
      for (const entry of entries) {
        writeFileSync(entry, apply(readFileSync(entry)));
        // A writer that stopped before its rename leaves a temporary file beside the entry
        writeFileSync(`${entry}.AbC123`, "partial");
      }

      CACHED_COMMANDS.forEach((args, index) => {
        const result = runInstalled(entryPoint, args, home, env);
        expect({ damage, args, ...result }).toEqual({ damage, args, ...expected[index]! });
      });
    }
  },
  PACK_PHASE_TIMEOUT_MS,
);

test(
  "ZINN-709: parallel first runs that all write the compile cache give the same output",
  async () => {
    const { root, cli } = packedFixture();
    const entryPoint = join(cli.extracted, "index.js");
    const { home, env } = compileCacheHome(root, "parallel-cache-home");
    const expected = runInstalled(entryPoint, ["--help"], home, {
      ...env,
      NODE_DISABLE_COMPILE_CACHE: "1",
    });
    expect(expected.exitCode, expected.stderr).toBe(0);
    const PARALLEL_RUNS = 24;

    for (const round of ["cold", "warm"]) {
      const results = await Promise.all(
        Array.from({ length: PARALLEL_RUNS }, async () => {
          const child = Bun.spawn(["node", entryPoint, "--help"], {
            cwd: home,
            env,
            stdout: "pipe",
            stderr: "pipe",
          });
          const [stdout, stderr, exitCode] = await Promise.all([
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
            child.exited,
          ]);
          return { exitCode, stdout, stderr };
        }),
      );
      for (const result of results) {
        expect({ round, ...result }).toEqual({ round, ...expected });
      }
    }
  },
  PACK_PHASE_TIMEOUT_MS,
);

test(
  "ZINN-709: discovery neither uses nor cleans the compile cache, and the next command does both",
  () => {
    const { root, cli } = packedFixture();
    const entryPoint = join(cli.extracted, "index.js");
    const { home, zinnFolder, env, nodeVersion, arch } = compileCacheHome(root, "discovery-home");
    const compile = join(zinnFolder, "cache", "compile");
    const older = "0.1.0-v24.16.0-arm64";
    mkdirSync(join(compile, older), { recursive: true });
    writeFileSync(join(compile, older, "entry"), "old");

    for (const args of [
      ["capabilities", "--json"],
      ["--json", "capabilities"],
      ["--plain", "capabilities"],
      ["capabilities"],
    ]) {
      const result = runInstalled(entryPoint, args, home, env);
      expect(result.exitCode, result.stderr).toBe(0);
      expect({ args, folders: readdirSync(compile) }).toEqual({ args, folders: [older] });
    }

    const help = runInstalled(entryPoint, ["--help"], home, env);
    expect(help.exitCode, help.stderr).toBe(0);
    const current = `${cli.version}-${nodeVersion}-${arch}`;
    expect(readdirSync(compile)).toEqual([current]);
    expect(filesUnder(join(compile, current)).length).toBeGreaterThan(0);
  },
  PACK_PHASE_TIMEOUT_MS,
);
