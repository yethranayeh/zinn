/** @jsxImportSource solid-js */

import type { BoardSummary, SessionKey, TaskEntry } from "../rpc.ts";
import type { KeyNode, StripNode } from "./dom.ts";
import type { KeysCell } from "./keys.ts";
import type { Accessor, JSX } from "solid-js";

import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";

import {
  CARD_CSS,
  CARD_CLOSE_DELAY_MS,
  CARD_GAP,
  CARD_MARGIN,
  CARD_OPEN_DELAY_MS,
  CARD_WIDTH_MAX,
  CardBody,
  CardList,
  LIST_ROW_HEIGHT,
  MONO,
  cardShadow,
} from "./card.tsx";
import {
  closeOnViewportChange,
  isTransparent,
  surfaceColor,
  viewportHeight,
  viewportWidth,
} from "./dom.ts";
import { handledKeys, keysCell } from "./keys.ts";
import { ZINN_WORDMARK } from "./wordmark.ts";

/**
 * Local wall-clock time
 * `toISOString` prints UTC, which reads as a wrong time
 */
const clock = (at: number) => {
  const date = new Date(at);
  return [date.getHours(), date.getMinutes()]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
};

const STRIP_MARK = 64;
const STRIP_TOTAL = 96;
const STRIP_FRESH = 104;
const STRIP_SPACER = 16;
const STRIP_HATCH_INK = "10%";
const STRIP_RULE = "color-mix(in srgb, currentColor 17%, transparent)";

/** Fixed widths keyed by the column name. Column order comes from the read. */
const STRIP_COLUMN: Record<string, number> = {
  TODO: 74,
  "In Progress": 114,
  Review: 86,
  Backlog: 104,
  Done: 78,
};
const stripColumnWidth = (column: string) =>
  STRIP_COLUMN[column] ?? Math.max(86, 40 + column.length * 8);

const STRIP_LABEL: JSX.CSSProperties = {
  "font-size": "9.5px",
  "letter-spacing": "0.085em",
  "text-transform": "uppercase",
  opacity: 0.6,
  "white-space": "nowrap",
};
const STRIP_CELL: JSX.CSSProperties = {
  display: "flex",
  "align-items": "center",
  gap: "10px",
  padding: "0 9px",
  "border-right": `1px solid ${STRIP_RULE}`,
  "white-space": "nowrap",
  "min-width": "0",
};

const KEY_CELL: JSX.CSSProperties = {
  display: "flex",
  "align-items": "center",
  height: "100%",
  padding: "0 9px",
  "font-family": MONO,
  "font-size": "12px",
  "font-variant-numeric": "tabular-nums",
  "white-space": "nowrap",
};

/**
 * The elastic cell between the counts and the stamp. It is hatched rather than
 * blank so a missing render and an intentional seam do not look the same.
 */
const HATCH_CSS = `
[data-zinn-hatch] {
  background-image: repeating-linear-gradient(
    var(--zinn-hatch-angle, 315deg),
    color-mix(in srgb, currentColor var(--zinn-hatch-ink, 10%), transparent) 0 var(--zinn-hatch-line, 1px),
    transparent var(--zinn-hatch-line, 1px) var(--zinn-hatch-pitch, 8px)
  );
}
`;

const STRIP_CSS = `
[data-zinn-word] { transition: none; }
[data-zinn-word]:hover { opacity: 0.7; }
[data-zinn-word]:active { opacity: 1; }
[data-zinn-word]:focus-visible { outline: 1px solid currentColor; outline-offset: 2px; }
[data-zinn-stamp] { transition: none; opacity: 0.5; }
[data-zinn-stamp]:hover { opacity: 0.7; }
[data-zinn-stamp]:active { opacity: 1; }
[data-zinn-stamp]:focus-visible { outline: 1px solid currentColor; outline-offset: 2px; }
[data-zinn-key] { opacity: 0.72; transition: none; }
[data-zinn-key]:hover { opacity: 1; }
[data-zinn-key]:focus-visible { outline: 1px solid currentColor; outline-offset: -2px; }
[data-zinn-key-more] { margin-left: 5px; opacity: 0.75; }
`;

/**
 * One string, one expression: a dynamic value beside inlined text inside
 * `<style>` compiles to a `<!>` marker in raw CSS text, which throws on mount.
 */
const STYLES = `${HATCH_CSS}${CARD_CSS}${STRIP_CSS}`;

const countInk = (category: string) => {
  if (category === "done") {
    return { color: "#22c55e", opacity: 1 };
  }
  if (category === "backlog" || category === "cancelled") {
    return { opacity: 0.55 };
  }
  return { opacity: 1 };
};

type OpenCard = {
  /** The rows actually shown, pins first then newest claims. */
  entries: Array<SessionKey>;
  /** Older keys collapsed into a final "+N more" row. */
  hidden: number;
  /** True when more than one key is shown. */
  list: boolean;
  left: number;
  width: number;
  bottom: number;
  surface: string;
};

