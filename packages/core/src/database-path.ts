import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { CoreError } from "./errors.ts";

declare const resolvedPathBrand: unique symbol;

/** A path resolved through its nearest existing ancestor. Functions that take one use it as given and never resolve it again. */
export type ResolvedPath = string & { readonly [resolvedPathBrand]: true };

/** Resolves a path through its nearest existing ancestor without creating anything */
function resolveThroughAncestor(path: string) {
  let ancestor = resolve(path);
  const missingSegments: Array<string> = [];

  // `lstat` distinguishes a missing entry from an existing link whose target is missing
  while (lstatSync(ancestor, { throwIfNoEntry: false }) === undefined) {
    const parent = dirname(ancestor);
    if (parent === ancestor) {
      break;
    }

    missingSegments.unshift(basename(ancestor));
    ancestor = parent;
  }

  const resolvedAncestor = realpathSync(ancestor);
  // Windows reports a path below a regular file as missing, where other systems fail with ENOTDIR
  if (missingSegments.length > 0 && !statSync(resolvedAncestor).isDirectory()) {
    throw Object.assign(new Error(`ENOTDIR: not a directory, '${resolvedAncestor}'`), {
      code: "ENOTDIR",
      path: resolvedAncestor,
    });
  }

  return join(resolvedAncestor, ...missingSegments);
}

/** Resolves a database path through its nearest existing ancestor without creating anything */
export function resolveDatabasePath(databasePath: string): ResolvedPath {
  try {
    return resolveThroughAncestor(databasePath) as ResolvedPath;
  } catch (cause) {
    throw new CoreError(
      `Cannot resolve the database path ${databasePath}`,
      "storage",
      { entity: "database", databasePath },
      { cause },
    );
  }
}

/**
 * The device and inode of the file at path, which tell whether the path still leads to the same file.
 * Null when no file is there. `bigint` keeps inode numbers exact on Windows.
 */
export function readFileIdentity(path: string) {
  const file = statSync(path, { bigint: true, throwIfNoEntry: false });

  return file == null ? null : `${file.dev}:${file.ino}`;
}

/** Resolves a backup folder through its nearest existing ancestor without creating anything */
export function resolveBackupDirectory(backupDirectory: string): ResolvedPath {
  try {
    return resolveThroughAncestor(backupDirectory) as ResolvedPath;
  } catch (cause) {
    throw new CoreError(
      `Cannot resolve the backup folder ${backupDirectory}`,
      "storage",
      { entity: "backup", backupDirectory },
      { cause },
    );
  }
}
