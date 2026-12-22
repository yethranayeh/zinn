// The terminal Kbd brackets sit at 55% of the surrounding text colour.
export const KEYCAP_BRACKET_OPACITY = 0.55;

export type HintSegment = {
  text: string;
  /** True for the dimmed `[` and `]` around a keycap. */
  bracket: boolean;
};

type ColorInts = {
  toInts(): [number, number, number, number];
};

export function keycapSegments(key: string): ReadonlyArray<HintSegment> {
  return [
    { text: "[", bracket: true },
    { text: key, bracket: false },
    { text: "]", bracket: true },
  ];
}

function hexByte(value: number): string {
  return value.toString(16).padStart(2, "0");
}

/** The keycap bracket colour: 55% of the hint colour's alpha. */
export function keycapBracketColor(color: ColorInts): string {
  const [r, g, b, a] = color.toInts();
  const alpha = Math.round(a * KEYCAP_BRACKET_OPACITY);
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}${hexByte(alpha)}`;
}