export function BoardStrip(props: {
  summary: () => BoardSummary | undefined;
  error: () => string;
  ready: () => boolean;
  onOpenDocs: () => void;
  onRefresh: () => void;
  keys: () => ReadonlyArray<SessionKey>;
  tasks: () => ReadonlyMap<string, TaskEntry>;
  onOpenTask: (key: string) => void;
}) {
  const columns = () => props.summary()?.columns ?? [];
  const taskOf = (key: string) => props.tasks().get(key);

  const [card, setCard] = createSignal<OpenCard | undefined>();

  let stripEl: StripNode | undefined;
  let cellEl: KeyNode | undefined;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let hovered: KeyNode | undefined;
  let lastSignature = "";

  const closeCard = () => {
    if (openTimer !== undefined) {
      clearTimeout(openTimer);
      openTimer = undefined;
    }
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
    hovered = undefined;
    setCard(undefined);
  };

  const scheduleClose = () => {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
    }

    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      closeCard();
    }, CARD_CLOSE_DELAY_MS);
  };

  const cancelClose = () => {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  };

  const scheduleCard = (node: KeyNode) => {
    if (openTimer !== undefined) {
      clearTimeout(openTimer);
    }

    hovered = node;
    openTimer = setTimeout(() => {
      openTimer = undefined;
      const current = hovered;
      if (current === undefined) {
        return;
      }

      const entries = handledKeys(props.keys());
      if (entries.length === 0) {
        return;
      }

      const rect = current.getBoundingClientRect();
      const cardWidth = Math.min(CARD_WIDTH_MAX, viewportWidth() - 2 * CARD_MARGIN);
      const maxLeft = viewportWidth() - cardWidth - CARD_MARGIN;
      const left = Math.max(CARD_MARGIN, Math.min(rect.left, maxLeft));
      const bottom = viewportHeight() - rect.top + CARD_GAP;
      const color = stripEl === undefined ? "" : surfaceColor(stripEl);
      const surface = isTransparent(color) ? "Canvas" : color;
      const room = rect.top - CARD_GAP - CARD_MARGIN;
      const capacity = Math.max(2, Math.floor(room / LIST_ROW_HEIGHT));
      const list = entries.length > 1;
      const shownCount = entries.length > capacity ? capacity - 1 : entries.length;
      const hidden = entries.length - shownCount;

      setCard({
        entries: entries.slice(0, shownCount),
        hidden,
        list,
        left,
        width: cardWidth,
        bottom,
        surface,
      });
    }, CARD_OPEN_DELAY_MS);
  };

  createEffect(() => {
    const signature = handledKeys(props.keys())
      .map((entry) => entry.key)
      .join("\n");
    if (signature !== lastSignature) {
      lastSignature = signature;
      closeCard();
    }
  });

  onMount(() => {
    const stopClosing = closeOnViewportChange(closeCard);
    onCleanup(() => {
      stopClosing();
    });
  });

  onCleanup(() => {
    if (openTimer !== undefined) {
      clearTimeout(openTimer);
    }
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
    }
  });

  const stampTitle = () => {
    if (props.error()) {
      return props.error();
    }
    if (props.summary()) {
      return `Read at ${clock(props.summary()!.readAt)}, click to refresh`;
    }
    return "Click to refresh";
  };

  const gridTemplate = () =>
    [
      `${STRIP_MARK}px`,
      `${STRIP_TOTAL}px`,
      ...columns().map(({ name }) => `${stripColumnWidth(name)}px`),
      `minmax(${STRIP_SPACER}px, 1fr)`,
      `minmax(0, max-content)`,
      `${STRIP_FRESH}px`,
    ].join(" ");

  const state = () => {
    if (props.error()) {
      return "no read";
    }
    if (!props.ready()) {
      return "no session";
    }
    return "reading…";
  };

  const keyLabel = (key: string) => {
    const task = taskOf(key);
    if (task === undefined) {
      return `${key} · not on the board`;
    }
    return [key, task.column, task.title].filter((part) => part !== "").join(" · ");
  };

  const cellLabel = (cell: KeysCell) => {
    if (cell.extra > 0) {
      return `${keyLabel(cell.key)}, and ${cell.extra} more`;
    }
    return keyLabel(cell.key);
  };

  const cardStyle = (open: OpenCard): JSX.CSSProperties => ({
    left: `${open.left}px`,
    bottom: `${open.bottom}px`,
    width: `${open.width}px`,
    background: `color-mix(in srgb, ${open.surface} 96%, currentColor)`,
    "box-shadow": cardShadow(open.surface),
  });

  return (
    <div
      ref={(element: unknown) => {
        stripEl = element as unknown as StripNode;
      }}
      style={{
        display: "grid",
        "align-items": "stretch",
        height: "30px",
        "grid-template-columns": gridTemplate(),
        "border-top": `1px solid ${STRIP_RULE}`,
        "font-size": "12px",
      }}
    >
      <style>{STYLES}</style>

      <div style={{ ...STRIP_CELL, padding: "0 0 0 12px" }}>
        <button
          type="button"
          data-zinn-word=""
          title="Zinn documentation: zinn.sh/docs"
          aria-label="Open the Zinn documentation"
          onClick={props.onOpenDocs}
          style={{
            display: "flex",
            "align-items": "center",
            height: "100%",
            padding: 0,
            margin: 0,
            border: 0,
            background: "transparent",
            color: "inherit",
            cursor: "pointer",
          }}
        >
          <span aria-hidden="true" innerHTML={ZINN_WORDMARK} />
        </button>
      </div>

      <div style={{ ...STRIP_CELL, gap: "7px" }}>
        <Show
          when={props.summary()}
          fallback={
            <i
              style={{ ...STRIP_LABEL, "font-style": "normal", opacity: 0.62 }}
              title={props.error()}
            >
              {state()}
            </i>
          }
        >
          {(summary: Accessor<BoardSummary>) => (
            <>
              <b style={{ "font-size": "12px", "font-weight": 500 }}>{summary().total}</b>
              <i style={{ ...STRIP_LABEL, "font-style": "normal" }}>tasks</i>
            </>
          )}
        </Show>
      </div>

      <For each={columns()}>
        {(column) => (
          <div style={STRIP_CELL}>
            <i style={{ ...STRIP_LABEL, "font-style": "normal" }}>{column.name}</i>
            <b
              style={{
                "font-family": MONO,
                "font-size": "12px",
                "font-weight": 500,
                "font-variant-numeric": "tabular-nums",
                ...countInk(column.category),
              }}
            >
              {column.count}
            </b>
          </div>
        )}
      </For>

      <div
        data-zinn-hatch=""
        style={
          {
            "border-right": `1px solid ${STRIP_RULE}`,
            "--zinn-hatch-ink": STRIP_HATCH_INK,
            display: "flex",
            "align-items": "center",
            "justify-content": "flex-end",
            "padding-right": "8px",
            overflow: "hidden",
          } as JSX.CSSProperties
        }
      />

      <div
        data-zinn-keys=""
        style={{
          display: "flex",
          "align-items": "stretch",
          "justify-content": "flex-end",
          "min-width": "0",
          overflow: "hidden",
        }}
      >
        <Show when={keysCell(props.keys())}>
          {(cell: Accessor<KeysCell>) => (
            <span
              data-zinn-key=""
              tabIndex="0"
              ref={(element: unknown) => {
                cellEl = element as unknown as KeyNode;
              }}
              aria-label={cellLabel(cell())}
              aria-describedby={card() === undefined ? undefined : "zinn-hover-card"}
              onMouseEnter={() => {
                cancelClose();
                if (cellEl !== undefined) {
                  scheduleCard(cellEl);
                }
              }}
              onMouseLeave={scheduleClose}
              onFocus={() => {
                cancelClose();
                if (cellEl !== undefined) {
                  scheduleCard(cellEl);
                }
              }}
              onBlur={scheduleClose}
              style={{ ...KEY_CELL, "border-left": `1px solid ${STRIP_RULE}` }}
            >
              {cell().key}
              <Show when={cell().extra > 0}>
                <span data-zinn-key-more="">+{cell().extra}</span>
              </Show>
            </span>
          )}
        </Show>
      </div>

      <div
        style={{
          display: "flex",
          "align-items": "center",
          "justify-content": "flex-end",
          padding: "0 9px",
          "white-space": "nowrap",
          overflow: "hidden",
        }}
      >
        <button
          type="button"
          data-zinn-stamp=""
          title={stampTitle()}
          aria-label="Refresh the board summary"
          onClick={props.onRefresh}
          style={{
            display: "block",
            overflow: "hidden",
            "text-overflow": "ellipsis",
            "white-space": "nowrap",
            "max-width": "100%",
            border: 0,
            margin: 0,
            padding: 0,
            background: "transparent",
            color: "inherit",
            cursor: "pointer",
            "font-family": MONO,
            "font-size": "10px",
            "font-variant-numeric": "tabular-nums",
          }}
        >
          {props.summary() ? `synced ${clock(props.summary()!.readAt)}` : "no read"}
        </button>
      </div>

      <Show when={card()}>
        {(open: Accessor<OpenCard>) => {
          const latest = () => open().entries[0]!;

          return (
            <div
              id="zinn-hover-card"
              data-zinn-card=""
              role="tooltip"
              style={cardStyle(open())}
              onMouseEnter={cancelClose}
              onMouseLeave={scheduleClose}
              onMouseDown={(event) => event.preventDefault()}
            >
              <Show
                when={open().list}
                fallback={
                  <CardBody
                    cardKey={latest().key}
                    task={taskOf(latest().key)}
                    entry={latest()}
                    source={latest().source}
                    onOpenTask={() => {
                      closeCard();
                      props.onOpenTask(latest().key);
                    }}
                  />
                }
              >
                <CardList
                  entries={open().entries}
                  hidden={open().hidden}
                  task={taskOf}
                  onOpenTask={(key) => {
                    closeCard();
                    props.onOpenTask(key);
                  }}
                />
              </Show>
            </div>
          );
        }}
      </Show>
    </div>
  );
}
