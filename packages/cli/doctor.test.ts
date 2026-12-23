import type { PresentedDoctor } from "./src/result-schemas.ts";

import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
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
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { homeEnvironment, TEST_ENVIRONMENT } from "../../scripts/test-isolation.ts";
import { readFileIdentity } from "../core/src/database-path.ts";
import { latestVersion, MIGRATIONS } from "../core/src/migrations/registry.ts";
import { readSchemaVersion } from "../core/src/migrations/runner.ts";
import { seedBaseline } from "../core/src/migrations/testing.ts";
import { openDatabase } from "../core/src/sqlite/bun.ts";
import { errorDocumentSchema } from "./src/errors.ts";
import { runCli } from "./testing.ts";

// ZINN-134: zinn doctor.

/** The reviewed version of the skill that ships with the CLI, which `zinn skill install` installs. */
const bundledSkillVersion = /zinn-cli-reviewed-version:\s*"([^"]+)"/.exec(
  readFileSync(join(import.meta.dir, "skills", "zinn", "SKILL.md"), "utf8"),
)![1]!;

let root: string;
let home: string;
let cwd: string;
let store: string;
const runtime = process.env.ZINN_INFO_TEST_RUNTIME;
const cliPath = process.env.ZINN_INFO_TEST_CLI;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "zinn-cli-doctor-")));
  home = join(root, "home");
  cwd = join(root, "repo");
  store = join(root, "store");
  mkdirSync(home);
  mkdirSync(cwd);
  mkdirSync(store);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(args: Array<string>, directory: string | null = store, workingFolder = cwd) {
  return runCli(args, {
    runtime,
    cliPath,
    cwd: workingFolder,
    env: {
      ...TEST_ENVIRONMENT,
      ...homeEnvironment(home),
      NODE_ENV: "test",
      ZINN_DIR: directory ?? undefined,
      AI_AGENT: "doctor-test",
      ZINN_DEBUG: undefined,
      DEBUG: undefined,
      DO_NOT_TRACK: undefined,
      FORCE_COLOR: "0",
    },
  });
}

async function report(expectedCode: number, directory?: string | null): Promise<PresentedDoctor> {
  const result = await run(["doctor", "--json"], directory);
  expect(result.code).toBe(expectedCode);
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout);
}

function find(found: PresentedDoctor, id: string) {
  return found.checks.find((check) => check.id === id);
}

function installSkill(version: string, base = join(home, ".agents", "skills")) {
  const path = join(base, "zinn", "SKILL.md");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `---\nname: zinn\ndescription: >-\n  A test skill.\nmetadata:\n  zinn-cli-reviewed-version: "${version}"\n---\n\nBody\n`,
  );
}

/** Links `<base>/zinn` to another skill folder, as the skills CLI does for .claude/skills */
function linkSkill(base: string, target: string) {
  mkdirSync(base, { recursive: true });
  symlinkSync(target, join(base, "zinn"), "dir");
}

function skillPath(base: string) {
  return join(base, "zinn", "SKILL.md");
}

async function seedStore() {
  for (const args of [
    ["project", "create", "APP"],
    ["task", "create", "APP", "--title", "First"],
  ]) {
    const result = await run(args);
    expect(result.code, result.stderr).toBe(0);
  }
}

function seedOlderStore(directory = store) {
  const databasePath = join(directory, "data", "zinn.sqlite");
  mkdirSync(dirname(databasePath), { recursive: true });
  const db = openDatabase(databasePath);

  try {
    seedBaseline(db);

    return {
      databasePath,
      recordPath: `${databasePath}.migration.json`,
      record: {
        databaseFile: readFileIdentity(databasePath)!,
        schemaCookie: db.query<{ schema_version: number }>("PRAGMA schema_version").get()!
          .schema_version,
        startingVersion: readSchemaVersion(db),
        targetVersion: latestVersion(MIGRATIONS) - 1,
        backupPath: join(directory, "original-backup.sqlite"),
        published: true,
      },
    };
  } finally {
    db.close();
  }
}

