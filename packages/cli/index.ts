#!/usr/bin/env bun

import packageJson from "./package.json" with { type: "json" };
import { enableCompileCache } from "./src/compile-cache.js";
import { mayBeDiscovery, versionSpellings } from "./src/entry-spellings.js";

const args = process.argv.slice(2);
const isVersionRequest = args.length === 1 && versionSpellings.includes(args[0]!);

if (isVersionRequest) {
  console.info(packageJson.version);
} else {
  // Enable before bundle load so Node reuses compiled code, skipping discovery since it reads no files.
  if (!mayBeDiscovery(args)) {
    enableCompileCache(packageJson.version);
  }
  const { runCommandLine } = await import("./src/cli.js");
  await runCommandLine(args);
}
