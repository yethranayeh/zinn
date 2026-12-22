/** Packs the work tree as a local build and names it by a checksum of its two packed files. */

import type { PackageName, RunCommand } from "../../pack-work-tree.ts";
import type { Runner } from "../runner.ts";

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { packWorkTree } from "../../pack-work-tree.ts";

/** Stands in for the version on the command line. */
export const LOCAL_BUILD = "local";

/** Hex characters of the checksum that name a local build's folders. */
const CHECKSUM_NAME_LENGTH = 12;

const PACKAGE_NAMES: ReadonlyArray<PackageName> = ["cli", "core"];

export type PackageVersions = Record<PackageName, string>;

/** What meta.json records about a local build. */
export type LocalBuildMeta = {
  /** SHA-256 of the CLI archive followed by the core archive. */
  checksum: string;
  /** The versions in the work tree, which the build did not use. */
  workTreeVersions: PackageVersions;
  /** The release-form versions the build was packed with. */
  packedVersions: PackageVersions;
};

export type PackedLocalBuild = LocalBuildMeta & {
  /** Names the build's cache folder and its records, such as local-0123456789ab. */
  name: string;
  archives: Record<PackageName, Uint8Array>;
};

export type SavedLocalBuild = LocalBuildMeta & {
  tarballs: Record<PackageName, string>;
};

export function localBuildChecksum(cliArchive: Uint8Array, coreArchive: Uint8Array): string {
  return createHash("sha256").update(cliArchive).update(coreArchive).digest("hex");
}

export function localBuildName(checksum: string): string {
  return `${LOCAL_BUILD}-${checksum.slice(0, CHECKSUM_NAME_LENGTH)}`;
}

/** A command runner for the packing tools, which must not inherit a publish dry run. */
export function packingCommandRunner(runner: Runner): RunCommand {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && entry[0].toLowerCase() !== "npm_config_dry_run",
    ),
  );
  return async (command, cwd) => {
    const result = await runner.capture(command, { cwd, env: environment });
    if (result.exitCode !== 0) {
      throw new Error(`${command.join(" ")} failed:\n${result.stdout}\n${result.stderr}`.trim());
    }
    return result.stdout;
  };
}

function readVersions(repositoryRoot: string): PackageVersions {
  const versions = {} as PackageVersions;
  for (const name of PACKAGE_NAMES) {
    const manifestPath = path.join(repositoryRoot, "packages", name, "package.json");
    versions[name] = JSON.parse(readFileSync(manifestPath, "utf8")).version as string;
  }
  return versions;
}

/** Packs the work tree, uncommitted changes included, and removes the temporary copy. */
export async function packLocalBuild(options: {
  repositoryRoot: string;
  runner: Runner;
}): Promise<PackedLocalBuild> {
  const root = mkdtempSync(path.join(tmpdir(), "zinn-measure-pack-"));
  try {
    console.log("Packing the work tree");
    const packed = await packWorkTree({
      repositoryDirectory: options.repositoryRoot,
      root,
      run: packingCommandRunner(options.runner),
      releaseVersions: true,
    });
    const archives = {
      cli: new Uint8Array(readFileSync(packed.tarballs.cli)),
      core: new Uint8Array(readFileSync(packed.tarballs.core)),
    };
    const checksum = localBuildChecksum(archives.cli, archives.core);
    return {
      name: localBuildName(checksum),
      checksum,
      workTreeVersions: readVersions(options.repositoryRoot),
      packedVersions: packed.versions,
      archives,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Keeps the packed archives in the build's cache folder, where its install reads them. */
export async function saveLocalBuild(
  build: PackedLocalBuild,
  workDirectory: string,
): Promise<SavedLocalBuild> {
  const tarballsDirectory = path.join(workDirectory, "tarballs");
  await mkdir(tarballsDirectory, { recursive: true });
  const tarballs = {} as Record<PackageName, string>;
  for (const name of PACKAGE_NAMES) {
    tarballs[name] = path.join(
      tarballsDirectory,
      `zinn-dev-${name}-${build.packedVersions[name]}.tgz`,
    );
    await writeFile(tarballs[name], build.archives[name]);
  }
  return {
    checksum: build.checksum,
    workTreeVersions: build.workTreeVersions,
    packedVersions: build.packedVersions,
    tarballs,
  };
}
