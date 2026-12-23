import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { MAIN_FOLDER_NAME } from "../../core/src/constant";
import { storagePaths } from "../../core/src/storage";
import {
  compileCacheFolder,
  enableCompileCache,
  removeOtherCompileCaches,
  ZINN_FOLDER_NAME,
} from "./compile-cache";

function withFolder(run: (root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "zinn-compile-cache-"));
  try {
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function writeFile(path: string, text = "kept") {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

const versions = { cliVersion: "1.2.3", nodeVersion: "v26.13.0", arch: "arm64" };

test("the cache folder is in ZINN_DIR, or in the home folder's Zinn folder, named by both versions", () => {
  expect(ZINN_FOLDER_NAME).toBe(MAIN_FOLDER_NAME);
  expect(compileCacheFolder({ env: { ZINN_DIR: "/store" }, home: "/home/a", ...versions })).toEqual(
    {
      zinnFolder: "/store",
      parent: join("/store", "cache", "compile"),
      name: "1.2.3-v26.13.0-arm64",
      directory: join("/store", "cache", "compile", "1.2.3-v26.13.0-arm64"),
    },
  );
  expect(compileCacheFolder({ env: {}, home: "/home/a", ...versions }).directory).toBe(
    join("/home/a", ".zinn", "cache", "compile", "1.2.3-v26.13.0-arm64"),
  );
});

test("removing other caches keeps the current one and everything outside cache/compile", () => {
  withFolder((root) => {
    const zinn = join(root, "zinn");
    const compile = join(zinn, "cache", "compile");
    writeFile(join(compile, "current", "entry"));
    writeFile(join(compile, "1.0.0-v24.16.0-arm64", "entry"));
    writeFile(join(compile, "loose-file"));
    writeFile(join(zinn, "cache", "other", "entry"));
    writeFile(join(zinn, "data", "zinn.sqlite"));
    writeFile(join(root, "outside", "entry"));
    symlinkSync(join(root, "outside"), join(compile, "link"));

    removeOtherCompileCaches(zinn, "current");

    expect(readdirSync(compile)).toEqual(["current"]);
    expect(existsSync(join(compile, "current", "entry"))).toBe(true);
    expect(existsSync(join(zinn, "cache", "other", "entry"))).toBe(true);
    expect(existsSync(join(zinn, "data", "zinn.sqlite"))).toBe(true);
    // The link is removed, never the folder it points to
    expect(existsSync(join(root, "outside", "entry"))).toBe(true);
  });
});

test("nothing is removed when cache or compile is a link", () => {
  for (const linked of ["cache", "compile"]) {
    withFolder((root) => {
      const zinn = join(root, "zinn");
      const target = join(root, "target");
      writeFile(join(target, "compile", "entry"));
      writeFile(join(target, "entry"));
      if (linked === "cache") {
        mkdirSync(zinn);
        symlinkSync(target, join(zinn, "cache"));
      } else {
        mkdirSync(join(zinn, "cache"), { recursive: true });
        symlinkSync(target, join(zinn, "cache", "compile"));
      }

      removeOtherCompileCaches(zinn, "current");

      expect(existsSync(join(target, "compile", "entry"))).toBe(true);
      expect(existsSync(join(target, "entry"))).toBe(true);
    });
  }
});

test("removing other caches without a cache folder changes nothing", () => {
  withFolder((root) => {
    removeOtherCompileCaches(join(root, "zinn"), "current");
    expect(readdirSync(root)).toEqual([]);
  });
});

test("under Bun the CLI leaves the compile cache off and writes nothing", () => {
  withFolder((root) => {
    enableCompileCache("1.2.3", { ZINN_DIR: root });
    expect(readdirSync(root)).toEqual([]);
  });
});

/** Runs enableCompileCache under Node, since under Bun it does nothing */
function enableUnderNode(zinnFolder: string) {
  const moduleUrl = pathToFileURL(join(import.meta.dir, "compile-cache.ts")).href;
  const script = `import(${JSON.stringify(moduleUrl)}).then((m) => m.enableCompileCache("1.2.3"))`;
  const result = Bun.spawnSync(["node", "-e", script], {
    env: { PATH: process.env.PATH ?? "", ZINN_DIR: zinnFolder },
  });
  expect(result.exitCode).toBe(0);
}

test("under Node an existing Zinn folder without a database gets no cache folder", () => {
  withFolder((root) => {
    writeFile(join(root, "settings.json"), "{}");
    enableUnderNode(root);
    expect(readdirSync(root)).toEqual(["settings.json"]);
  });
  withFolder((root) => {
    enableUnderNode(root);
    expect(readdirSync(root)).toEqual([]);
  });
});

test("under Node a Zinn folder with a database gets a cache folder", () => {
  withFolder((root) => {
    writeFile(storagePaths(root).databasePath);
    enableUnderNode(root);
    expect(existsSync(join(root, "cache", "compile"))).toBe(true);
  });
});
