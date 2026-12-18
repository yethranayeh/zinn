import { expect, test } from "bun:test";
import { strict as assert } from "node:assert";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CoreError } from "./errors";
import { getBackupStorage, getConfiguredStorage, getStorage, resolveStorage } from "./storage";
import { withEnvironment } from "./testing";

// Resolution only reads settings; these cases never open a database.
const importFixture = fileURLToPath(new URL("./import/testing.ts", import.meta.url));
const USER_HOME = homedir();

function withResolution<T>(environment: Record<string, string | undefined>, check: () => T): T {
  const cwd = mkdtempSync(join(tmpdir(), "zinn-constant-cwd-"));
  try {
    return withEnvironment({ ...environment, ZINN_DIR: undefined }, check, cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("a test run without ZINN_DIR refuses the user's own default folder", () => {
  withResolution({ NODE_ENV: "test", HOME: USER_HOME }, () => {
    expect(() => getStorage()).toThrow(join(USER_HOME, ".zinn"));
  });
});

test("a test run with a temporary HOME gets that HOME's default folder", () => {
  const home = mkdtempSync(join(tmpdir(), "zinn-constant-home-"));
  try {
    withResolution({ NODE_ENV: "test", HOME: home }, () => {
      expect(getStorage().directory).toBe(join(home, ".zinn"));
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("outside a test run the user's own default folder is used", () => {
  withResolution({ NODE_ENV: undefined, HOME: USER_HOME }, () => {
    expect(getStorage().directory).toBe(join(USER_HOME, ".zinn"));
  });
});

test("ZINN_DIR gives an env store in that folder, with its paths inside it", () => {
  const home = join(tmpdir(), "zinn-constant-unused-home");
  const directory = join(tmpdir(), "zinn-constant-store");

  expect(
    resolveStorage({ cwd: home, env: { ZINN_DIR: directory, NODE_ENV: "test" }, home }),
  ).toEqual({
    directory,
    source: "env",
    settingsPath: null,
    dataDirectory: join(directory, "data"),
    databasePath: join(directory, "data", "zinn.sqlite"),
    backupDirectory: join(directory, "backups"),
    logDirectory: join(directory, "logs"),
    defaultDirectory: join(home, ".zinn"),
  });
});

test("without ZINN_DIR the store is the default folder in the given home", () => {
  const home = join(tmpdir(), "zinn-constant-home");
  const defaultDirectory = join(home, ".zinn");

  expect(resolveStorage({ cwd: home, env: {}, home })).toEqual({
    directory: defaultDirectory,
    source: "default",
    settingsPath: null,
    dataDirectory: join(defaultDirectory, "data"),
    databasePath: join(defaultDirectory, "data", "zinn.sqlite"),
    backupDirectory: join(defaultDirectory, "backups"),
    logDirectory: join(defaultDirectory, "logs"),
    defaultDirectory,
  });
});

test("the resolver refuses a test run's default folder outside the temporary directory, without a child process", () => {
  const cwd = join(tmpdir(), "zinn-constant-unused-cwd");

  expect(() => resolveStorage({ cwd, env: { NODE_ENV: "test" }, home: USER_HOME })).toThrow(
    join(USER_HOME, ".zinn"),
  );
});

test("importing core resolves nothing, so a ZINN_DIR set after the import is the one used", () => {
  const coreModule = JSON.stringify(fileURLToPath(new URL("../index.ts", import.meta.url)));
  const directory = mkdtempSync(join(tmpdir(), "zinn-constant-lazy-"));
  const later = join(directory, "later");
  mkdirSync(later);
  const childEnvironment: Record<string, string | undefined> = { ...process.env };
  delete childEnvironment.ZINN_DIR;

  try {
    // ? Without ZINN_DIR at import, an eager resolution would throw the test-run refusal for this HOME.
    const result = Bun.spawnSync([process.execPath, importFixture, "environment", later], {
      env: { ...childEnvironment, NODE_ENV: "test", HOME: USER_HOME },
      cwd: directory,
    });

    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toEqual({
      directory: later,
      source: "env",
      sameOnReuse: false,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a snapshot keeps the first working folder, resolves its database path and leaves the backup folder configured", () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "zinn-storage-anchor-")));
  const store = join(directory, "store");
  const elsewhere = join(directory, "elsewhere");
  mkdirSync(store);
  mkdirSync(elsewhere);
  symlinkSync(store, join(directory, "link"), "dir");

  try {
    withEnvironment(
      { ZINN_DIR: "link" },
      () => {
        getStorage();
        process.chdir(elsewhere);
        const storage = getStorage();

        expect(storage.directory).toBe(join(directory, "link"));
        expect<string>(storage.databasePath).toBe(join(store, "data", "zinn.sqlite"));
        expect(storage.dataDirectory).toBe(join(store, "data"));
        expect(storage.backupDirectory).toBe(join(directory, "link", "backups"));
        expect<string>(getBackupStorage(storage).backupDirectory).toBe(join(store, "backups"));
      },
      directory,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a dangling backups link does not refuse the store, and resolving the folder names it", () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "zinn-storage-backups-")));
  const store = join(directory, "store");
  mkdirSync(store);

  try {
    withEnvironment({ ZINN_DIR: store }, () => {
      symlinkSync(join(directory, "missing"), join(store, "backups"), "dir");

      expect(getStorage().backupDirectory).toBe(join(store, "backups"));
      expect<string>(getStorage().databasePath).toBe(join(store, "data", "zinn.sqlite"));
      expect(() => getBackupStorage()).toThrow(
        expect.objectContaining({
          kind: "storage",
          facts: { entity: "backup", backupDirectory: join(store, "backups") },
        }),
      );
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("logDirectory sits in the store and is not created, and a broken link there does not refuse the store", () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "zinn-storage-logs-")));
  const store = join(directory, "store");
  mkdirSync(store);

  try {
    withEnvironment({ ZINN_DIR: store }, () => {
      const { logDirectory } = getStorage();

      expect(logDirectory).toBe(join(store, "logs"));
      expect(existsSync(logDirectory)).toBe(false);

      symlinkSync(join(directory, "missing"), logDirectory, "dir");

      expect(getStorage().logDirectory).toBe(logDirectory);

      // The configured paths survive a store whose database path cannot be resolved.
      writeFileSync(join(store, "data"), "not a folder");

      expect(getConfiguredStorage().logDirectory).toBe(logDirectory);
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a refused store is not cached, and its mkdir hint handles spaces and shell quotes", () => {
  const directory = mkdtempSync(join(tmpdir(), "zinn-constant-refusal-"));
  const selected = join(directory, "store with ' quote");

  try {
    withEnvironment(
      { ZINN_DIR: selected },
      () => {
        let refusal: unknown;
        try {
          getStorage();
        } catch (error) {
          refusal = error;
        }
        assert.ok(refusal instanceof CoreError);
        assert.equal(refusal.kind, "storage");
        assert.equal(refusal.facts.reason, "invalid_storage");
        assert.equal(refusal.facts.path, selected);
        assert.equal(existsSync(selected), false);
        const command = refusal.message.match(/`(mkdir -p [^`]+)`/)![1]!;
        assert.equal(Bun.spawnSync(["/bin/sh", "-c", command]).exitCode, 0);
        assert.equal(getStorage().directory, selected);
        assert.equal(existsSync(getStorage().dataDirectory), false);
      },
      directory,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// ? ZINN-56: the settings files choose the store, below ZINN_DIR. Temporary folders only.
function withRoot(check: (root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "zinn-constant-settings-"));

  try {
    check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function writeSettings(path: string, content: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
}

function storageSettings(directory: string) {
  return { storage: { directory } };
}

/** A repository with a .git folder, its zinn.local.json and the global settings file of a home inside root. */
function layout(root: string) {
  const home = join(root, "home");
  const repository = join(root, "repository");
  mkdirSync(join(repository, ".git"), { recursive: true });
  mkdirSync(home, { recursive: true });

  return {
    home,
    repository,
    globalFile: join(home, ".zinn", "settings.json"),
    localFile: join(repository, "zinn.local.json"),
  };
}

test("ZINN_DIR wins over storage.directory in both settings files", () => {
  withRoot((root) => {
    const { home, repository, localFile } = layout(root);
    const zinnDirectory = join(root, "env-store");
    writeSettings(join(zinnDirectory, "settings.json"), storageSettings("global-store"));
    writeSettings(localFile, storageSettings("local-store"));

    const storage = resolveStorage({ cwd: repository, env: { ZINN_DIR: zinnDirectory }, home });

    expect(storage.source).toBe("env");
    expect(storage.directory).toBe(zinnDirectory);
    expect(storage.settingsPath).toBeNull();
  });
});

test("the per-codebase file wins over the global file, and the global file over the default folder", () => {
  withRoot((root) => {
    const { home, repository, globalFile, localFile } = layout(root);
    writeSettings(globalFile, storageSettings("global-store"));

    expect(resolveStorage({ cwd: repository, env: {}, home })).toEqual({
      directory: join(home, ".zinn", "global-store"),
      source: "global",
      settingsPath: globalFile,
      dataDirectory: join(home, ".zinn", "global-store", "data"),
      databasePath: join(home, ".zinn", "global-store", "data", "zinn.sqlite"),
      backupDirectory: join(home, ".zinn", "global-store", "backups"),
      logDirectory: join(home, ".zinn", "global-store", "logs"),
      defaultDirectory: join(home, ".zinn"),
    });

    writeSettings(localFile, storageSettings("local-store"));
    const storage = resolveStorage({ cwd: repository, env: {}, home });

    expect(storage.source).toBe("local");
    expect(storage.directory).toBe(join(repository, "local-store"));
    expect(storage.settingsPath).toBe(localFile);
  });
});

test("without settings files the store is the default folder, and no settings file is created", () => {
  withRoot((root) => {
    const { home, repository, globalFile } = layout(root);

    const storage = resolveStorage({ cwd: repository, env: {}, home });

    expect(storage.source).toBe("default");
    expect(storage.directory).toBe(join(home, ".zinn"));
    expect(existsSync(globalFile)).toBe(false);
    expect(existsSync(join(home, ".zinn"))).toBe(false);
  });
});

test("a relative storage.directory gives the same store from any subfolder of the repository", () => {
  withRoot((root) => {
    const { home, repository, localFile } = layout(root);
    const nested = join(repository, "packages", "app");
    mkdirSync(nested, { recursive: true });
    writeSettings(localFile, storageSettings("../stores/app"));

    for (const cwd of [repository, join(repository, "packages"), nested]) {
      expect(resolveStorage({ cwd, env: {}, home }).directory).toBe(join(root, "stores", "app"));
    }
  });
});

test("~ and ~/ in storage.directory start at the given home, and any other value is used as written", () => {
  withRoot((root) => {
    const { home, repository, globalFile, localFile } = layout(root);
    const directoryFor = (directory: string) => {
      writeSettings(localFile, storageSettings(directory));
      return resolveStorage({ cwd: repository, env: {}, home }).directory;
    };

    expect(directoryFor("~")).toBe(home);
    expect(directoryFor("~/stores/app")).toBe(join(home, "stores", "app"));
    expect(directoryFor("~user/store")).toBe(join(repository, "~user", "store"));
    expect(directoryFor("stores/~/app")).toBe(join(repository, "stores", "~", "app"));
    expect(directoryFor(join(root, "absolute"))).toBe(join(root, "absolute"));

    rmSync(localFile);
    writeSettings(globalFile, storageSettings("~/from-global"));

    expect(resolveStorage({ cwd: repository, env: {}, home }).directory).toBe(
      join(home, "from-global"),
    );
  });
});

test("an invalid codebase settings file fails without ZINN_DIR and is ignored with it", () => {
  withRoot((root) => {
    const { home, repository, localFile } = layout(root);
    writeSettings(localFile, { storage: { directory: 42 } });

    expect(() => resolveStorage({ cwd: repository, env: {}, home })).toThrow(localFile);

    const zinnDirectory = join(root, "env-store");
    expect(
      resolveStorage({ cwd: repository, env: { ZINN_DIR: zinnDirectory }, home }).directory,
    ).toBe(zinnDirectory);
    expect(existsSync(zinnDirectory)).toBe(false);
  });
});

test("invalid settings in the ZINN_DIR directory fail with that file's path", () => {
  withRoot((root) => {
    const { home, repository } = layout(root);
    const zinnDirectory = join(root, "env-store");
    const settingsFile = join(zinnDirectory, "settings.json");
    writeSettings(settingsFile, { defaultProject: 42 });

    expect(() =>
      resolveStorage({ cwd: repository, env: { ZINN_DIR: zinnDirectory }, home }),
    ).toThrow(settingsFile);
    expect(existsSync(join(zinnDirectory, "data"))).toBe(false);
  });
});

test("a test run refuses a store chosen by a settings file outside the temporary directory, naming the file", () => {
  withRoot((root) => {
    const { home, repository, globalFile, localFile } = layout(root);
    // ? Resolution creates nothing, so this folder is only named, never made.
    const outside = join(USER_HOME, "zinn-test-store-never-created");
    const testRun = { NODE_ENV: "test" };

    writeSettings(globalFile, storageSettings(outside));
    expect(() => resolveStorage({ cwd: repository, env: testRun, home })).toThrow(globalFile);
    expect(() => resolveStorage({ cwd: repository, env: testRun, home })).toThrow(outside);

    writeSettings(localFile, storageSettings(outside));
    expect(() => resolveStorage({ cwd: repository, env: testRun, home })).toThrow(localFile);
    expect(() => resolveStorage({ cwd: repository, env: testRun, home })).toThrow(outside);
    expect(existsSync(outside)).toBe(false);
  });
});

test("a test run allows a settings-chosen store inside the temporary directory, and other runs allow any", () => {
  withRoot((root) => {
    const { home, repository, localFile } = layout(root);
    const outside = join(USER_HOME, "zinn-test-store-never-created");

    writeSettings(localFile, storageSettings("store"));
    expect(resolveStorage({ cwd: repository, env: { NODE_ENV: "test" }, home }).directory).toBe(
      join(repository, "store"),
    );

    writeSettings(localFile, storageSettings(outside));
    expect(resolveStorage({ cwd: repository, env: {}, home }).directory).toBe(outside);
    expect(existsSync(outside)).toBe(false);
  });
});

test("importing core reads no settings file, so a zinn.local.json written after the import is the one used", () => {
  withRoot((root) => {
    const coreModule = JSON.stringify(fileURLToPath(new URL("../index.ts", import.meta.url)));
    const { home, repository, localFile } = layout(root);
    const childEnvironment: Record<string, string | undefined> = { ...process.env };
    delete childEnvironment.ZINN_DIR;
    mkdirSync(join(repository, "store"));

    // ? The child starts in an empty folder, then writes the file and moves into the repository.
    const result = Bun.spawnSync(
      [process.execPath, importFixture, "settings", localFile, repository],
      { env: { ...childEnvironment, NODE_ENV: "test", HOME: home }, cwd: home },
    );

    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
    // ? process.cwd() gives the real path, so the store is under the repository's real path.
    expect(JSON.parse(result.stdout.toString())).toEqual({
      directory: join(realpathSync(repository), "store"),
      source: "local",
    });
  });
});
