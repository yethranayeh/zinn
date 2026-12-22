/** Packs core and the CLI from a work tree and installs the packed files into a consumer folder. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createPackageTestCopy, PACKAGE_NAMES } from "./package-fixture.ts";

export type PackageName = (typeof PACKAGE_NAMES)[number];

/** Runs a command in a folder and returns its stdout, or throws when it fails. */
export type RunCommand = (command: Array<string>, cwd: string) => Promise<string>;

export type PackedWorkTree = {
  /** The temporary copy of the work tree the packages were built in. */
  repository: string;
  /** The packed archive of each package. */
  tarballs: Record<PackageName, string>;
  /** The version each package was packed with. */
  versions: Record<PackageName, string>;
};

const FIRST_VERSION_FIELD = /("version":\s*")([^"]+)(")/;

/** The release form of a version: the same numbers without a prerelease suffix. */
export function releaseVersion(version: string): string {
  return version.split("-")[0]!;
}

/**
 * Copies the work tree, uncommitted changes included, into root/repository and packs both packages
 * into root/tarballs. With releaseVersions, the copy drops each package's prerelease suffix first, so
 * release preparation runs unchanged. The work tree itself is never edited.
 */
export async function packWorkTree(options: {
  repositoryDirectory: string;
  root: string;
  run: RunCommand;
  releaseVersions: boolean;
}): Promise<PackedWorkTree> {
  const repository = join(options.root, "repository");
  createPackageTestCopy(options.repositoryDirectory, repository);

  const tarballsDirectory = join(options.root, "tarballs");
  mkdirSync(tarballsDirectory);

  const tarballs = {} as Record<PackageName, string>;
  const versions = {} as Record<PackageName, string>;
  for (const name of PACKAGE_NAMES) {
    const directory = join(repository, "packages", name);
    const manifestPath = join(directory, "package.json");
    const manifestText = readFileSync(manifestPath, "utf8");
    if (options.releaseVersions) {
      const edited = manifestText.replace(
        FIRST_VERSION_FIELD,
        (_match, before: string, version: string, after: string) =>
          `${before}${releaseVersion(version)}${after}`,
      );
      writeFileSync(manifestPath, edited);
    }
    const version = JSON.parse(readFileSync(manifestPath, "utf8")).version as string;
    await options.run(
      ["pnpm", "pack", "--dry-run=false", "--pack-destination", tarballsDirectory],
      directory,
    );
    tarballs[name] = join(tarballsDirectory, `zinn-dev-${name}-${version}.tgz`);
    versions[name] = version;
  }

  return { repository, tarballs, versions };
}

/** Installs both packed archives into a folder, with the CLI receiving the packed core. */
export async function installPackedPackages(options: {
  consumer: string;
  tarballs: Record<PackageName, string>;
  run: RunCommand;
  installArguments: Array<string>;
}): Promise<void> {
  writeFileSync(
    join(options.consumer, "package.json"),
    JSON.stringify({
      private: true,
      type: "module",
      dependencies: {
        "@zinn-dev/core": `file:${options.tarballs.core}`,
        "@zinn-dev/cli": `file:${options.tarballs.cli}`,
      },
      pnpm: { overrides: { "@zinn-dev/core": `file:${options.tarballs.core}` } },
    }),
  );
  await options.run(["pnpm", "install", ...options.installArguments], options.consumer);
}
