import type { HintSegment } from "./keycap.ts";

import { keycapSegments } from "./keycap.ts";

export type DetailFooterState = {
  scrolls: boolean;
  edit: boolean;
  board: boolean;
};

/** The task detail modal's footer hints: scroll, edit, move and archive, then close. */
export function detailFooterSegments(state: DetailFooterState): ReadonlyArray<HintSegment> {
  const segments: Array<HintSegment> = [];
  const pushKey = (key: string) => {
    segments.push(...keycapSegments(key));
  };
  const pushText = (text: string) => {
    segments.push({ text, bracket: false });
  };
  if (state.scrolls) {
    pushKey("↑↓");
    pushText(" scroll  ");
  }
  if (state.edit) {
    pushKey("e");
    pushText(" edit  ");
  }
  if (state.board) {
    pushKey("m");
    pushText(" move · ");
    pushKey("a");
    pushText(" archive  ");
  }
  pushKey("esc");
  pushText(" to close");
  return segments;
}
