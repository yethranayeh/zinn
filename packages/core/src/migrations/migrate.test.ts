import type { Database } from "../sqlite/database";
import type { Migration } from "./registry";

import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";

import { openDatabase } from "#sqlite";
import { resolveDatabasePath } from "../database-path";
import { classifyDatabase } from "./classify";
import { migrateDatabase, MigrationRefusedError } from "./migrate";
import { latestVersion, MIGRATIONS } from "./registry";
import { createLatestSchema, upgradeSchema } from "./runner";
import { rebuildTask, seedBaseline, snapshot, withDirectory } from "./testing";
import { upgradeDatabase } from "./upgrade";

const PLENTY_OF_SPACE = { availableBytes: 2 ** 40, blockBytes: 4096, device: 1 };
// Without search permission, stat of a path inside the folder fails with EACCES.
const UNSEARCHABLE_DIRECTORY_MODE = 0o600;
const WRITABLE_DIRECTORY_MODE = 0o700;
/** Windows ignores a folder's mode, and root may search anyway */
const doFolderModesBind = process.platform !== "win32" && process.getuid?.() !== 0;

const upgradeTask: Migration = {
  version: 2,
  name: "rebuild task",
  rebuilds: ["task"],
  apply: rebuildTask,
};
const options = (directory: string, migrations: ReadonlyArray<Migration>) => ({
  backup: { directory: join(directory, "backups"), client: "test", version: "1.2.3" },
  migrations,
  actor: ACTOR,
  readFreeSpace: () => PLENTY_OF_SPACE,
});

function withDatabase(directory: string, prepare: (db: Database) => void) {
  const path = join(directory, "zinn.sqlite");
  const db = openDatabase(path);

  try {
    db.exec("PRAGMA journal_mode = WAL");
    prepare(db);
  } finally {
    db.close();
  }

  return resolveDatabasePath(path);
}

function snapshotOf(path: string) {
  const db = openDatabase(path);

  try {
    return snapshot(db);
  } finally {
    db.close();
  }
}

const LATEST = latestVersion(MIGRATIONS);
/** A version bump after the shipped migrations that changes nothing else. */
const NEXT_STEP: Migration = { version: LATEST + 1, name: "next step", rebuilds: [], apply() {} };
const ACTOR = { name: "Test Human", email: null, kind: "human" as const, sessionId: "session-1" };

/** The seeded baseline brought to a shipped schema version. */
function atVersion(version: number) {
  return (db: Database) => {
    seedBaseline(db);
    upgradeSchema(
      db,
      MIGRATIONS.filter((migration) => migration.version <= version),
    );
  };
}

function readUpgradeEvents(path: string) {
  const db = openDatabase(path);

  try {
    return db
      .query<Record<string, unknown>, []>(
        "SELECT * FROM activity WHERE entity_type = 'database' ORDER BY rowid",
      )
      .all()
      .map((row) => ({ ...row, changes: JSON.parse(String(row.changes)) }));
  } finally {
    db.close();
  }
}

function versionedAt(version: number) {
  return (db: Database) => {
    seedBaseline(db);
    db.exec(`PRAGMA user_version = ${version}`);
  };
}

test("classifies every state without creating anything", () => {
  withDirectory((directory) => {
    const absent = resolveDatabasePath(join(directory, "absent.sqlite"));
    expect(classifyDatabase(absent, [])).toEqual({ state: "absent", version: 0, latestVersion: 1 });
    expect(existsSync(absent)).toBe(false);

    const emptyDir = join(directory, "empty");
    mkdirSync(emptyDir);
    const empty = withDatabase(emptyDir, () => {});
    expect(classifyDatabase(empty, []).state).toBe("empty");

    const unmarkedDir = join(directory, "unmarked");
    mkdirSync(unmarkedDir);
    const unmarked = withDatabase(unmarkedDir, (db) => {
      seedBaseline(db);
      db.exec("PRAGMA user_version = 0");
    });
    expect(classifyDatabase(unmarked, [])).toEqual({
      state: "unmarked",
      version: 0,
      latestVersion: 1,
    });

    const databaseDirectory = join(directory, "database");
    mkdirSync(databaseDirectory);
    const database = withDatabase(databaseDirectory, seedBaseline);
    expect(classifyDatabase(database, []).state).toBe("current");
    expect(classifyDatabase(database, [upgradeTask])).toEqual({
      state: "older",
      version: 1,
      latestVersion: 2,
    });

    const newerDir = join(directory, "newer");
    mkdirSync(newerDir);
    const newer = withDatabase(newerDir, versionedAt(5));
    expect(classifyDatabase(newer, [upgradeTask])).toEqual({
      state: "newer",
      version: 5,
      latestVersion: 2,
    });

    expect(readdirSync(directory).sort()).toEqual(["database", "empty", "newer", "unmarked"]);
  });
});

