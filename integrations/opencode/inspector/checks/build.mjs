import { transformSync } from "@babel/core";
import { build as viteBuild } from "vite";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const packageDirectory = resolve(import.meta.dir, "..");
const argument = (name) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};
const source = resolve(argument("--source") ?? join(packageDirectory, "pkg"));
const output = resolve(argument("--output") ?? join(packageDirectory, "dist"));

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

  for (const file of ["index.js", "tui.js", "gui-experimental.cjs"]) {
    if (!readdirSync(stagingDirectory).includes(file)) {
      throw new Error(`The build did not produce ${file}`);
    }
  }

  // Replace the old files only after the whole build has succeeded.
  const stagedFiles = readdirSync(stagingDirectory);
  mkdirSync(output, { recursive: true });
  for (const file of stagedFiles) {
    renameSync(join(stagingDirectory, file), join(output, file));
  }
  for (const file of readdirSync(output)) {
    if (!stagedFiles.includes(file)) {
      rmSync(join(output, file), { recursive: true, force: true });
    }
  }
} finally {
  rmSync(stagingDirectory, { recursive: true, force: true });
}
