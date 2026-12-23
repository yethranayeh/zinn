import type { Activity } from "@zinn-dev/core";

import { Database } from "bun:sqlite";
import { afterAll, expect } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative, sep } from "node:path";

import { TEST_ENVIRONMENT } from "../../scripts/test-isolation.ts";
import { TELEMETRY_FOLDER_NAME } from "../core/src/constant";
import { MIGRATIONS } from "../core/src/migrations/registry";
import { createSchema, upgradeSchema } from "../core/src/migrations/runner";
import { seedBaseline } from "../core/src/migrations/testing";
import { openDatabase } from "../core/src/sqlite/bun";
import { runCliInTerminal, runProcessAsync } from "./testing";

export { runProcessAsync };

const PREFIX = join(tmpdir(), "zinntest-");
const TELEMETRY_RECORD_FILE_NAME = /^\d{4}-\d{2}-\d{2}-\d{4}\.jsonl$/;
export const CLI_PATH = join(import.meta.dir, "index.ts");

export const GRAY_BACKLOG = "\x1b[90mBacklog\x1b[39m";
export const GREEN_DONE = "\x1b[32mDone\x1b[39m";
// ? Chrome (separators, empty markers, timestamps) is dimmed, never colored: SGR 2 on, SGR 22 off.
export const DIM_SEPARATOR = "\x1b[2m | \x1b[22m";
export const DIM_EMPTY_PRIORITY = "\x1b[2m-\x1b[22m";
export const dim = (text: string) => `\x1b[2m${text}\x1b[22m`;
export const bold = (text: string) => `\x1b[1m${text}\x1b[22m`;

function removeIsolatedZinnDir(testDir: string) {
  if (!testDir.startsWith(PREFIX)) {
    throw new Error(`Refusing to delete "${testDir}": not a ${PREFIX}* directory`);
  }

  rmSync(testDir, { recursive: true, force: true });
}

export async function withIsolatedZinnDir(run: (testDir: string) => Promise<void>) {
  const testDir = mkdtempSync(PREFIX);

  try {
    await run(testDir);
  } finally {
    removeIsolatedZinnDir(testDir);
  }
}

/**
 * Builds a seeded store folder once per test file and gives every case its own complete copy of it.
 * The seed runs on the first case that needs it. Its return value is passed to each case unchanged,
 * and a path in it that lies inside the seeded folder is rewritten into the case's copy by `inCopy`.
 * The folder holds the database, the backups folder and anything else the seed wrote.
 */
export function seededStore<Seeded = void>(seed: (directory: string) => Promise<Seeded>) {
  let template: Promise<{ directory: string; seeded: Seeded }> | undefined;

  async function buildTemplate() {
    const directory = mkdtempSync(PREFIX);

    try {
      const seeded = await seed(directory);
      // The copies must hold every committed write, so nothing may wait in the write-ahead log.
      withTestDb(directory, (db) => db.run("PRAGMA wal_checkpoint(TRUNCATE)"));
      return { directory, seeded };
    } catch (error) {
      removeIsolatedZinnDir(directory);
      throw error;
    }
  }

  afterAll(async () => {
    if (template) {
      removeIsolatedZinnDir((await template).directory);
    }
  });

  return {
    async withCopy(
      run: (directory: string, seeded: Seeded, inCopy: (path: string) => string) => Promise<void>,
    ) {
      template ??= buildTemplate();
      const source = await template;

      await withIsolatedZinnDir(async (directory) => {
        cpSync(source.directory, directory, { recursive: true });
        // ? Backup paths come back with links resolved, so both sides are compared resolved.
        const inCopy = (path: string) => {
          const inside = relative(realpathSync(source.directory), realpathSync(path));
          if (inside.startsWith("..")) {
            throw new Error(`"${path}" is not inside the seeded folder`);
          }
          return join(directory, inside);
        };
        await run(directory, source.seeded, inCopy);
      });
    },
  };
}

/** Drops the telemetry folder, and everything under it, from a store folder listing read top-level or recursively */
export function withoutTelemetry(entries: Array<string>) {
  return entries.filter((entry) => entry.split(sep)[0] !== TELEMETRY_FOLDER_NAME);
}

export function telemetryFolder(store: string) {
  return join(store, TELEMETRY_FOLDER_NAME);
}

