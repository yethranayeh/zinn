import { expect, test } from "bun:test";
import { createHash } from "node:crypto";

import { recordFolderPath } from "../record.ts";
import { localBuildChecksum, localBuildName } from "./local-build.ts";

const CLI_ARCHIVE = new TextEncoder().encode("packed cli");
const CORE_ARCHIVE = new TextEncoder().encode("packed core");
const CHANGED_CLI_ARCHIVE = new TextEncoder().encode("packed cli, changed");
const NAME_PATTERN = /^local-[0-9a-f]{12}$/;

test("the checksum is the SHA-256 of the CLI archive followed by the core archive", () => {
  const expected = createHash("sha256").update("packed clipacked core").digest("hex");
  expect(localBuildChecksum(CLI_ARCHIVE, CORE_ARCHIVE)).toBe(expected);
  expect(localBuildChecksum(CORE_ARCHIVE, CLI_ARCHIVE)).not.toBe(expected);
});

test("the same archive bytes give the same name", () => {
  const first = localBuildName(localBuildChecksum(CLI_ARCHIVE, CORE_ARCHIVE));
  const again = localBuildName(localBuildChecksum(new Uint8Array(CLI_ARCHIVE), CORE_ARCHIVE));
  expect(first).toMatch(NAME_PATTERN);
  expect(again).toBe(first);
});

test("different archive bytes give different names", () => {
  const original = localBuildName(localBuildChecksum(CLI_ARCHIVE, CORE_ARCHIVE));
  expect(localBuildName(localBuildChecksum(CHANGED_CLI_ARCHIVE, CORE_ARCHIVE))).not.toBe(original);
  expect(localBuildName(localBuildChecksum(CLI_ARCHIVE, CHANGED_CLI_ARCHIVE))).not.toBe(original);
});

test("a local build's record folder names the build and never looks like a version", () => {
  const name = localBuildName(localBuildChecksum(CLI_ARCHIVE, CORE_ARCHIVE));
  const folder = recordFolderPath("/results", `time-${name}`, new Date("2026-12-12T16:00:00"));
  expect(folder).toBe(`/results/20261212-160000-time-${name}`);
});
