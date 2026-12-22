/** @jsxImportSource @opentui/solid */

import type { HintSegment } from "./keycap.ts";
import type { RGBA } from "@opentui/core";
import type { JSX } from "@opentui/solid";

import { For } from "solid-js";

import { keycapBracketColor } from "./keycap.ts";

/** Renders hint segments inline inside a `<text>` line, dimming only the keycap brackets. */
export function KeycapSpans(props: {
  segments: ReadonlyArray<HintSegment>;
  color: RGBA;
}): JSX.Element {
  const bracketColor = () => keycapBracketColor(props.color);
  return (
    <For each={props.segments}>
      {(segment) =>
        segment.bracket ? (
          <span style={{ fg: bracketColor() }}>{segment.text}</span>
        ) : (
          <span>{segment.text}</span>
        )
      }
    </For>
  );
}

/** A `<text>` hint line whose keycap brackets sit at 55% of its colour. */
export function KeycapLine(props: {
  segments: ReadonlyArray<HintSegment>;
  color: RGBA;
}): JSX.Element {
  return (
    <text fg={props.color}>
      <KeycapSpans segments={props.segments} color={props.color} />
    </text>
  );
}