/** All records in the store in write order. Throws if a line is truncated. */
export function readTelemetryRecords(store: string): Array<any> {
  const folder = telemetryFolder(store);
  if (!existsSync(folder)) {
    return [];
  }

  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && TELEMETRY_RECORD_FILE_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .flatMap((name) => readFileSync(join(folder, name), "utf8").split("\n").filter(Boolean))
    .map((line) => JSON.parse(line));
}

export function runZinn(
  args: Array<string>,
  testDir: string,
  additionalEnv: Record<string, string> = {},
) {
  return runProcessAsync([process.execPath, CLI_PATH, ...args], {
    env: { ...TEST_ENVIRONMENT, ...additionalEnv, ZINN_DIR: testDir },
    cwd: testDir,
  });
}

export function runZinnWithStdin(args: Array<string>, testDir: string, stdin: string | Uint8Array) {
  return runProcessAsync([process.execPath, CLI_PATH, ...args], {
    env: { ...TEST_ENVIRONMENT, ZINN_DIR: testDir },
    cwd: testDir,
    stdin: typeof stdin === "string" ? Buffer.from(stdin) : stdin,
  });
}

/** Windows cannot run the shell stub, so `npx.cmd` starts a script that does the same. */
function writeWindowsNpxStub(bin: string) {
  const script = join(bin, "npx-stub.mjs");
  writeFileSync(
    script,
    `import { realpathSync, rmSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(join(bin, "npx-args.txt"))}, process.argv.slice(2).join("\\n") + "\\n");
writeFileSync(${JSON.stringify(join(bin, "npx-cwd.txt"))}, realpathSync(process.cwd()) + "\\n");
if (process.env.STUB_NPX_REMOVE) {
  rmSync(process.env.STUB_NPX_REMOVE, { recursive: true, force: true });
}
console.log("stub npx ran");
process.exitCode = Number(process.env.STUB_NPX_EXIT ?? 0);
`,
  );
  writeFileSync(join(bin, "npx.cmd"), `@"${process.execPath}" "${script}" %*\r\n`);
}

/**
 * Puts a stub npx in a bin folder inside dir. It writes each argument it receives on its own line
 *  to `npx-args.txt` and its working directory to `npx-cwd.txt` beside it, prints a line on stdout
 *  and exits with `STUB_NPX_EXIT` (default 0).
 * When `STUB_NPX_REMOVE` names a folder, it deletes that folder before exiting.
 * Returns env that puts the stub first on PATH.
 */
export function stubNpx(dir: string) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  if (process.platform === "win32") {
    writeWindowsNpxStub(bin);
  }
  const script = join(bin, "npx");
  writeFileSync(
    script,
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${join(bin, "npx-args.txt")}"\npwd -P > "${join(bin, "npx-cwd.txt")}"\nif [ -n "$STUB_NPX_REMOVE" ]; then rm -rf "$STUB_NPX_REMOVE"; fi\necho "stub npx ran"\nexit "\${STUB_NPX_EXIT:-0}"\n`,
  );
  chmodSync(script, 0o755);
  return {
    argsPath: join(bin, "npx-args.txt"),
    cwdPath: join(bin, "npx-cwd.txt"),
    env: { PATH: `${bin}${delimiter}${TEST_ENVIRONMENT.PATH}` },
  };
}

export function runZinnAs(args: Array<string>, testDir: string, env: Record<string, string>) {
  // ? cwd outside any repository, so only the identity file given per case applies.
  return runProcessAsync([process.execPath, CLI_PATH, ...args], {
    cwd: testDir,
    env: { ...TEST_ENVIRONMENT, ZINN_DIR: testDir, ...env },
  });
}

// ? Pipes "y" into the CLI, as a script would; it does not answer a confirmation.
export function runZinnWithPipedYes(args: Array<string>, testDir: string) {
  return runProcessAsync(["bun", CLI_PATH, ...args], {
    stdin: new TextEncoder().encode("y\n"),
    env: { ...TEST_ENVIRONMENT, ZINN_DIR: testDir },
    cwd: testDir,
  });
}

export function taskViewContent(output: string) {
  const footerStart = output.lastIndexOf("\n\n");
  const footer = Bun.stripANSI(output.slice(footerStart)).trim();
  expect(footer.match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} [+-]\d{2}:\d{2}/g)).toHaveLength(2);
  return `${output.slice(0, footerStart)}\n`;
}

