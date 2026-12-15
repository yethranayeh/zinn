// Kept free of Zinn imports: the published entry loads it before the bundle at `src/cli.js`
import { existsSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { enableCompileCache as enableNodeCompileCache } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

/** Core's MAIN_FOLDER_NAME, which this file cannot import */
export const ZINN_FOLDER_NAME = ".zinn";
const CACHE_FOLDER_NAMES = ["cache", "compile"] as const;
/** Core's data folder and `DB_FILE_NAME`, which this file cannot import */
const DATABASE_PATH_PARTS = ["data", "zinn.sqlite"] as const;

type Environment = Record<string, string | undefined>;

/** The cache folder for one CLI and Node version: <Zinn folder>/cache/compile/<versions> */
export function compileCacheFolder(options: {
  env: Environment;
  home: string;
  cliVersion: string;
  nodeVersion: string;
  arch: string;
}) {
  const zinnFolder = options.env.ZINN_DIR ?? join(options.home, ZINN_FOLDER_NAME);
  const parent = join(zinnFolder, ...CACHE_FOLDER_NAMES);
  const name = `${options.cliVersion}-${options.nodeVersion}-${options.arch}`;

  return { zinnFolder, parent, name, directory: join(parent, name) };
}

function isRealDirectory(path: string) {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Removes every entry directly in cache/compile except `keep`
 * ! Skipped when cache or compile is a link, so a removal never reaches outside the Zinn folder
 */
export function removeOtherCompileCaches(zinnFolder: string, keep: string) {
  const cacheFolder = join(zinnFolder, CACHE_FOLDER_NAMES[0]);
  const parent = join(cacheFolder, CACHE_FOLDER_NAMES[1]);

  if (!isRealDirectory(cacheFolder) || !isRealDirectory(parent)) {
    return;
  }

  for (const name of readdirSync(parent)) {
    if (name !== keep) {
      rmSync(join(parent, name), { recursive: true, force: true });
    }
  }
}

/**
 * Turns on Node's compile cache in the Zinn folder for this CLI and Node version.
 * It only writes into a Zinn folder that already holds the database, and leaves the cache to the user when they set Node's own variables.
 */
export function enableCompileCache(cliVersion: string, env: Environment = process.env) {
  const isBun = process.versions.bun !== undefined;
  const userChoseCache =
    env.NODE_COMPILE_CACHE !== undefined || env.NODE_DISABLE_COMPILE_CACHE !== undefined;

  if (isBun || userChoseCache) {
    return;
  }

  const folder = compileCacheFolder({
    env,
    home: homedir(),
    cliVersion,
    nodeVersion: process.version,
    arch: process.arch,
  });

  if (!existsSync(join(folder.zinnFolder, ...DATABASE_PATH_PARTS))) {
    return;
  }

  if (!isRealDirectory(folder.directory)) {
    try {
      removeOtherCompileCaches(folder.zinnFolder, folder.name);
    } catch {
      // A cache is only an optimization, so a failed removal must not fail the command
    }
  }

  enableNodeCompileCache(folder.directory);
}
