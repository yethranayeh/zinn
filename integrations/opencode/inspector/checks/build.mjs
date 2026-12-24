import { transformSync } from "@babel/core";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { build as viteBuild } from "vite";

const packageDirectory = resolve(import.meta.dir, "..");
const argument = (name) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};
const source = resolve(argument("--source") ?? join(packageDirectory, "pkg"));
const output = resolve(argument("--output") ?? join(packageDirectory, "dist"));
const psychoscriptSource = join(packageDirectory, "psychoscript");

// Files that only serve development in the authored folder, not the shipped plugin.
const isDevelopmentFile = (name) =>
  name === "tsconfig.json" ||
  name === "package.json" ||
  name === "node_modules" ||
  name.startsWith(".DS_Store") ||
  /\.test\.(ts|tsx|js|jsx)$/.test(name);

const copyPsychoscript = (from, to) => {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (isDevelopmentFile(entry.name)) {
      continue;
    }
    const target = join(to, entry.name);
    if (entry.isDirectory()) {
      copyPsychoscript(join(from, entry.name), target);
    } else {
      cpSync(join(from, entry.name), target);
    }
  }
};

// Build beside the output so every staged file can be renamed into place atomically.
mkdirSync(dirname(output), { recursive: true });
const stagingDirectory = mkdtempSync(join(dirname(output), ".build-"));

try {
  for (const file of readdirSync(source)) {
    if (!/\.(ts|tsx)$/.test(file) || file.endsWith(".test.ts")) {
      continue;
    }
    // Compile JSX against @opentui/solid so it shares the plugin's Solid instance.
    const result = transformSync(readFileSync(join(source, file), "utf8"), {
      filename: file,
      babelrc: false,
      configFile: false,
      presets: [
        ["@babel/preset-typescript", { isTSX: true, allExtensions: true }],
        ["babel-preset-solid", { generate: "universal", moduleName: "@opentui/solid" }],
      ],
    });
    if (result?.code === null || result?.code === undefined) {
      throw new Error(`Babel produced no code for ${file}`);
    }
    const code = result.code.replace(/(from\s+["'])(\.\/[^"']+)\.(ts|tsx)(["'])/g, "$1$2.js$4");
    writeFileSync(join(stagingDirectory, file.replace(/\.(ts|tsx)$/, ".js")), code);
  }

  // The Vite plugin writes the GUI bundle here instead of into the output directory.
  process.env.ZINN_GUI_OUT_FILE = join(stagingDirectory, "gui-experimental.cjs");
  await viteBuild({
    configFile: join(packageDirectory, "vite.config.ts"),
    root: packageDirectory,
    logLevel: "warn",
  });

  // The Psychoscript plugin folder ships authored TypeScript and gets the package version.
  const packageVersion = JSON.parse(
    readFileSync(join(packageDirectory, "package.json"), "utf8"),
  ).version;
  const manifestPath = join(psychoscriptSource, "plugin.toml");
  const manifest = readFileSync(manifestPath, "utf8");
  const versionLine = /^version\s*=\s*"[^"]*"\s*$/m;
  if (!versionLine.test(manifest)) {
    throw new Error("psychoscript/plugin.toml has no version line");
  }
  if (
    typeof packageVersion !== "string" ||
    !/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(packageVersion)
  ) {
    throw new Error(`package.json has no valid semver version: ${packageVersion}`);
  }
  copyPsychoscript(psychoscriptSource, join(stagingDirectory, "psychoscript"));
  writeFileSync(
    join(stagingDirectory, "psychoscript", "plugin.toml"),
    manifest.replace(versionLine, `version = "${packageVersion}"`),
  );

  const requiredFiles = [
    "index.js",
    "tui.js",
    "gui-experimental.cjs",
    "psychoscript/plugin.toml",
    "psychoscript/init.ts",
  ];
  for (const file of requiredFiles) {
    if (!existsSync(join(stagingDirectory, file))) {
      throw new Error(`The build did not produce ${file}`);
    }
  }

  // Replace the old entries only after the whole build has succeeded.
  const stagedEntries = readdirSync(stagingDirectory);
  mkdirSync(output, { recursive: true });
  for (const entry of stagedEntries) {
    const target = join(output, entry);
    if (existsSync(target)) {
      renameSync(target, join(stagingDirectory, `.old-${entry}`));
    }
    renameSync(join(stagingDirectory, entry), target);
  }
  for (const entry of readdirSync(output)) {
    if (!stagedEntries.includes(entry)) {
      rmSync(join(output, entry), { recursive: true, force: true });
    }
  }
} finally {
  rmSync(stagingDirectory, { recursive: true, force: true });
}
