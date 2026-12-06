import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { minimumNodeVersion } from "../docs/src/config/site.ts";
import { listWorkingTreeFiles, readNodeMinimum } from "./package-fixture.ts";

const repositoryDirectory = fileURLToPath(new URL("..", import.meta.url));
// "Node.js 24.16.0 or newer", "[Node.js](https://nodejs.org/) 24.16.0 or newer"
const STATED_MINIMUM_PATTERN = /Node(?:\.js)?\]?(?:\([^)\s]*\))?\s+(\d+\.\d+\.\d+) or newer/g;
// Release notes keep the requirement of their release. The Codex plugin declares its own minimum.
const SKIPPED_PATHS = [
  "docs/src/releases/",
  "integrations/codex/",
  "docs/src/content/integrations/codex.mdx",
];

test("every stated Node.js minimum matches the CLI and core engines field", () => {
  const { version } = readNodeMinimum(repositoryDirectory);
  expect(minimumNodeVersion).toBe(version);

  const statements: Array<{ location: string; stated: string }> = [];
  for (const path of listWorkingTreeFiles(repositoryDirectory)) {
    const isDocument = path.endsWith(".md") || path.endsWith(".mdx");
    if (!isDocument || SKIPPED_PATHS.some((skipped) => path.startsWith(skipped))) {
      continue;
    }
    const lines = readFileSync(join(repositoryDirectory, path), "utf8").split("\n");
    lines.forEach((line, index) => {
      for (const match of line.matchAll(STATED_MINIMUM_PATTERN)) {
        statements.push({ location: `${path}:${index + 1}`, stated: match[1]! });
      }
    });
  }

  expect(statements.length).toBeGreaterThan(0);
  expect(statements.filter(({ stated }) => stated !== version)).toEqual([]);
});