async function inspectOlderStore(
  { databasePath, record }: ReturnType<typeof seedOlderStore>,
  exitCode: number,
  directory?: string | null,
) {
  const found = await report(exitCode, directory);
  expect(found.ok).toBe(exitCode === 0);
  expect(found.checks.filter(({ id }) => id === "database")).toHaveLength(1);
  expect(find(found, "integrity")).toMatchObject({ status: "ok", remedy: null });
  expect(find(found, "foreign_keys")).toMatchObject({ status: "ok", remedy: null });
  expect(find(found, "search_index")).toBeUndefined();

  const db = openDatabase(databasePath, { readonly: true });
  try {
    expect(readSchemaVersion(db)).toBe(record.startingVersion);
  } finally {
    db.close();
  }

  return find(found, "database")!;
}

test("a healthy store exits 0 with every check ok, in text and JSON, and creates nothing", async () => {
  // Bun's own cache may appear under HOME, so only the store and working folders are compared.
  const created = () => [
    readdirSync(store, { recursive: true }),
    readdirSync(cwd, { recursive: true }),
    existsSync(join(home, ".zinn")),
  ];
  const before = created();
  const found = await report(0);
  expect(found.ok).toBe(true);
  expect(found.checks.map(({ id }) => id)).toEqual([
    "settings",
    "store_folder",
    "database",
    "agent_skill",
  ]);
  expect(found.checks.every(({ status, remedy }) => status === "ok" && remedy === null)).toBe(true);

  const text = await run(["doctor"]);
  expect(text.code).toBe(0);
  expect(text.stderr).toBe("");
  expect(text.stdout).toContain("ok");
  expect(created()).toEqual(before);

  await seedStore();
  const seeded = await report(0);
  expect(seeded.checks.map(({ id }) => id)).toEqual([
    "settings",
    "store_folder",
    "database",
    "integrity",
    "foreign_keys",
    "search_index",
    "agent_skill",
  ]);
});

test("a warning exits 1 and prints the checks on stdout with the remedy", async () => {
  await seedStore();
  const { Database } = await import("bun:sqlite");
  const db = new Database(join(store, "data", "zinn.sqlite"));
  db.exec("DROP TABLE task_search");
  db.close();

  const found = await report(1);
  expect(found.ok).toBe(false);
  expect(find(found, "search_index")).toMatchObject({
    status: "warning",
    remedy: expect.stringContaining("zinn reindex"),
  });

  const text = await run(["doctor"]);
  expect(text.code).toBe(1);
  expect(text.stderr).toBe("");
  expect(text.stdout).toContain("warning");
  expect(text.stdout).toContain("zinn reindex");
});

