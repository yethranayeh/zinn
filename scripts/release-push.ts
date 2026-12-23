/** Tells CI whether a push releases a package, as `is_release=true` or `is_release=false` for GITHUB_OUTPUT. */
const DEVELOPMENT_SUFFIX = "-dev";
const MANIFEST_NAME = "package.json";

/** The version of each package manifest, by path. */
export type Versions = Map<string, string>;

/**
 * The packages whose version changed, except those that only started development, such as 0.50.0 to 0.51.0-dev.
 * A push can hold a release and later commits, so 0.50.0-dev to 0.51.0-dev counts too.
 */
export function findReleases(before: Versions, after: Versions) {
  return [...after].flatMap(([path, version]) => {
    const previous = before.get(path);
    if (previous === undefined || previous === version) {
      return [];
    }

    const startsDevelopment =
      !previous.endsWith(DEVELOPMENT_SUFFIX) && version.endsWith(DEVELOPMENT_SUFFIX);
    return startsDevelopment ? [] : [{ path, previous, version }];
  });
}

function git(args: Array<string>) {
  const result = Bun.spawnSync(["git", ...args], { stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`);
  }

  return result.stdout.toString();
}

function readVersions(commit: string): Versions {
  const paths = git(["ls-tree", "-r", "--name-only", commit])
    .split("\n")
    .filter((path) => path === MANIFEST_NAME || path.endsWith(`/${MANIFEST_NAME}`));
  return new Map(
    paths.flatMap((path) => {
      const { version } = JSON.parse(git(["show", `${commit}:${path}`])) as { version?: string };
      return version === undefined ? [] : [[path, version] as const];
    }),
  );
}

if (import.meta.main) {
  const [before, after] = process.argv.slice(2);
  if (before === undefined || after === undefined) {
    throw new Error("Usage: bun scripts/release-push.ts <commit before the push> <pushed commit>");
  }

  const releases = findReleases(readVersions(before), readVersions(after));
  for (const { path, previous, version } of releases) {
    console.error(`${path}: ${previous} to ${version}`);
  }
  console.log(`is_release=${releases.length > 0}`);
}