export function runZinnInTerminal(
  args: Array<string>,
  testDir: string,
  additionalEnv: Record<string, string> = {},
  columns?: number,
) {
  return runCliInTerminal(args, {
    env: { ...TEST_ENVIRONMENT, ...additionalEnv, ZINN_DIR: testDir },
    cwd: testDir,
    columns,
  });
}

/** Creates a database at the latest schema with no records or activity. */
export function createEmptyDatabase(testDir: string) {
  mkdirSync(join(testDir, "data"), { recursive: true });
  const db = openDatabase(join(testDir, "data", "zinn.sqlite"));

  try {
    createSchema(db);
  } finally {
    db.close();
  }
}

/** Creates a seeded database one schema version behind, so the next open upgrades it. */
export function createOlderDatabase(store: string) {
  mkdirSync(join(store, "data"), { recursive: true });
  const db = openDatabase(join(store, "data", "zinn.sqlite"));
  try {
    seedBaseline(db);
    upgradeSchema(db, MIGRATIONS.slice(0, -1));
  } finally {
    db.close();
  }
}

export function withTestDb<T>(testDir: string, inspect: (db: Database) => T) {
  const db = new Database(join(testDir, "data", "zinn.sqlite"));
  db.run("PRAGMA foreign_keys = ON;");

  try {
    return inspect(db);
  } finally {
    db.close();
  }
}

export function backupFiles(dir: string) {
  return existsSync(join(dir, "backups")) ? readdirSync(join(dir, "backups")).sort() : [];
}

// ? Rows, schema and version, to prove a refused migrate wrote nothing.
export function databaseSnapshot(dir: string) {
  return withTestDb(dir, (db) => ({
    version: db.query("PRAGMA user_version").get(),
    schema: db.query("SELECT type, name, sql FROM sqlite_schema ORDER BY name").all(),
    projects: db.query("SELECT * FROM project").all(),
    tasks: db.query("SELECT * FROM task").all(),
  }));
}

export async function createDatabase(dir: string, version: number) {
  await runZinn(["project", "create", "MIG"], dir);
  await runZinn(["task", "create", "MIG", "--title", "Kept"], dir);
  withTestDb(dir, (db) => db.run(`PRAGMA user_version = ${version}`));
}

export async function seedRecordedActivity(
  directory: string,
  inputs: Array<Pick<Activity, "id"> & Partial<Activity>>,
) {
  if (!existsSync(join(directory, "data", "zinn.sqlite"))) {
    createEmptyDatabase(directory);
  }
  const events: Array<Activity> = inputs.map((input) => ({
    id: input.id,
    created_at: input.created_at ?? Date.UTC(2026, 9, 8, 10, 30),
    actor_name: input.actor_name === undefined ? "Test Agent" : input.actor_name,
    actor_email: input.actor_email === undefined ? "agent@example.com" : input.actor_email,
    actor_kind: input.actor_kind ?? "agent",
    actor_source: input.actor_source ?? null,
    actor_session_id: input.actor_session_id ?? null,
    actor_thread_id: input.actor_thread_id ?? null,
    actor_agent: input.actor_agent ?? null,
    actor_model: input.actor_model ?? null,
    actor_effort: input.actor_effort ?? null,
    actor_client: input.actor_client ?? null,
    actor_directory: input.actor_directory ?? null,
    entity_type: input.entity_type ?? "task",
    entity_id: input.entity_id ?? "11111111-1234-7000-8000-123456abcdef",
    action: input.action ?? "edit",
    changes: input.changes ?? null,
  }));
  withTestDb(directory, (db) => {
    const insert = db.query(
      "INSERT INTO activity (id, created_at, actor_name, actor_email, actor_kind, actor_source, actor_session_id, actor_thread_id, actor_agent, actor_model, actor_effort, actor_client, actor_directory, entity_type, entity_id, action, changes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const event of events) {
      insert.run(
        event.id,
        event.created_at,
        event.actor_name,
        event.actor_email,
        event.actor_kind,
        event.actor_source,
        event.actor_session_id,
        event.actor_thread_id,
        event.actor_agent,
        event.actor_model,
        event.actor_effort,
        event.actor_client,
        event.actor_directory,
        event.entity_type,
        event.entity_id,
        event.action,
        event.changes === null ? null : JSON.stringify(event.changes),
      );
    }
  });
  return events;
}
