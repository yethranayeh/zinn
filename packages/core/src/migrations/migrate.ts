import type { BackupCreateInput } from "../db/backup.js";
import type { Actor } from "../schemas/actor.js";
import type { UpgradeOptions } from "./upgrade.js";

import { openResolvedDatabase } from "#sqlite";

import type { ResolvedPath } from "../database-path.js";
import { applyConnectionSettings } from "../connection.js";
import { attachSuppressed } from "../sqlite/database.js";
import { classifyDatabase } from "./classify.js";
import { upgradeDatabase } from "./upgrade.js";
import { CoreError, DatabaseChangeAppliedError } from "../errors.js";

/** Thrown when the database is in a state that `migrate` leaves alone, so nothing was attempted. */
export class MigrationRefusedError extends CoreError {
  override name = "MigrationRefusedError";
}

export type MigrateResult = {
  databasePath: string;
  previousVersion: number;
  finalVersion: number;
  changed: boolean;
  /** The snapshot taken before upgrading, null when nothing changed. */
  backupPath: string | null;
};

export type MigrateOptions = Omit<UpgradeOptions, "backup" | "automatic" | "actor"> & {
  /** Where snapshots go, and the client and version that name the running code. */
  backup: BackupCreateInput & { directory: string };
  /** Who upgrades, recorded on the activity event. */
  actor: Actor;
};

function generateNewerDatabaseError(
  databasePath: string,
  version: number,
  latestVersion: number,
  { client, version: buildVersion }: BackupCreateInput,
) {
  return new MigrationRefusedError(
    `The database at ${databasePath} has schema version ${version}, but this build (${client} ${buildVersion}) reaches only version ${latestVersion}. It was left unchanged. Use a newer Zinn version`,
    "conflict",
    {
      entity: "database",
      databasePath,
      schemaVersion: version,
      supportedSchemaVersion: latestVersion,
      reason: "newer_database",
    },
  );
}

/**
 * The explicit, deliberate upgrade of an older database to the latest schema version.
 * Refuses a database that is absent, empty, unmarked or newer than this build, and leaves it as it is.
 * A DB detected as *current* is left alone without a lock or backup.
 */
export function migrateDatabase(
  databasePath: ResolvedPath,
  { backup, migrations, ...upgrade }: MigrateOptions,
): MigrateResult {
  const { state, version, latestVersion } = classifyDatabase(databasePath, migrations);

  switch (state) {
    case "absent":
    case "empty":
      throw new MigrationRefusedError(
        `There is no Zinn database with data at ${databasePath} to upgrade. A new database is created with the latest schema the first time Zinn writes to it`,
        "missing",
        { entity: "database", databasePath },
      );
    case "unmarked":
      throw new MigrationRefusedError(
        `The database at ${databasePath} has no schema version. Zinn cannot upgrade it. Restore a backup with \`zinn restore <backup-file>\``,
        "conflict",
        {
          entity: "database",
          databasePath,
          schemaVersion: version,
          supportedSchemaVersion: latestVersion,
          reason: "unmarked_database",
        },
      );
    case "newer":
      throw generateNewerDatabaseError(databasePath, version, latestVersion, backup);
    case "current":
      return {
        databasePath,
        previousVersion: version,
        finalVersion: version,
        changed: false,
        backupPath: null,
      };
    case "older":
      break;
  }

  const db = openResolvedDatabase(databasePath);
  let migrated: MigrateResult | undefined;

  try {
    applyConnectionSettings(db);
    db.exec("PRAGMA foreign_keys = ON");

    const result = upgradeDatabase(db, { ...upgrade, backup, migrations });

    // Another caller may have upgraded the database to a newer build's version while this waited.
    if (result.status === "newer") {
      throw generateNewerDatabaseError(databasePath, result.previousVersion, latestVersion, backup);
    }

    const { status: _status, ...outcome } = result;
    migrated = outcome;
    db.close();
    return migrated;
  } catch (error) {
    try {
      db.close();
    } catch (closeError) {
      attachSuppressed(error, closeError);
    }

    if (migrated?.changed) {
      throw new DatabaseChangeAppliedError("upgrade", migrated, migrated.finalVersion, error);
    }
    throw error;
  }
}
