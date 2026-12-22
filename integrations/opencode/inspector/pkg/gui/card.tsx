/** @jsxImportSource solid-js */

import type { SessionKey, TaskEntry } from "../rpc.ts";
import type { Accessor } from "solid-js";

import { For, Show } from "solid-js";

import { cardRowKey, cardRows } from "./card-rows.ts";
import { columnInk } from "./column-ink.ts";
import { ageOf, SOURCE_WORD } from "./keys.ts";

/** One mono stack for the strip, the header and the card, so they cannot drift. */
export const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

export const CARD_WIDTH_MAX = 352;
export const CARD_MARGIN = 8;
export const CARD_GAP = 8;
export const CARD_OPEN_DELAY_MS = 120;
export const CARD_CLOSE_DELAY_MS = 200;
/** One list row, including its rule. */
export const LIST_ROW_HEIGHT = 30;

const CARD_DARK_SHADOW =
  "0 1px 0 rgba(255,255,255,.04) inset, 0 18px 44px rgba(0,0,0,.5), 0 2px 8px rgba(0,0,0,.3)";
const CARD_LIGHT_SHADOW = "0 10px 24px rgba(0,0,0,.1), 0 1px 3px rgba(0,0,0,.06)";

const isDarkSurface = (surface: string): boolean => {
  const match = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(surface);
  if (match === null) {
    return false;
  }
  const red = Number(match[1]);
  const green = Number(match[2]);
  const blue = Number(match[3]);
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255 < 0.5;
};

/** The shadow that suits a card's surface, dark or light. */
export const cardShadow = (surface: string): string =>
  isDarkSurface(surface) ? CARD_DARK_SHADOW : CARD_LIGHT_SHADOW;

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
  pointer-events: auto;
  border: 1px solid var(--zinn-card-rule);
  color: inherit;
  text-align: left;
}
[data-zinn-card-action] { cursor: pointer; }
[data-zinn-card-action]:hover { background: color-mix(in srgb, currentColor 7%, transparent); }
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
  /** Opens the task's detail when the row is actionable. */
  onOpenTask?: () => void;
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
          {(column: Accessor<string>) => (
            <span data-zinn-card-col="" style={columnInk(props.task?.columnCategory ?? null)}>
              {column()}
            </span>
          )}
        </Show>
        <span data-zinn-card-gap="" aria-hidden="true"></span>
        <Show when={props.entry?.at}>
          {(at: Accessor<string>) => <span data-zinn-card-age="">{ageOf(at())}</span>}
        </Show>
      </div>
      <div data-zinn-card-rows="">
        <div
          data-zinn-card-row=""
          data-zinn-card-action={props.onOpenTask === undefined ? undefined : ""}
          onClick={props.onOpenTask}
        >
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

export type CardListProps = {
  /** The rows actually shown, newest first. */
  entries: ReadonlyArray<SessionKey>;
  /** Older keys collapsed into a final "+N more" row. */
  hidden: number;
  task: (key: string) => TaskEntry | undefined;
  /** Opens a task's detail from a key row. */
  onOpenTask: (key: string) => void;
};

/** The list card the strip and the header share, so their rows cannot drift. */
export function CardList(props: CardListProps) {
  return (
    <div data-zinn-card-list="">
      <For each={cardRows(props.entries, props.hidden)}>
        {(row) => {
          if (row.kind === "more") {
            return (
              <div data-zinn-card-line="">
                <span data-zinn-card-more="">+{row.hidden} more</span>
              </div>
            );
          }

          const entry = row.entry;
          const task = () => props.task(entry.key);

          return (
            <div
              data-zinn-card-line=""
              data-zinn-card-action=""
              onClick={() => {
                const key = cardRowKey(row);
                if (key !== undefined) {
                  props.onOpenTask(key);
                }
              }}
            >
              <span data-zinn-card-key="">{entry.key}</span>
              <span data-zinn-card-title="">{task()?.title ?? "not on the board"}</span>
              <Show when={task()?.column}>
                {(column: Accessor<string>) => (
                  <span data-zinn-card-col="" style={columnInk(task()?.columnCategory ?? null)}>
                    {column()}
                  </span>
                )}
              </Show>
              <span data-zinn-card-age="">{ageOf(entry.at)}</span>
            </div>
          );
        }}
      </For>
    </div>
  );
}