test("a path below a regular file or an inaccessible directory is refused", () => {
  withDirectory((directory) => {
    const file = join(directory, "file");
    writeFileSync(file, "not a folder");
    expect(() => classifyDatabase(resolveDatabasePath(join(file, "zinn.sqlite")), [])).toThrow(
      expect.objectContaining({
        kind: "storage",
        facts: { entity: "database", databasePath: join(file, "zinn.sqlite") },
        cause: expect.objectContaining({ code: "ENOTDIR" }),
      }),
    );

    const unsearchable = join(directory, "unsearchable");
    mkdirSync(unsearchable);
    chmodSync(unsearchable, UNSEARCHABLE_DIRECTORY_MODE);
    try {
      if (doFolderModesBind) {
        expect(() =>
          classifyDatabase(resolveDatabasePath(join(unsearchable, "zinn.sqlite")), []),
        ).toThrow();
      }
    } finally {
      chmodSync(unsearchable, WRITABLE_DIRECTORY_MODE);
    }

    expect(readdirSync(directory).sort()).toEqual(["file", "unsearchable"]);
  });
});

test("an absent database is refused and no file or directory is created", () => {
  withDirectory((directory) => {
    const path = resolveDatabasePath(join(directory, "data", "zinn.sqlite"));

    expect(() => migrateDatabase(path, options(directory, []))).toThrow(MigrationRefusedError);
    expect(readdirSync(directory)).toEqual([]);
  });
});

test("an empty database is refused and left empty", () => {
  withDirectory((directory) => {
    const path = withDatabase(directory, () => {});
    const before = snapshotOf(path);

    expect(() => migrateDatabase(path, options(directory, [upgradeTask]))).toThrow(
      MigrationRefusedError,
    );
    expect(snapshotOf(path)).toEqual(before);
    expect(existsSync(join(directory, "backups"))).toBe(false);
  });
});

test("an unmarked database is refused and keeps schema, data and version", () => {
  withDirectory((directory) => {
    const path = withDatabase(directory, (db) => {
      seedBaseline(db);
      db.exec("PRAGMA user_version = 0");
    });
    const before = snapshotOf(path);

    expect(() => migrateDatabase(path, options(directory, [upgradeTask]))).toThrow(
      expect.objectContaining({
        kind: "conflict",
        facts: expect.objectContaining({
          reason: "unmarked_database",
          schemaVersion: 0,
          databasePath: path,
        }),
      }),
    );
    expect(snapshotOf(path)).toEqual(before);
    expect(existsSync(join(directory, "backups"))).toBe(false);
  });
});

test("a newer database is refused with both versions and the running build, and left unchanged", () => {
  withDirectory((directory) => {
    const path = withDatabase(directory, versionedAt(7));
    const before = snapshotOf(path);

    expect(() => migrateDatabase(path, options(directory, [upgradeTask]))).toThrow(
      expect.objectContaining({
        kind: "conflict",
        facts: expect.objectContaining({
          reason: "newer_database",
          schemaVersion: 7,
          supportedSchemaVersion: 2,
          databasePath: path,
        }),
        message: expect.stringMatching(/(?=.*test)(?=.*1\.2\.3)/s),
      }),
    );
    expect(snapshotOf(path)).toEqual(before);
    expect(existsSync(join(directory, "backups"))).toBe(false);
  });
});

test("a current database is a no-op with no backup", () => {
  withDirectory((directory) => {
    const path = withDatabase(directory, seedBaseline);
    const before = snapshotOf(path);

    expect(migrateDatabase(path, options(directory, []))).toEqual({
      databasePath: realpathSync(path),
      previousVersion: 1,
      finalVersion: 1,
      changed: false,
      backupPath: null,
    });
    expect(snapshotOf(path)).toEqual(before);
    expect(existsSync(join(directory, "backups"))).toBe(false);
  });
});

