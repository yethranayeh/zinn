import type { Actor } from "../index";

import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { openDatabase } from "#sqlite";
import { configureDatabase, InputValidationError, project } from "../index";
import { assertWritable, resetDatabaseForTests } from "./db";
import { ReadOnlyDatabaseError } from "./migrations/open-policy";
import { latestVersion, MIGRATIONS } from "./migrations/registry";
import { upgradeSchema } from "./migrations/runner";
import { seedBaseline, snapshot } from "./migrations/testing";
import { upgradeDatabase } from "./migrations/upgrade";
import { getStorage } from "./storage";
import { withTestHome, withTestStore } from "./testing";

const CURRENT_VERSION = latestVersion(MIGRATIONS);
const PERSON: Actor = { name: "Late Person", email: "late@example.com", kind: "human" };

function configure(actor: Actor | (() => Actor)) {
  configureDatabase({
    client: "test",
    version: "1.0.0",
    executable: "/test/zinn",
    release: "source",
    actor,
  });
}

function withConnection<T>(use: (db: ReturnType<typeof openDatabase>) => T): T {
  const db = openDatabase(getStorage().databasePath);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

/** A database at the baseline version, holding project APP. */
function createOlderDatabase() {
  mkdirSync(getStorage().dataDirectory, { recursive: true });
  withConnection((db) => {
    db.exec("PRAGMA journal_mode = WAL");
    seedBaseline(db);
  });
}

function readDatabase() {
  return withConnection((db) => snapshot(db));
}

function upgradeActors() {
  return withConnection((db) =>
    db
      .query<{ actor_name: string }>(
        "SELECT actor_name FROM activity WHERE entity_type = 'database'",
      )
      .all()
      .map(({ actor_name }) => actor_name),
  );
}

function backups() {
  const directory = join(getStorage().directory, "backups");
  return existsSync(directory) ? readdirSync(directory) : [];
}

function pauseRecords() {
  return readdirSync(getStorage().dataDirectory).filter((name) => name.includes("migration"));
}

function neverCalled(): Actor {
  throw new Error("the actor was looked up without an upgrade");
}

test("ZINN-745: an actor function is not called to create a database or to open a current one", () => {
  withTestStore(() => {
    configure(neverCalled);
    project.create({ key: "NEW" }, PERSON);
    expect(project.getAll()).toHaveLength(1);

    resetDatabaseForTests();
    configure(neverCalled);
    expect(project.getAll()).toHaveLength(1);
    project.create({ key: "MORE" }, PERSON);
  });
});

test("ZINN-745: an actor function is not called for a database that stays read-only", () => {
  withTestHome(() => {
    createOlderDatabase();
    configure(neverCalled);
    expect(project.getAll().map(({ key }) => key)).toEqual(["APP"]);
    expect(() => assertWritable()).toThrow(ReadOnlyDatabaseError);
  });
});

test("ZINN-745: an upgrade calls the function once, before it locks the database or saves a backup", () => {
  withTestStore(() => {
    createOlderDatabase();
    let calls = 0;
    configure(() => {
      calls++;
      expect(backups()).toEqual([]);
      withConnection((other) => {
        // Fails at once if the opening connection holds the write lock
        other.exec("PRAGMA busy_timeout = 0");
        other.exec("BEGIN IMMEDIATE");
        other.exec("UPDATE project SET name = 'Written meanwhile' WHERE key = 'APP'");
        other.exec("COMMIT");
      });
      return PERSON;
    });

    expect(project.getAll().map(({ name }) => name)).toEqual(["Written meanwhile"]);
    project.create({ key: "NEW" }, PERSON);
    expect(calls).toBe(1);
    expect(readDatabase().version).toBe(CURRENT_VERSION);
    expect(upgradeActors()).toEqual(["Late Person"]);
    expect(backups()).toHaveLength(1);
    expect(pauseRecords()).toEqual([]);
  });
});

const BAD_FUNCTIONS: Array<{ name: string; actor: () => unknown }> = [
  {
    name: "throws",
    actor: () => {
      throw new Error("planned lookup failure");
    },
  },
  { name: "returns a promise", actor: () => Promise.resolve(PERSON) },
  { name: "returns nothing", actor: () => undefined },
  { name: "returns a person without a name", actor: () => ({ ...PERSON, name: null }) },
  { name: "returns a blank name", actor: () => ({ ...PERSON, name: "  " }) },
  { name: "returns an unknown field", actor: () => ({ ...PERSON, nickname: "Late" }) },
  {
    name: "calls core",
    actor: () => {
      project.getAll();
      return PERSON;
    },
  },
];

test.each(BAD_FUNCTIONS)(
  "ZINN-745: an actor function that $name fails the open, changes nothing and pauses nothing",
  ({ actor }) => {
    withTestStore(() => {
      createOlderDatabase();
      const before = readDatabase();

      configure(actor as () => Actor);
      expect(() => project.getAll()).toThrow();
      // Asking again in the same process neither upgrades nor opens the database half-way
      expect(() => project.create({ key: "NEW" }, PERSON)).toThrow();
      expect(readDatabase()).toEqual(before);
      expect(backups()).toEqual([]);
      expect(pauseRecords()).toEqual([]);

      resetDatabaseForTests();
      configure(() => PERSON);
      expect(project.getAll().map(({ key }) => key)).toEqual(["APP"]);
      expect(upgradeActors()).toEqual(["Late Person"]);
    });
  },
);

test("ZINN-747: a failed lookup reaches the client as the error its function threw", () => {
  withTestStore(() => {
    createOlderDatabase();
    const failure = new Error("planned lookup failure");
    configure(() => {
      throw failure;
    });

    let caught: unknown;
    try {
      project.getAll();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(failure);
  });
});

test("ZINN-745: when another process upgrades during the lookup, only its upgrade is recorded", () => {
  withTestStore((directory) => {
    createOlderDatabase();
    configure(() => {
      withConnection((other) =>
        upgradeDatabase(other, {
          backup: { directory: join(directory, "backups"), client: "other", version: "2.0.0" },
          actor: { ...PERSON, name: "Faster Person" },
        }),
      );
      return PERSON;
    });

    project.create({ key: "NEW" }, PERSON);
    expect(readDatabase().version).toBe(CURRENT_VERSION);
    expect(upgradeActors()).toEqual(["Faster Person"]);
    expect(backups()).toHaveLength(1);
  });
});

test("ZINN-745: a database that becomes newer during the lookup opens read-only", () => {
  withTestStore(() => {
    createOlderDatabase();
    configure(() => {
      withConnection((other) => {
        upgradeSchema(other);
        other.exec(`PRAGMA user_version = ${CURRENT_VERSION + 1}`);
      });
      return PERSON;
    });

    expect(project.getAll().map(({ key }) => key)).toEqual(["APP"]);
    expect(() => project.create({ key: "NEW" }, PERSON)).toThrow(ReadOnlyDatabaseError);
    expect(readDatabase().version).toBe(CURRENT_VERSION + 1);
    expect(upgradeActors()).toEqual([]);
    expect(backups()).toEqual([]);
  });
});

test("ZINN-745: an actor given as a value is still checked at once", () => {
  withTestStore(() => {
    expect(() => configure({ ...PERSON, name: " " })).toThrow(InputValidationError);
  });
});
