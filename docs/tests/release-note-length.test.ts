import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

// Release notes say what changed and link the page that has the detail, so their bullets stay short
const MAX_AVERAGE_WORDS = 30;
const MAX_BULLET_WORDS = 60;
// Notes published before the limit existed, kept as written
const EXEMPT_NOTES = new Set([
  "0.41.0.mdx",
  "0.44.0.mdx",
  "0.45.0.mdx",
  "0.46.0.mdx",
  "0.47.0.mdx",
  "claude-code/0.1.0.mdx",
  "claude-code/0.2.0.mdx",
  "claude-code/0.3.0.mdx",
  "opencode/0.1.0.mdx",
  "opencode/0.5.0.mdx",
  "opencode/0.6.0.mdx",
]);

const releasesDirectory = join(import.meta.dir, "..", "src/releases");
const notes = (await readdir(releasesDirectory, { recursive: true })).filter(
  (file) => file.endsWith(".mdx") && !EXEMPT_NOTES.has(file),
);

/** Words a reader sees in a bullet: link targets, key tags and the list marker do not count. */
function bulletWords(line: string) {
  return line
    .replace(/^\s*-\s+/, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?Kbd\b[^>]*>/g, "")
    .split(/\s+/)
    .filter(Boolean).length;
}

test("link targets, key tags and the list marker do not count as words", () => {
  expect(bulletWords("- Press <Kbd>q</Kbd> to close.")).toBe(4);
  expect(
    bulletWords("- `--plain` prints plain text. See [Color output](/docs/scripting/errors)."),
  ).toBe(7);
});

test.each(notes)("%s keeps its bullets short", async (note) => {
  const text = await Bun.file(join(releasesDirectory, note)).text();
  const counts = text
    .split("\n")
    .filter((line) => /^\s*- /.test(line))
    .map(bulletWords);
  const average = counts.reduce((sum, count) => sum + count, 0) / Math.max(counts.length, 1);

  expect(average).toBeLessThanOrEqual(MAX_AVERAGE_WORDS);
  expect(Math.max(0, ...counts)).toBeLessThanOrEqual(MAX_BULLET_WORDS);
});