test("a database file that is not SQLite is a problem, exits 1 and still prints the checks document", async () => {
  mkdirSync(join(store, "data"));
  writeFileSync(join(store, "data", "zinn.sqlite"), "not a database ".repeat(200));
  const found = await report(1);
  expect(found.ok).toBe(false);
  expect(find(found, "database")).toMatchObject({
    status: "problem",
    remedy: expect.stringContaining("zinn restore"),
  });
  expect(find(found, "integrity")).toBeUndefined();
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "an unwritable WAL database folder names the permission problem instead of recommending restore",
  async () => {
    await seedStore();
    const sourcePath = join(store, "data", "zinn.sqlite");
    const db = openDatabase(sourcePath);
    try {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }

    // Copy only the main file, so a new connection needs to create WAL sidecars.
    const blockedStore = join(root, "blocked");
    const dataFolder = join(blockedStore, "data");
    const databasePath = join(dataFolder, "zinn.sqlite");
    mkdirSync(dataFolder, { recursive: true });
    copyFileSync(sourcePath, databasePath);
    chmodSync(dataFolder, 0o555);
    try {
      const read = await run(["task", "list", "APP"], blockedStore);
      expect(read.code).toBe(1);
      expect(read.stdout).toBe("");
      expect(read.stderr).toContain(dataFolder);
      expect(read.stderr).toContain("write");
      expect(read.stderr).toContain("sandbox");

      const json = await run(["task", "list", "APP", "--json"], blockedStore);
      expect(json.code).toBe(1);
      expect(json.stdout).toBe("");
      expect(errorDocumentSchema.parse(JSON.parse(json.stderr)).error).toMatchObject({
        code: "storage",
        details: { reason: "permission_denied", path: dataFolder, databasePath },
      });

      const found = await report(1, blockedStore);
      const check = find(found, "database");
      expect(check?.status).toBe("problem");
      expect(check?.message).toContain(dataFolder);
      expect(check?.message).toContain("sandbox");
      expect(check?.remedy).toContain("write access");
      expect(JSON.stringify(found)).not.toContain("zinn restore");
      const text = await run(["doctor"], blockedStore);
      expect(text.code).toBe(1);
      expect(text.stdout).toContain(dataFolder);
      expect(text.stdout).not.toContain("zinn restore");
    } finally {
      chmodSync(dataFolder, 0o755);
    }

    expect((await report(0, blockedStore)).ok).toBe(true);
  },
);

// ZINN-659: doctor describes how an ordinary open handles an older database.
test("a protected older store opens read-only in a source build, even with a matching pause", async () => {
  const older = seedOlderStore(join(home, ".zinn"));
  const noRecord = await inspectOlderStore(older, 0, null);
  expect(noRecord).toMatchObject({ status: "ok", remedy: null });
  expect(noRecord.message).toContain("read-only");
  expect(noRecord.message).toContain("zinn migrate");
  expect(existsSync(older.recordPath)).toBe(false);

  const record = JSON.stringify(older.record);
  writeFileSync(older.recordPath, record);
  expect(await inspectOlderStore(older, 0, null)).toEqual(noRecord);
  expect(readFileSync(older.recordPath, "utf8")).toBe(record);
});

test.each(["no record", "file identity", "schema cookie", "starting version"] as const)(
  "an ordinary open can upgrade with no matching pause record (%s)",
  async (kind) => {
    const older = seedOlderStore();
    const { record, recordPath } = older;
    const changes = {
      "no record": null,
      "file identity": { databaseFile: "another-file" },
      "schema cookie": { schemaCookie: record.schemaCookie + 1 },
      "starting version": { startingVersion: record.startingVersion + 1 },
    }[kind];
    const contents = changes === null ? null : JSON.stringify({ ...record, ...changes });
    if (contents !== null) {
      writeFileSync(recordPath, contents);
    }

    const check = await inspectOlderStore(older, 0);
    expect(check).toMatchObject({ status: "ok", remedy: null });
    expect(check.message).toContain("database open");
    expect(check.message).toContain("read");
    expect(check.message).toContain("zinn info");
    expect(check.message).toContain("zinn doctor");
    expect(check.message).toContain("zinn migrate");
    expect(existsSync(recordPath) ? readFileSync(recordPath, "utf8") : null).toBe(contents);
  },
);

test("info and doctor leave the automatic upgrade to an ordinary read", async () => {
  const older = seedOlderStore();
  const info = await run(["info", "--json"]);
  expect(info.code).toBe(0);
  expect(JSON.parse(info.stdout).database.version).toBe(older.record.startingVersion);
  await inspectOlderStore(older, 0);

  const read = await run(["project", "list", "--json"]);
  expect(read.code, read.stderr).toBe(0);
  const upgraded = await run(["info", "--json"]);
  expect(upgraded.code).toBe(0);
  expect(JSON.parse(upgraded.stdout).database.version).toBe(latestVersion(MIGRATIONS));
});

test.each([
  { publication: "confirmed", paused: true, reportsBackup: true },
  { publication: "regular file", paused: true, reportsBackup: true },
  { publication: "absent", paused: false, reportsBackup: false },
  { publication: "directory", paused: true, reportsBackup: false },
  { publication: "uncheckable", paused: true, reportsBackup: false },
])(
  "an older store with matching pause and $publication backup publication",
  async ({ publication, paused, reportsBackup }) => {
    const older = seedOlderStore();
    const record = { ...older.record, published: publication === "confirmed" };
    if (publication === "regular file") {
      writeFileSync(record.backupPath, "saved backup");
    }
    if (publication === "directory") {
      mkdirSync(record.backupPath);
    }
    if (publication === "uncheckable") {
      symlinkSync(record.backupPath, record.backupPath, "file");
    }
    const contents = JSON.stringify(record);
    writeFileSync(older.recordPath, contents);

    const check = await inspectOlderStore(older, paused ? 1 : 0);
    expect(check.status).toBe(paused ? "problem" : "ok");
    if (paused) {
      expect(check.message).toContain("paused");
      expect(check.message).toMatch(
        new RegExp(`\\b${record.startingVersion}\\b.*\\b${record.targetVersion}\\b`),
      );
      expect(check.remedy).toMatch(/fix.*zinn migrate/i);
    } else {
      expect(check.message).toContain("database open");
      expect(check.remedy).toBeNull();
    }
    expect(check.message.includes(record.backupPath)).toBe(reportsBackup);
    expect(readFileSync(older.recordPath, "utf8")).toBe(contents);
  },
);

test.each(["malformed", "unreadable"])(
  "an %s pause record makes doctor exit 1 and survives inspection",
  async (kind) => {
    const older = seedOlderStore();
    const unreadable = kind === "unreadable";
    if (unreadable) {
      mkdirSync(older.recordPath);
    }
    const file = unreadable ? join(older.recordPath, "marker") : older.recordPath;
    const contents = "not an upgrade record";
    writeFileSync(file, contents);

    const check = await inspectOlderStore(older, 1);
    expect(check.status).toBe("problem");
    expect(check.message).toContain("paused");
    expect(check.message).toContain(older.recordPath);
    expect(check.message).not.toContain("schema");
    expect(check.message).not.toContain("backup");
    expect(check.remedy).toMatch(/fix.*zinn migrate/i);
    expect(readFileSync(file, "utf8")).toBe(contents);

    const read = await run(["project", "list", "--json"]);
    expect(read.code).toBe(1);
    expect(JSON.parse(read.stderr).error.details.reason).toBe("migration_paused");
  },
);

test("an installed skill matching the bundled skill is ok", async () => {
  installSkill(bundledSkillVersion);
  const found = await report(0);
  expect(find(found, "agent_skill")).toMatchObject({ status: "ok", remedy: null });
});

test("an installed skill reviewed for another version than the bundled skill is a warning naming skill install", async () => {
  installSkill(`${bundledSkillVersion}-other`);
  const found = await report(1);
  expect(find(found, "agent_skill")).toMatchObject({
    status: "warning",
    remedy: expect.stringContaining("zinn skill install"),
  });

  writeFileSync(join(home, ".agents", "skills", "zinn", "SKILL.md"), "No frontmatter\n");
  const unreadable = await report(1);
  expect(find(unreadable, "agent_skill")).toMatchObject({
    status: "warning",
    remedy: expect.stringContaining("zinn skill install"),
  });
});

test("no installed skill is ok", async () => {
  const found = await report(0);
  expect(find(found, "agent_skill")).toMatchObject({ status: "ok", remedy: null });
  expect(existsSync(join(home, ".agents"))).toBe(false);
});

test("ZINN-622: a stale project copy is a warning naming its path and the project install", async () => {
  const projectBase = join(cwd, ".agents", "skills");
  installSkill(bundledSkillVersion);
  installSkill(`${bundledSkillVersion}-old`, projectBase);
  const found = await report(1);
  const check = find(found, "agent_skill")!;
  expect(check.status).toBe("warning");
  expect(check.message).toContain(skillPath(projectBase));
  expect(check.message).not.toContain(skillPath(join(home, ".agents", "skills")));
  expect(check.remedy).toContain("zinn skill install --project");
  expect(check.remedy).toContain(cwd);

  const text = await run(["doctor"]);
  expect(text.code).toBe(1);
  expect(text.stdout).toContain(skillPath(projectBase));
  expect(text.stdout).toContain("zinn skill install --project");
});

test("ZINN-622: matching home and project copies are ok", async () => {
  installSkill(bundledSkillVersion);
  installSkill(bundledSkillVersion, join(cwd, ".agents", "skills"));
  installSkill(bundledSkillVersion, join(cwd, ".claude", "skills"));
  const found = await report(0);
  expect(find(found, "agent_skill")).toMatchObject({ status: "ok", remedy: null });
});

test("ZINN-622: a .claude/skills link into .agents/skills is one copy", async () => {
  const projectBase = join(cwd, ".agents", "skills");
  installSkill(`${bundledSkillVersion}-old`, projectBase);
  linkSkill(join(cwd, ".claude", "skills"), join(projectBase, "zinn"));
  const found = await report(1);
  const check = find(found, "agent_skill")!;
  expect(check.status).toBe("warning");
  expect(check.message).toContain(skillPath(projectBase));
  expect(check.message).not.toContain(skillPath(join(cwd, ".claude", "skills")));
});

test("ZINN-622: a copy only in ~/.claude/skills is compared", async () => {
  const claudeBase = join(home, ".claude", "skills");
  installSkill(`${bundledSkillVersion}-old`, claudeBase);
  const stale = await report(1);
  const check = find(stale, "agent_skill")!;
  expect(check.status).toBe("warning");
  expect(check.message).toContain(skillPath(claudeBase));
  expect(check.remedy).toContain("zinn skill install");
  expect(check.remedy).not.toContain("--project");

  installSkill(bundledSkillVersion, claudeBase);
  expect(find(await report(0), "agent_skill")).toMatchObject({ status: "ok", remedy: null });
});

test("ZINN-622: a link that resolves to nothing is no copy", async () => {
  linkSkill(join(cwd, ".claude", "skills"), join(root, "missing"));
  const found = await report(0);
  expect(find(found, "agent_skill")).toMatchObject({ status: "ok", remedy: null });
});

test("ZINN-622: a working folder equal to HOME reports each file once", async () => {
  installSkill(`${bundledSkillVersion}-old`);
  const result = await run(["doctor", "--json"], store, home);
  expect(result.code).toBe(1);
  const check = find(JSON.parse(result.stdout), "agent_skill")!;
  const path = skillPath(join(home, ".agents", "skills"));
  expect(check.status).toBe("warning");
  expect(check.message.split(path).length - 1).toBe(1);
  expect(check.remedy).not.toContain("--project");
});

test("ZINN-622: stale home and project copies are named in one warning with both remedies", async () => {
  installSkill(`${bundledSkillVersion}-old`);
  installSkill(`${bundledSkillVersion}-old`, join(cwd, ".agents", "skills"));
  const found = await report(1);
  const checks = found.checks.filter(({ id }) => id === "agent_skill");
  expect(checks).toHaveLength(1);
  expect(checks[0]!.message).toContain(skillPath(join(home, ".agents", "skills")));
  expect(checks[0]!.message).toContain(skillPath(join(cwd, ".agents", "skills")));
  expect(checks[0]!.remedy).toContain("zinn skill install --project");
});

test("an extra argument takes the error path", async () => {
  const text = await run(["doctor", "extra-word"]);
  expect(text.code).toBe(1);
  expect(text.stdout).toBe("");
  expect(text.stderr).toContain("extra-word");

  const json = await run(["doctor", "extra-word", "--json"]);
  expect(json.code).toBe(1);
  expect(json.stdout).toBe("");
  expect(JSON.parse(json.stderr).error.code).toBeString();
});
