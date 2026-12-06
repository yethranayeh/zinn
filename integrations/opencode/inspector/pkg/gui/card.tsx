/** @jsxImportSource solid-js */
import type { Accessor } from "solid-js";
import type { SessionKey, TaskEntry } from "../rpc.ts";

import { Show } from "solid-js";

import { ageOf, SOURCE_WORD } from "./keys.ts";

/** One mono stack for the strip and the card, so the two cannot drift. */
export const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

/**
 * The card grammar: a ruled 30px top row of one cell per fact, then labelled
 * rows. The gap cell paints its own hatch, so the card does not depend on the
 * strip's hatch rule when it is rendered outside the strip.
 */
export const CARD_CSS = `
[data-zinn-card] {
  --zinn-card-rule: color-mix(in srgb, currentColor 17%, transparent);
  --zinn-card-line: color-mix(in srgb, currentColor 9%, transparent);
  position: fixed;
  z-index: 2147483647;
  pointer-events: none;
  border: 1px solid var(--zinn-card-rule);
  color: inherit;
  text-align: left;
}
[data-zinn-card-top] {
  display: grid;
  align-items: stretch;
  height: 30px;
  border-bottom: 1px solid var(--zinn-card-rule);
}
[data-zinn-card-top] > * {
  display: flex;
  align-items: center;
  padding: 0 10px;
  border-right: 1px solid var(--zinn-card-rule);
  white-space: nowrap;
  min-width: 0;
}
[data-zinn-card-top] > *:last-child { border-right: 0; }
[data-zinn-card-key] { font-family: ${MONO}; font-size: 12px; }
[data-zinn-card-prio] { font-size: 9px; letter-spacing: .12em; text-transform: uppercase; opacity: .9; }
[data-zinn-card-col] { font-size: 9.5px; letter-spacing: .12em; text-transform: uppercase; opacity: .6; }
[data-zinn-card-top] > [data-zinn-card-gap] { padding: 0; }
[data-zinn-card-gap] {
  background-image: repeating-linear-gradient(
    315deg,
    color-mix(in srgb, currentColor 10%, transparent) 0 1px,
    transparent 1px 8px
  );
}
[data-zinn-card-age] { font-family: ${MONO}; font-size: 10px; opacity: .6; font-variant-numeric: tabular-nums; }
[data-zinn-card-rows] { display: flex; flex-direction: column; }
[data-zinn-card-row] {
  display: grid;
  grid-template-columns: 62px minmax(0, 1fr);
  gap: 10px;
  align-items: baseline;
  padding: 7px 11px;
  border-bottom: 1px solid var(--zinn-card-line);
}
[data-zinn-card-row]:last-child { border-bottom: 0; }
[data-zinn-card-lbl] { font-size: 9px; letter-spacing: .12em; text-transform: uppercase; opacity: .55; }
[data-zinn-card-val] { font-size: 11.5px; line-height: 1.4; min-width: 0; }
[data-zinn-card-row]:first-child [data-zinn-card-val] {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
[data-zinn-card-list] { display: flex; flex-direction: column; }
[data-zinn-card-line] {
  display: flex;
  align-items: center;
  height: 30px;
  box-sizing: border-box;
  gap: 10px;
  padding: 0 10px;
  white-space: nowrap;
  border-bottom: 1px solid var(--zinn-card-line);
}
[data-zinn-card-line]:last-child { border-bottom: 0; }
[data-zinn-card-line] > [data-zinn-card-key] { min-width: 64px; }
[data-zinn-card-title] {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 11.5px;
}
[data-zinn-card-line] > [data-zinn-card-col] { min-width: 80px; text-align: right; }
[data-zinn-card-line] > [data-zinn-card-age] { min-width: 54px; text-align: right; }
[data-zinn-card-more] { font-size: 10px; opacity: .6; }
`;

export type CardBodyProps = {
  cardKey: string;
  task: TaskEntry | undefined;
  entry: SessionKey | undefined;
  source: string;
  /** The optional LAST row, rendered only when an activity join supplies its text. */
  last?: string;
  /** Optional fallback for the WHY row when `source` is empty. */
  emptySource?: string;
};

export function CardBody(props: CardBodyProps) {
  // One track per cell actually rendered, so a missing priority or column
  // shifts the later cells left instead of collapsing the hatch.
  const topColumns = () =>
    [
      "max-content",
      ...(props.task?.priority ? ["max-content"] : []),
      ...(props.task?.column ? ["max-content"] : []),
      "minmax(16px, 1fr)",
      ...(props.entry?.at ? ["max-content"] : []),
    ].join(" ");

  return (
    <>
      <div data-zinn-card-top="" style={{ "grid-template-columns": topColumns() }}>
        <span data-zinn-card-key="">{props.cardKey}</span>
        <Show when={props.task?.priority}>
          {(priority: Accessor<string>) => <span data-zinn-card-prio="">{priority()}</span>}
        </Show>
        <Show when={props.task?.column}>
          {(column: Accessor<string>) => <span data-zinn-card-col="">{column()}</span>}
        </Show>
        <span data-zinn-card-gap="" aria-hidden="true"></span>
        <Show when={props.entry?.at}>
          {(at: Accessor<string>) => <span data-zinn-card-age="">{ageOf(at())}</span>}
        </Show>
      </div>
      <div data-zinn-card-rows="">
        <div data-zinn-card-row="">
          <span data-zinn-card-lbl="">Task</span>
          <span data-zinn-card-val="">{props.task?.title ?? "not on the board"}</span>
        </div>
        <Show when={props.last}>
          {(last: Accessor<string>) => (
            <div data-zinn-card-row="">
              <span data-zinn-card-lbl="">Last</span>
              <span data-zinn-card-val="">{last()}</span>
            </div>
          )}
        </Show>
        <div data-zinn-card-row="">
          <span data-zinn-card-lbl="">Why</span>
          <span data-zinn-card-val="">
            {props.source ? (SOURCE_WORD[props.source] ?? props.source) : (props.emptySource ?? "")}
          </span>
        </div>
      </div>
    </>
  );
}
