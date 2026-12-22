import type { HintSegment } from "./keycap.ts";

import { keycapSegments } from "./keycap.ts";

export type DescriptionChords = {
  newline: string;
  save: ReadonlyArray<string>;
  cancel: string;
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
