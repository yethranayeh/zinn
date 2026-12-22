import { expect, test } from "bun:test";

import { KEYCAP_BRACKET_OPACITY, keycapBracketColor, keycapSegments } from "./keycap.ts";

test("a keycap wraps the key with dimmed brackets", () => {
  expect(keycapSegments("Enter")).toEqual([
    { text: "[", bracket: true },
    { text: "Enter", bracket: false },
    { text: "]", bracket: true },
  ]);
  expect(keycapSegments("Ctrl+S")[1]).toEqual({ text: "Ctrl+S", bracket: false });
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
