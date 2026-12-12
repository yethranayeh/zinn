#!/usr/bin/env bun

import packageJson from "./package.json" with { type: "json" };
import { versionSpellings } from "./src/flag-spellings.js";

const args = process.argv.slice(2);
const isVersionRequest = args.length === 1 && versionSpellings.includes(args[0]!);

if (isVersionRequest) {
  console.info(packageJson.version);
} else {
  const { runCommandLine } = await import("./src/cli.js");
  await runCommandLine(args);
}
