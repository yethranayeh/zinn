/** Bundles the CLI with its staged core and third-party packages into one file for Node. */
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

export const PUBLISHED_IDENTITY = 'export const RELEASE_MODE = "published";\n';

const WORKSPACE_PREFIX = "workspace:";
const NODE_MODULES = `${sep}node_modules${sep}`;
const CORE_NAME = "@zinn-dev/core";
const IDENTITY_PATH = join("src", "release-identity.js");
const BUNDLE_NAME = "cli.js";
/** Input files a bundle may read: emitted JavaScript and JSON, never TypeScript sources. */
const BUNDLE_INPUT_EXTENSION = /\.(?:c|m)?js$|\.json$/;
/** The licence file names packages ship, such as LICENSE or LICENSE.md. */
const LICENCE_FILE = /^licen[cs]e(?:\.(?:md|txt))?$/i;

type Manifest = {
  name: string;
  version: string;
  license?: string;
  dependencies?: Record<string, string>;
  [field: string]: unknown;
};

export type InlinedPackage = { name: string; version: string; license: string; directory: string };

function readManifest(directory: string): Manifest {
  return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
}

/** Names of the registry packages a manifest depends on at runtime. */
function registryDependencies(manifest: Manifest) {
  return Object.entries(manifest.dependencies ?? {})
    .filter(([, range]) => !range.startsWith(WORKSPACE_PREFIX))
    .map(([name]) => name);
}

function isInside(path: string, directory: string) {
  const fromDirectory = relative(directory, path);
  return fromDirectory !== "" && !fromDirectory.startsWith("..") && !fromDirectory.startsWith(sep);
}

/** The package folder of a file inside node_modules, from its last node_modules segment. */
function packageDirectoryOf(path: string) {
  const start = path.lastIndexOf(NODE_MODULES);

  if (start === -1) {
    return undefined;
  }

  const segments = path.slice(start + NODE_MODULES.length).split(sep);
  const nameLength = segments[0]!.startsWith("@") ? 2 : 1;
  return path.slice(0, start + NODE_MODULES.length) + segments.slice(0, nameLength).join(sep);
}

/**
 * Checks every file the bundle read: the staged CLI, the staged core and one copy of each allowed
 * registry package. Workspace sources, development links and a second copy of any package fail.
 */
