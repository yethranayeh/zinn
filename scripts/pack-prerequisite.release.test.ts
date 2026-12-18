import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { TEST_ENVIRONMENT } from "./test-isolation.ts";

test("packing checks fail clearly when pnpm is unavailable", () => {
  const directory = mkdtempSync(join(tmpdir(), "zinn-pack-prerequisite-"));

  try {
    const script = fileURLToPath(new URL("pack.release.test.ts", import.meta.url));
    const result = Bun.spawnSync([process.execPath, "test", script], {
      env: { ...TEST_ENVIRONMENT, PATH: directory, ZINN_TEST_RUNNER: "1" },
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain("pnpm is required");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
