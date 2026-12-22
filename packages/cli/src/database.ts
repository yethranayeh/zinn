import type { LockWait, MigrateResult, OpenPolicy } from "@zinn-dev/core";

import packageJson from "../package.json" with { type: "json" };
import { currentActor } from "./actor.js";
import { diagnostic } from "./lib.js";
import { RELEASE_MODE } from "./release-identity.js";
import { noteCommittedUpgrade } from "./telemetry.js";

const MS_PER_SECOND = 1000;

/** Says once on stderr that the command waits for another process to finish with the database. */
export function reportLockWait({ budgetMs }: LockWait) {
  diagnostic(
    `Another process is using the database. Waiting up to ${budgetMs / MS_PER_SECOND} seconds for it to finish.`,
  );
}

export function formatDatabaseUpgrade({
  previousVersion,
  finalVersion,
  backupPath,
}: MigrateResult) {
  return `Upgraded the database from schema version ${previousVersion} to ${finalVersion}. A backup was saved to ${backupPath}`;
}

/** How the CLI asks core to open the database. */
export function getCliOpenPolicy(): OpenPolicy {
  return {
    client: "cli",
    version: packageJson.version,
    // The script the CLI runs from; the runtime itself when there is none.
    executable: process.argv[1] ?? process.execPath,
    release: RELEASE_MODE,
    // Looked up only for an upgrade, since finding a person starts git.
    actor: currentActor,
    onWait: reportLockWait,
    onUpgrade: (result) => {
      noteCommittedUpgrade(result);
      diagnostic(formatDatabaseUpgrade(result));
    },
  };
}