export function checkBundleInputs(options: {
  inputs: Array<string>;
  stagedCli: string;
  stagedCore: string;
  allowedPackages: ReadonlyArray<string>;
}): Array<InlinedPackage> {
  const { stagedCli, stagedCore } = options;
  const stagedCliModules = join(stagedCli, "node_modules");
  const stagedCoreModules = join(stagedCore, "node_modules");
  const packages = new Map<string, InlinedPackage>();

  for (const input of options.inputs) {
    if (!existsSync(input)) {
      throw new Error(`The bundle read a file that cannot be found: ${input}`);
    }
    if (!BUNDLE_INPUT_EXTENSION.test(input)) {
      throw new Error(`The bundle read a file that is not emitted JavaScript or JSON: ${input}`);
    }

    const isStagedCli = isInside(input, stagedCli) && !isInside(input, stagedCliModules);
    const isStagedCore = isInside(input, stagedCore) && !isInside(input, stagedCoreModules);

    if (isStagedCli || isStagedCore) {
      continue;
    }

    const directory = packageDirectoryOf(input);
    const manifest = directory === undefined ? undefined : readManifest(directory);

    if (directory === undefined || manifest === undefined) {
      throw new Error(`The bundle read a file outside the staged release: ${input}`);
    }

    if (!options.allowedPackages.includes(manifest.name)) {
      throw new Error(
        `The bundle read ${manifest.name}, which is not a runtime dependency: ${input}`,
      );
    }

    const known = packages.get(manifest.name);

    if (known === undefined) {
      packages.set(manifest.name, {
        name: manifest.name,
        version: manifest.version,
        license: manifest.license ?? "unknown",
        directory,
      });
    } else if (known.directory !== directory) {
      throw new Error(
        `The bundle read two copies of ${manifest.name}: ${known.directory} and ${directory}`,
      );
    }
  }

  for (const identity of [join(stagedCli, IDENTITY_PATH), join(stagedCore, IDENTITY_PATH)]) {
    if (!options.inputs.includes(identity)) {
      throw new Error(`The bundle does not contain the release identity ${identity}`);
    }
  }

  return [...packages.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/** The notices file: each inlined package with its version, licence and the licence text it ships. */
export function writeThirdPartyNotices(packages: ReadonlyArray<InlinedPackage>) {
  const sections = packages.map((inlined) => {
    const licenceFile = readdirSync(inlined.directory).find((name) => LICENCE_FILE.test(name));

    if (licenceFile === undefined) {
      throw new Error(`${inlined.name} ${inlined.version} ships no licence file`);
    }

    const text = readFileSync(join(inlined.directory, licenceFile), "utf8").trimEnd();
    return `## ${inlined.name} ${inlined.version}\n\nLicence: ${inlined.license}\n\n${text}\n`;
  });

  return [
    "# Third-party notices\n",
    "The file src/cli.js contains code from the packages below. Each section names the package and the version included, followed by the licence text that package ships.\n",
    ...sections,
  ].join("\n");
}

/** Copies an emitted package into staging, so its release identity can be written there. */
function stagePackage(outputDirectory: string, stagedDirectory: string) {
  cpSync(outputDirectory, stagedDirectory, {
    recursive: true,
    // Development dependency links must not enter release staging.
    filter: (source) => source !== join(outputDirectory, "node_modules"),
  });
  writeFileSync(join(stagedDirectory, IDENTITY_PATH), PUBLISHED_IDENTITY);
}

/**
 * Copies the registry dependencies of the given packages into one staged node_modules, one copy
 * per name. Two packages that resolve a name to different folders fail the release.
 */
function stageRegistryDependencies(packageDirectories: Array<string>, stagedModules: string) {
  const sources = new Map<string, string>();

  for (const packageDirectory of packageDirectories) {
    for (const name of registryDependencies(readManifest(packageDirectory))) {
      const source = realpathSync(join(packageDirectory, "node_modules", name));
      const known = sources.get(name);

      if (known !== undefined && known !== source) {
        throw new Error(
          `The CLI and core resolve ${name} to different folders: ${known} and ${source}`,
        );
      }
      sources.set(name, source);
    }
  }

  for (const [name, source] of sources) {
    cpSync(source, join(stagedModules, name), { recursive: true });
  }

  return [...sources.keys()];
}

/**
 * Writes the CLI release into the staging directory: the entry point, the bundle at src/cli.js and
 * the files it needs. The bundle is built from staged copies of the CLI and core output, each
 * carrying its published identity, so the development output keeps its source identity.
 */
export async function writeBundledRelease(options: {
  cliDirectory: string;
  coreDirectory: string;
  stagingDirectory: string;
}) {
  const { cliDirectory, coreDirectory, stagingDirectory } = options;
  const cliOutput = join(cliDirectory, "dist");
  const inputsRoot = realpathSync(mkdtempSync(join(tmpdir(), "zinn-release-inputs-")));

  try {
    const stagedCli = join(inputsRoot, "cli");
    const stagedCore = join(stagedCli, "node_modules", CORE_NAME);
    stagePackage(cliOutput, stagedCli);
    stagePackage(join(coreDirectory, "dist"), stagedCore);
    const allowedPackages = stageRegistryDependencies(
      [cliDirectory, coreDirectory],
      join(stagedCli, "node_modules"),
    );

    // Bun names each module in a comment by its path from the working folder, so the build runs
    // inside the staged CLI to keep build-machine paths out of the bundle.
    const metafilePath = join(inputsRoot, "metafile.json");
    const build = Bun.spawnSync(
      [
        "bun",
        "build",
        join("src", BUNDLE_NAME),
        "--target=node",
        "--format=esm",
        `--outdir=${join(stagingDirectory, "src")}`,
        `--metafile=${metafilePath}`,
      ],
      { cwd: stagedCli, stdout: "inherit", stderr: "inherit" },
    );

    if (build.exitCode !== 0) {
      throw new Error(`The CLI bundle failed with exit code ${build.exitCode}`);
    }

    const metafile: { inputs: Record<string, unknown>; outputs: Record<string, unknown> } =
      JSON.parse(readFileSync(metafilePath, "utf8"));

    if (Object.keys(metafile.outputs).length !== 1) {
      throw new Error("The CLI bundle must be a single file.");
    }

    const packages = checkBundleInputs({
      inputs: Object.keys(metafile.inputs).map((input) => resolve(stagedCli, input)),
      stagedCli,
      stagedCore,
      allowedPackages,
    });

    for (const path of [
      "index.js",
      join("src", "compile-cache.js"),
      join("src", "entry-spellings.js"),
      "README.md",
      "LICENSE",
    ]) {
      copyFileSync(join(cliOutput, path), join(stagingDirectory, path));
    }
    chmodSync(join(stagingDirectory, "index.js"), 0o755);
    cpSync(join(cliOutput, "skills"), join(stagingDirectory, "skills"), { recursive: true });
    writeFileSync(
      join(stagingDirectory, "THIRD_PARTY_NOTICES.md"),
      writeThirdPartyNotices(packages),
    );

    // The bundle carries every runtime dependency, and the CLI has no library API to declare.
    const { dependencies, types, ...manifest } = readManifest(cliOutput);
    manifest.exports = { ".": { import: "./index.js" } };
    writeFileSync(join(stagingDirectory, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  } finally {
    rmSync(inputsRoot, { recursive: true, force: true });
  }
}
