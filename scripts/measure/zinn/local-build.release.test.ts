import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { createRunner } from "../quiet-session/runner.ts";
import { packLocalBuild } from "./local-build.ts";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
// Each pack builds both packages, and the test packs twice.
const PACK_TIMEOUT_MS = 240_000;

test(
  "packing the same work tree twice gives the same checksum, so its cache folder is reused",
  async () => {
    const runner = createRunner();
    const first = await packLocalBuild({ repositoryRoot: REPOSITORY_ROOT, runner });
    const second = await packLocalBuild({ repositoryRoot: REPOSITORY_ROOT, runner });

    expect(second.checksum).toBe(first.checksum);
    expect(second.name).toBe(first.name);
    expect(second.packedVersions).toEqual(first.packedVersions);
    expect(Object.values(first.packedVersions).some((version) => version.includes("-"))).toBe(
      false,
    );
  },
  PACK_TIMEOUT_MS,
);
