/** Tells whether the current network is metered, so local checks can skip downloads on a phone hotspot. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SOURCE_PATH = join(import.meta.dir, "network-cost.swift");
const CACHE_DIRECTORY = join(import.meta.dir, "..", "node_modules", ".cache", "network-cost");
const METERED_RATINGS = new Set(["expensive", "constrained"]);
// Set to 1 to run downloading checks on a metered network anyway.
export const ALLOW_METERED_VARIABLE = "ZINN_ALLOW_METERED";

/** Whether a rating printed by network-cost.swift means a metered network. */
export function isMeteredRating(rating: string) {
  return METERED_RATINGS.has(rating.trim());
}

/** The current network's rating, or "unknown" off macOS or when the detector cannot run. */
export function readNetworkRating(): string {
  if (process.platform !== "darwin") {
    return "unknown";
  }

  const source = readFileSync(SOURCE_PATH);
  const binary = join(
    CACHE_DIRECTORY,
    createHash("sha256").update(source).digest("hex").slice(0, 16),
  );
  if (!existsSync(binary)) {
    mkdirSync(CACHE_DIRECTORY, { recursive: true });
    const compiled = Bun.spawnSync(["swiftc", "-O", SOURCE_PATH, "-o", binary], { stderr: "pipe" });
    if (compiled.exitCode !== 0) {
      return "unknown";
    }
  }

  const result = Bun.spawnSync([binary], { stderr: "pipe" });
  return result.exitCode === 0 ? result.stdout.toString().trim() : "unknown";
}

/** Whether checks that download should skip: a metered network, unless the owner allowed it. */
export function shouldSkipDownloads(env: Record<string, string | undefined> = process.env) {
  return env[ALLOW_METERED_VARIABLE] !== "1" && isMeteredRating(readNetworkRating());
}
