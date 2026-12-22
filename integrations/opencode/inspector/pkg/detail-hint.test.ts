import { expect, test } from "bun:test";

import { detailFooterSegments } from "./detail-hint.ts";
import { keycapBracketColor, keycapSegments, KEYCAP_BRACKET_OPACITY } from "./keycap.ts";

const footerText = (state: { scrolls: boolean; edit: boolean; board: boolean }) =>
  detailFooterSegments(state)
    .map((segment) => segment.text)
    .join("");

test.each([
  {
    name: "active task with scrolling",
    state: { scrolls: true, edit: true, board: true },
    text: "[↑↓] scroll  [e] edit  [m] move · [a] archive  [esc] to close",
  },
  {
    name: "active task without scrolling",
    state: { scrolls: false, edit: true, board: true },
    text: "[e] edit  [m] move · [a] archive  [esc] to close",
  },
  {
    name: "archived task edits only and shows no board hints",
    state: { scrolls: false, edit: true, board: false },
    text: "[e] edit  [esc] to close",
  },
  {
    name: "archived task with scrolling",
    state: { scrolls: true, edit: true, board: false },
    text: "[↑↓] scroll  [e] edit  [esc] to close",
  },
  {
    name: "scrollable task without actions",
    state: { scrolls: true, edit: false, board: false },
    text: "[↑↓] scroll  [esc] to close",
  },
  {
    name: "task with no actions or scrolling",
    state: { scrolls: false, edit: false, board: false },
    text: "[esc] to close",
  },
])("$name renders $text", ({ state, text }) => {
  expect(footerText(state)).toBe(text);
});

test("footer brackets are flagged and keys and prose stay plain", () => {
  const segments = detailFooterSegments({ scrolls: true, edit: true, board: true });
  expect(segments.filter((segment) => segment.bracket).map((segment) => segment.text)).toEqual([
    "[",
    "]",
    "[",
    "]",
    "[",
    "]",
    "[",
    "]",
    "[",
    "]",
  ]);
  expect(segments.filter((segment) => !segment.bracket).map((segment) => segment.text)).toEqual([
    "↑↓",
    " scroll  ",
    "e",
    " edit  ",
    "m",
    " move · ",
    "a",
    " archive  ",
    "esc",
    " to close",
  ]);
});

test("archived footer keeps only the edit and close keycaps", () => {
  const segments = detailFooterSegments({ scrolls: false, edit: true, board: false });
  expect(segments).toEqual([
    ...keycapSegments("e"),
    { text: " edit  ", bracket: false },
    ...keycapSegments("esc"),
    { text: " to close", bracket: false },
  ]);
});

test("footer keycap brackets use the shared 55% colour", () => {
  const muted = { toInts: (): [number, number, number, number] => [120, 130, 140, 255] };
  expect(KEYCAP_BRACKET_OPACITY).toBe(0.55);
  expect(keycapBracketColor(muted)).toBe("#78828c8c");
});
