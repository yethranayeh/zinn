import type { ResolvedPath } from "../database-path.ts";
import type { DriverArgs, OpenOptions, SqliteDriver, SqliteValue } from "./database.ts";
import type { SQLInputValue } from "node:sqlite";

import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import { isNamedBindings, openResolvedWith, openWith, opensExistingOnly } from "./database.ts";

/**
 * bun:sqlite binds a number as INTEGER when Number.isSafeInteger is true and it is not -0, and as REAL otherwise.
 *  node:sqlite binds every number as REAL, which stores 5 as '5.0' in text and JSON.
 * Passing the numbers Bun binds as INTEGER as bigint makes node:sqlite bind them as INTEGER too.
 * @link https://bun.com/docs/runtime/sqlite#integers
 */
function nodeValue(value: SqliteValue) {
  const isBunInteger =
    typeof value === "number" && Number.isSafeInteger(value) && !Object.is(value, -0);

  return isBunInteger ? BigInt(value) : value;
}

// node:sqlite takes named bindings as one object in place of the positional values.
function nodeArgs(args: DriverArgs) {
  const [first] = args;

  if (args.length === 1 && isNamedBindings(first)) {
    const named = Object.entries(first).map(([name, value]) => [name, nodeValue(value)]);
    return [Object.fromEntries(named)] as Array<SQLInputValue>;
  }

  return (args as Array<SqliteValue>).map(nodeValue) as Array<SQLInputValue>;
}

// node:sqlite returns rows with a null prototype; core works with ordinary objects.
function toPlainRow(row: object | undefined) {
  return row == null ? null : { ...row };
}

/**
 * node:sqlite has no option to open read-write without `SQLITE_OPEN_CREATE`,
 *  but it opens a `file:` URL as a URI.
 * `mode=rw` in the URI drops the create flag, so a missing file is not created.
 * The URL percent-encodes characters such as ?, # and %, and SQLite decodes them back.
 * Only for this driver: bun:sqlite on Linux and Windows reads a file: URL as a plain filename.
 * @link https://www.sqlite.org/uri.html
 */
function existingOnlyUrl(path: string) {
  const url = pathToFileURL(path);
  url.searchParams.set("mode", "rw");
  return url;
}

export const driver: SqliteDriver = {
  connect(path, options) {
    const location = opensExistingOnly(options) ? existingOnlyUrl(path) : path;
    // node:sqlite turns foreign keys on by default; start from SQLite's default like bun:sqlite.
    const db = new DatabaseSync(location, {
      readOnly: options.readonly ?? false,
      enableForeignKeyConstraints: false,
    });

    return {
      prepare(sql) {
        const statement = db.prepare(sql);
        statement.setReadBigInts(true);

        return {
          get: (...args) => toPlainRow(statement.get(...nodeArgs(args))),
          all: (...args) => statement.all(...nodeArgs(args)).map((row) => toPlainRow(row)),
          run: (...args) => statement.run(...nodeArgs(args)),
        };
      },
      exec: (sql) => db.exec(sql),
      get inTransaction() {
        return db.isTransaction;
      },
      close: () => db.close(),
    };
  },
  resultCode(error) {
    const isSqliteError =
      error instanceof Error && "code" in error && error.code === "ERR_SQLITE_ERROR";

    if (isSqliteError && "errcode" in error && typeof error.errcode === "number") {
      return error.errcode;
    }

    return null;
  },
};

export function openDatabase(path: string, options?: OpenOptions) {
  return openWith(driver, path, options);
}

export function openResolvedDatabase(databasePath: ResolvedPath, options?: OpenOptions) {
  return openResolvedWith(driver, databasePath, options);
}
