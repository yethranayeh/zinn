import { accessSync, constants, statSync } from "node:fs";
import { dirname } from "node:path";

import { CoreError } from "./errors.js";
import { isSqliteErrorFamily } from "./sqlite/database.js";

/** A WAL database can require writes beside the file even when the command only reads */
export function databaseDirectoryWriteError(error: unknown, databasePath: string) {
  if (
    !isSqliteErrorFamily(error, "SQLITE_CANTOPEN") &&
    !isSqliteErrorFamily(error, "SQLITE_READONLY")
  ) {
    return undefined;
  }

  // Keep the original error for a missing file or an invalid database path
  try {
    if (!statSync(databasePath).isFile()) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  const directory = dirname(databasePath);
  try {
    accessSync(directory, constants.W_OK);
  } catch (accessError) {
    const code = (accessError as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
      return new CoreError(
        `Zinn cannot write to its data folder ${directory}. A sandbox or filesystem permissions can prevent this`,
        "storage",
        {
          entity: "database",
          reason: code === "EROFS" ? "read_only" : "permission_denied",
          path: directory,
          databasePath,
        },
        { cause: error },
      );
    }
  }

  return undefined;
}
