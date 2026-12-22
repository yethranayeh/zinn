import { expect, test } from "bun:test";

import { descriptionChords, descriptionHintSegments } from "./description-hint.ts";

const hintText = (platform: NodeJS.Platform) =>
  descriptionHintSegments(platform)
    .map((segment) => segment.text)
    .join("");

test("macOS shows Ctrl chords and never Cmd or Mac wording", () => {
  expect(descriptionChords("darwin")).toEqual({
    newline: "Enter",
    save: ["Ctrl+Enter", "Ctrl+S"],
    cancel: "Esc",
  });
  const text = hintText("darwin");
  expect(text).toBe("[Enter] adds a line. [Ctrl+Enter] or [Ctrl+S] saves. [Esc] cancels.");
  expect(text).not.toMatch(/cmd/i);
  expect(text).not.toMatch(/\bmac\b/i);
});

test.each(["linux", "win32", "freebsd"] as const)(
  "%s shows the working Ctrl chords without Mac wording",
  (platform) => {
    expect(descriptionChords(platform)).toEqual({
      newline: "Enter",
      save: ["Ctrl+Enter", "Ctrl+S"],
      cancel: "Esc",
    });
    expect(hintText(platform)).toBe(
      "[Enter] adds a line. [Ctrl+Enter] or [Ctrl+S] saves. [Esc] cancels.",
    );
    expect(hintText(platform)).not.toMatch(/cmd/i);
    expect(hintText(platform)).not.toMatch(/\bmac\b/i);
  },
);

test("hint segments dim only the brackets and keep the surrounding prose plain", () => {
  const segments = descriptionHintSegments("darwin");
  const brackets = segments.filter((segment) => segment.bracket).map((segment) => segment.text);
  expect(brackets).toEqual(["[", "]", "[", "]", "[", "]", "[", "]"]);
  expect(segments.filter((segment) => !segment.bracket).map((segment) => segment.text)).toEqual([
    "Enter",
    " adds a line. ",
    "Ctrl+Enter",
    " or ",
    "Ctrl+S",
    " saves. ",
    "Esc",
    " cancels.",
  ]);
});
