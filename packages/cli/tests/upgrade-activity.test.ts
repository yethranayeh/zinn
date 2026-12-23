import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { recordingHookCommand } from "../../../scripts/recording-hook.ts";
import { latestVersion, MIGRATIONS } from "../../core/src/migrations/registry";
import { upgradeSchema } from "../../core/src/migrations/runner";
import { seedBaseline } from "../../core/src/migrations/testing";
import { openDatabase } from "../../core/src/sqlite/bun";
import packageJson from "../package.json";
import { backupFiles, runZinn, runZinnAs, withIsolatedZinnDir, withTestDb } from "../test-helpers";

const CURRENT_VERSION = latestVersion(MIGRATIONS);
const PREVIOUS_VERSION = CURRENT_VERSION - 1;
const UPGRADER = { AI_AGENT: "upgrade-agent", ZINN_SESSION_ID: "upgrade-session" };

/** A store whose database holds the seeded project APP one schema version behind. */
function createOlderDatabase(store: string) {
  const databasePath = join(store, "data", "zinn.sqlite");
  mkdirSync(dirname(databasePath), { recursive: true });
  const db = openDatabase(databasePath);
  try {
    seedBaseline(db);
    upgradeSchema(
      db,
      MIGRATIONS.filter(({ version }) => version <= PREVIOUS_VERSION),
    );
  } finally {
    db.close();
  }
  return databasePath;
}

function readDatabaseEvents(store: string) {
  return withTestDb(store, (db) =>
    db
      .query<{ id: string; action: string }, []>(
        "SELECT id, action FROM activity WHERE entity_type = 'database'",
      )
      .all(),
  );
}

async function listActivity(store: string, args: Array<string> = []) {
  const result = await runZinn(["activity", "list", ...args, "--json"], store);
  expect(result.code, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as Array<Record<string, unknown>>;
}

function expectedUpgradeEvent(store: string) {
  return expect.objectContaining({
    entity_type: "database",
    entity_id: "database",
    action: "upgrade",
    task_key: null,
    actor_name: "upgrade-agent",
    actor_kind: "agent",
    actor_session_id: "upgrade-session",
    changes: {
      previous_version: PREVIOUS_VERSION,
      version: CURRENT_VERSION,
      zinn_version: packageJson.version,
      backup: backupFiles(store)[0],
    },
  });
}

test("ZINN-662: an automatic upgrade records one event that unscoped and action selections show", async () => {
  await withIsolatedZinnDir(async (store) => {
    createOlderDatabase(store);

    const opened = await runZinnAs(["task", "list", "APP"], store, UPGRADER);
    expect(opened.code, opened.stderr).toBe(0);
    expect(backupFiles(store)).toHaveLength(1);

    const upgrades = await listActivity(store, ["--action", "upgrade"]);
    expect(upgrades).toEqual([expectedUpgradeEvent(store)]);
    const event = upgrades[0]!;
    expect((await listActivity(store)).filter((item) => item.entity_type === "database")).toEqual([
      event,
    ]);
    expect(
      (await listActivity(store, ["--project", "APP"])).some(
        (item) => item.entity_type === "database",
      ),
    ).toBe(false);
    expect(
      (await listActivity(store, ["--task", "APP-1"])).some(
        (item) => item.entity_type === "database",
      ),
    ).toBe(false);

    const text = await runZinn(["activity", "list", "--action", "upgrade"], store);
    expect(text.code, text.stderr).toBe(0);
    expect(text.stdout).toMatch(
      new RegExp(
        `database[\\s|]+upgraded[\\s|]+schema ${PREVIOUS_VERSION} to ${CURRENT_VERSION}\\n`,
      ),
    );

    const view = await runZinn(["activity", "view", String(event.id)], store);
    expect(view.code, view.stderr).toBe(0);
    for (const fact of [
      "previous_version",
      "version",
      "zinn_version",
      packageJson.version,
      "backup",
      backupFiles(store)[0]!,
      "upgrade-agent",
    ]) {
      expect(view.stdout).toContain(fact);
    }
  });
});

test("ZINN-662: zinn migrate records one event, and a second run on the current database records none", async () => {
  await withIsolatedZinnDir(async (store) => {
    createOlderDatabase(store);

    const migrated = await runZinnAs(["migrate"], store, UPGRADER);
    const again = await runZinnAs(["migrate"], store, UPGRADER);

    expect(migrated.code, migrated.stderr).toBe(0);
    expect(again.code, again.stderr).toBe(0);
    expect(await listActivity(store, ["--action", "upgrade"])).toEqual([
      expectedUpgradeEvent(store),
    ]);
  });
});

test("ZINN-662: fresh creation and restore record no event, and the first open after an older restore records one", async () => {
  await withIsolatedZinnDir(async (root) => {
    const store = join(root, "store");
    mkdirSync(store);
    expect((await runZinn(["project", "create", "NEW"], store)).code).toBe(0);
    expect(readDatabaseEvents(store)).toEqual([]);

    const source = join(root, "source");
    const olderBackup = createOlderDatabase(source);
    const restored = await runZinn(["restore", olderBackup, "--yes", "--json"], store);
    expect(restored.code, restored.stderr).toBe(0);
    expect(readDatabaseEvents(store)).toEqual([]);

    expect((await runZinnAs(["task", "list", "APP"], store, UPGRADER)).code).toBe(0);
    expect(readDatabaseEvents(store)).toEqual([expect.objectContaining({ action: "upgrade" })]);
  });
});

test("ZINN-662: configured hooks do not receive the upgrade event of the write that opened the database", async () => {
  await withIsolatedZinnDir(async (store) => {
    createOlderDatabase(store);
    const received = join(store, "record.stdin");
    writeFileSync(
      join(store, "settings.json"),
      JSON.stringify({ hooks: { record: { command: recordingHookCommand(store, "record") } } }),
    );

    const created = await runZinnAs(["project", "create", "NEW"], store, UPGRADER);

    expect(created.code, created.stderr).toBe(0);
    expect(readDatabaseEvents(store)).toHaveLength(1);
    const records = existsSync(received)
      ? readFileSync(received, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
    expect(records.map(({ entity_type, action }) => ({ entity_type, action }))).toEqual([
      { entity_type: "project", action: "create" },
    ]);
  });
});
