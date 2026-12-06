import type { PresentedMigrate } from "../result-schemas.js";
import type { Command } from "../types.js";

import { jsonResult } from "../results.js";
import { migrate, DatabaseChangeAppliedError, MigrationRefusedError } from "@zinn-dev/core";

import { generateCommandUsage, noInput } from "../input.js";
import { formatDatabaseUpgrade, reportLockWait } from "../database.js";
import { diagnostic, output, parseCommandArgs } from "../lib.js";
import { noteCommittedUpgrade } from "../telemetry.js";
import { currentActor } from "../actor.js";
import packageJson from "../../package.json" with { type: "json" };

export const migrateCommand = {
  summary: "Upgrade an existing database to the latest schema version.",
  effects: { domain: "none", storage: "migrate", external: [] },
  confirmation: { kind: "none" },
  input: noInput,
  results: [jsonResult("Migrate")],
  run: (args) => {
    parseCommandArgs(args, noInput);

    try {
      const result: PresentedMigrate = migrate.run(
        { client: "cli", version: packageJson.version, onWait: reportLockWait },
        currentActor(),
      );
      if (result.changed) {
        noteCommittedUpgrade(result);
      }

      output(result, (r) =>
        r.changed
          ? formatDatabaseUpgrade(r)
          : `The database is already at schema version ${r.finalVersion}`,
      );
    } catch (error) {
      if (!(
        error instanceof MigrationRefusedError || error instanceof DatabaseChangeAppliedError
      )) {
        diagnostic("The database is unchanged.");
      }

      throw error;
    }
  },
  help: `${generateCommandUsage("migrate", noInput)}

Upgrade an existing database to the latest schema version.

A backup is saved first, in the same place as \`zinn backup\`, and the upgrade is applied completely or not at all.
Does nothing when the database is already up to date.
Use this command to retry a paused automatic upgrade after fixing the cause of the failure.
Fails, leaving the database as it is, when there is no database with data yet, when it has no schema version, or when it is newer than this Zinn.`,
} satisfies Command;
