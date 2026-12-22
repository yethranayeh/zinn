import { expect, test } from "bun:test";

import {
  descriptionChords,
  descriptionHintSegments,
  KEYCAP_BRACKET_OPACITY,
  keycapBracketColor,
  keycapSegments,
} from "./description-hint.ts";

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

test("a keycap wraps the key with dimmed brackets", () => {
  expect(keycapSegments("Enter")).toEqual([
    { text: "[", bracket: true },
    { text: "Enter", bracket: false },
    { text: "]", bracket: true },
  ]);
  expect(keycapSegments("Ctrl+S")[1]).toEqual({ text: "Ctrl+S", bracket: false });
});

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

test("bracket colour keeps the RGB and scales alpha to 55%", () => {
  expect(KEYCAP_BRACKET_OPACITY).toBe(0.55);
  const opaque = { toInts: (): [number, number, number, number] => [255, 255, 255, 255] };
  expect(keycapBracketColor(opaque)).toBe("#ffffff8c");
  const color = { toInts: (): [number, number, number, number] => [100, 150, 200, 255] };
  const bracket = keycapBracketColor(color);
  expect(bracket).toBe("#6496c88c");
  const [r, g, b, a] = [1, 3, 5, 7].map((start) =>
    Number.parseInt(bracket.slice(start, start + 2), 16),
  );
  expect([r, g, b]).toEqual([100, 150, 200]);
  expect(a).toBe(Math.round(255 * 0.55));
});