test("an older database is upgraded after a backup that is kept and still opens", () => {
  withDirectory((directory) => {
    const path = withDatabase(directory, atVersion(LATEST));
    const before = snapshotOf(path);

    const result = migrateDatabase(path, options(directory, [...MIGRATIONS, NEXT_STEP]));

    // An upgraded database reports the path SQLite resolved, which differs where the folder is a symlink.
    expect(result).toMatchObject({
      databasePath: realpathSync(path),
      previousVersion: LATEST,
      finalVersion: LATEST + 1,
      changed: true,
    });
    expect(result.backupPath).not.toBeNull();
    const after = snapshotOf(path);
    expect(after.version).toBe(LATEST + 1);
    // The upgrade adds its own activity event and leaves every other row as it was.
    const { activity: activityBefore, ...rowsBefore } = before.rows;
    const { activity: activityAfter, ...rowsAfter } = after.rows;
    expect(rowsAfter).toEqual(rowsBefore);
    expect(activityAfter).toEqual([
      ...activityBefore!,
      expect.objectContaining({ entity_type: "database", action: "upgrade" }),
    ]);

    const backup = openDatabase(result.backupPath!);
    try {
      expect(backup.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
      expect(snapshot(backup)).toEqual(before);
    } finally {
      backup.close();
    }
  });
});

test("a failed upgrade leaves the database as it was and keeps the backup", () => {
  withDirectory((directory) => {
    const path = withDatabase(directory, seedBaseline);
    const before = snapshotOf(path);
    const failing: Migration = {
      version: 2,
      name: "fails",
      rebuilds: [],
      apply() {
        throw new Error("migration broke");
      },
    };

    expect(() => migrateDatabase(path, options(directory, [failing]))).toThrow("migration broke");
    expect(snapshotOf(path)).toEqual(before);
    expect(readdirSync(join(directory, "backups"))).toHaveLength(1);
  });
});

test("ZINN-662: an upgrade over several versions records one event with its versions, release, backup name and actor", () => {
  withDirectory((directory) => {
    const startVersion = LATEST - 2;
    const path = withDatabase(directory, atVersion(startVersion));

    const result = migrateDatabase(path, options(directory, MIGRATIONS));

    expect(result.changed).toBe(true);
    expect(readUpgradeEvents(path)).toEqual([
      expect.objectContaining({
        entity_type: "database",
        entity_id: "database",
        action: "upgrade",
        actor_name: "Test Human",
        actor_kind: "human",
        actor_session_id: "session-1",
        changes: {
          previous_version: startVersion,
          version: LATEST,
          zinn_version: "1.2.3",
          backup: basename(result.backupPath!),
        },
      }),
    ]);
  });
});

test("ZINN-662: a current database records no event", () => {
  withDirectory((directory) => {
    const path = withDatabase(directory, atVersion(LATEST));

    expect(migrateDatabase(path, options(directory, MIGRATIONS)).changed).toBe(false);
    expect(readUpgradeEvents(path)).toEqual([]);
  });
});

test("ZINN-662: a failing event insert rolls the upgrade back", () => {
  withDirectory((directory) => {
    const path = withDatabase(directory, atVersion(LATEST));
    const before = snapshotOf(path);
    const refusesActivity: Migration = {
      version: LATEST + 1,
      name: "refuse activity",
      rebuilds: [],
      apply(db) {
        db.exec(
          "CREATE TRIGGER refuse_activity BEFORE INSERT ON activity BEGIN SELECT RAISE(ABORT, 'activity refused'); END",
        );
      },
    };

    expect(() =>
      migrateDatabase(path, options(directory, [...MIGRATIONS, refusesActivity])),
    ).toThrow("activity refused");
    expect(snapshotOf(path)).toEqual(before);
  });
});

test("ZINN-662: an upgrade without an actor and fresh creation record no event", () => {
  withDirectory((directory) => {
    const path = withDatabase(directory, atVersion(LATEST - 1));
    const db = openDatabase(path);
    try {
      const { actor: _actor, ...withoutActor } = options(directory, MIGRATIONS);
      expect(upgradeDatabase(db, withoutActor).status).toBe("upgraded");
    } finally {
      db.close();
    }
    expect(readUpgradeEvents(path)).toEqual([]);

    const freshDirectory = join(directory, "fresh");
    mkdirSync(freshDirectory);
    const fresh = withDatabase(freshDirectory, (connection) => createLatestSchema(connection));
    expect(readUpgradeEvents(fresh)).toEqual([]);
  });
});
