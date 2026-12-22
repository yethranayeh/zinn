// The terminal Kbd brackets sit at 55% of the surrounding text colour.
export const KEYCAP_BRACKET_OPACITY = 0.55;

export type DescriptionChords = {
  newline: string;
  save: ReadonlyArray<string>;
  cancel: string;
};

export type HintSegment = {
  text: string;
  /** True for the dimmed `[` and `]` around a keycap. */
  bracket: boolean;
};

type ColorInts = {
  toInts(): [number, number, number, number];
};

// Terminal-delivered chords reach the TUI on every platform; macOS terminals keep Cmd for themselves.
const SAVE_CHORDS_BY_PLATFORM: Partial<Record<NodeJS.Platform, ReadonlyArray<string>>> = {
  darwin: ["Ctrl+Enter", "Ctrl+S"],
};
const DEFAULT_SAVE_CHORDS: ReadonlyArray<string> = ["Ctrl+Enter", "Ctrl+S"];

export function descriptionChords(platform: NodeJS.Platform = process.platform): DescriptionChords {
  const save = SAVE_CHORDS_BY_PLATFORM[platform] ?? DEFAULT_SAVE_CHORDS;
  return { newline: "Enter", save, cancel: "Esc" };
}

export function keycapSegments(key: string): ReadonlyArray<HintSegment> {
  return [
    { text: "[", bracket: true },
    { text: key, bracket: false },
    { text: "]", bracket: true },
  ];
}

export function descriptionHintSegments(
  platform: NodeJS.Platform = process.platform,
): ReadonlyArray<HintSegment> {
  const chords = descriptionChords(platform);
  const segments: Array<HintSegment> = [];
  const pushText = (text: string) => {
    segments.push({ text, bracket: false });
  };
  const pushKey = (key: string) => {
    segments.push(...keycapSegments(key));
  };
  pushKey(chords.newline);
  pushText(" adds a line. ");
  pushKey(chords.save[0]!);
  pushText(" or ");
  pushKey(chords.save[1]!);
  pushText(" saves. ");
  pushKey(chords.cancel);
  pushText(" cancels.");
  return segments;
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
