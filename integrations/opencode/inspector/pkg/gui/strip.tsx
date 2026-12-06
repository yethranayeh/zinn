/** @jsxImportSource solid-js */
import type { Accessor, JSX } from "solid-js";
import type { BoardSummary, SessionKey, TaskEntry } from "../rpc.ts";
import type { KeyNode, StripNode } from "./dom.ts";

import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";

import {
  closeOnViewportChange,
  isTransparent,
  observeWidth,
  surfaceColor,
  viewportHeight,
  viewportWidth,
} from "./dom.ts";
import { ageOf, oldestFirst, SOURCE_WORD } from "./keys.ts";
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
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

const CARD_WIDTH_MAX = 352;
const CARD_MARGIN = 8;
const CARD_GAP = 8;
const CARD_OPEN_DELAY_MS = 120;
const CARD_DARK_SHADOW =
  "0 1px 0 rgba(255,255,255,.04) inset, 0 18px 44px rgba(0,0,0,.5), 0 2px 8px rgba(0,0,0,.3)";
const CARD_LIGHT_SHADOW = "0 10px 24px rgba(0,0,0,.1), 0 1px 3px rgba(0,0,0,.06)";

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

const CARD_HEAD: JSX.CSSProperties = {
  display: "flex",
  "align-items": "baseline",
  gap: "8px",
  "margin-bottom": "6px",
};
const CARD_KEY: JSX.CSSProperties = {
  "font-family": MONO,
  "font-size": "12px",
  "font-weight": 600,
  "font-variant-numeric": "tabular-nums",
};
const CARD_META: JSX.CSSProperties = {
  "font-style": "normal",
  opacity: 0.65,
  "white-space": "nowrap",
};
const CARD_ROWS: JSX.CSSProperties = {
  display: "grid",
  "grid-template-columns": "max-content minmax(0, 1fr)",
  "column-gap": "10px",
  "row-gap": "2px",
  "align-items": "start",
};
const CARD_LABEL: JSX.CSSProperties = {
  ...STRIP_LABEL,
  "font-size": "9px",
  "font-style": "normal",
};
const CARD_VALUE: JSX.CSSProperties = {
  "min-width": "0",
  overflow: "hidden",
  "text-overflow": "ellipsis",
};
const CARD_TITLE: JSX.CSSProperties = {
  ...CARD_VALUE,
  display: "-webkit-box",
  "-webkit-line-clamp": "2",
  "-webkit-box-orient": "vertical",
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
[data-zinn-card] {
  position: fixed;
  pointer-events: none;
  z-index: 2147483647;
  border: 1px solid ${STRIP_RULE};
  border-radius: 8px;
  padding: 10px 12px;
  font-size: 11px;
  line-height: 1.45;
  color: inherit;
  text-align: left;
}
`;

const countInk = (category: string) => {
  if (category === "done") {
    return { color: "#22c55e", opacity: 1 };
  }
  if (category === "backlog" || category === "cancelled") {
    return { opacity: 0.55 };
  }
  return { opacity: 1 };
};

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

type OpenCard = {
  key: string;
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
  keys: () => readonly SessionKey[];
  tasks: () => ReadonlyMap<string, TaskEntry>;
}) {
  const columns = () => props.summary()?.columns ?? [];
  const ordered = () => oldestFirst(props.keys());
  const orderedKeys = () => ordered().map((entry) => entry.key);
  const entryOf = (key: string) => ordered().find((entry) => entry.key === key);
  const taskOf = (key: string) => props.tasks().get(key);

  const [width, setWidth] = createSignal(0);
  const [card, setCard] = createSignal<OpenCard | undefined>();

  let stripEl: StripNode | undefined;
  let keysEl: StripNode | undefined;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let hovered: { key: string; node: KeyNode } | undefined;
  let lastSignature = "";

  const closeCard = () => {
    if (openTimer !== undefined) {
      clearTimeout(openTimer);
      openTimer = undefined;
    }
    hovered = undefined;
    setCard(undefined);
  };

  const scheduleCard = (entry: SessionKey, node: KeyNode) => {
    if (openTimer !== undefined) {
      clearTimeout(openTimer);
    }

    hovered = { key: entry.key, node };
    openTimer = setTimeout(() => {
      openTimer = undefined;
      const current = hovered;
      if (current === undefined) {
        return;
      }

      const rect = current.node.getBoundingClientRect();
      const cardWidth = Math.min(CARD_WIDTH_MAX, viewportWidth() - 2 * CARD_MARGIN);
      const maxLeft = viewportWidth() - cardWidth - CARD_MARGIN;
      const left = Math.max(CARD_MARGIN, Math.min(rect.left, maxLeft));
      const bottom = viewportHeight() - rect.top + CARD_GAP;
      const color = stripEl === undefined ? "" : surfaceColor(stripEl);
      const surface = isTransparent(color) ? "Canvas" : color;

      setCard({ key: current.key, left, width: cardWidth, bottom, surface });
    }, CARD_OPEN_DELAY_MS);
  };

  /** Key widths fill the space left after every other fixed cell and the spacer's minimum. */
  const fitKeys = () => {
    const strip = stripEl;
    const container = keysEl;
    if (strip === undefined || container === undefined) {
      return;
    }

    const keyNodes = Array.from(container.children);
    for (const node of keyNodes) {
      node.style.display = "flex";
    }

    let used = 0;
    for (const child of Array.from(strip.children)) {
      if (
        child.hasAttribute("data-zinn-keys") ||
        child.hasAttribute("data-zinn-hatch") ||
        child.hasAttribute("data-zinn-card")
      ) {
        continue;
      }
      used += child.getBoundingClientRect().width;
    }

    const available = strip.clientWidth - used - STRIP_SPACER;
    let visibleFrom = keyNodes.length;
    let kept = 0;
    for (let index = keyNodes.length - 1; index >= 0; index -= 1) {
      const keyWidth = keyNodes[index]!.getBoundingClientRect().width;
      if (kept + keyWidth > available) {
        break;
      }
      kept += keyWidth;
      visibleFrom = index;
    }

    for (let index = 0; index < keyNodes.length; index += 1) {
      const node = keyNodes[index]!;
      if (index < visibleFrom) {
        node.style.display = "none";
        continue;
      }
      node.style.borderLeft = index === visibleFrom ? "none" : `1px solid ${STRIP_RULE}`;
    }
  };

  createEffect(() => {
    props.summary();
    ordered();
    width();
    fitKeys();
  });

  createEffect(() => {
    const signature = props.keys()
      .map((entry) => entry.key)
      .join("\n");
    if (signature !== lastSignature) {
      lastSignature = signature;
      closeCard();
    }
  });

  onMount(() => {
    if (stripEl === undefined) {
      return;
    }

    setWidth(stripEl.clientWidth);
    const stopObserving = observeWidth(stripEl, setWidth);
    const stopClosing = closeOnViewportChange(closeCard);
    onCleanup(() => {
      stopObserving();
      stopClosing();
    });
  });

  onCleanup(() => {
    if (openTimer !== undefined) {
      clearTimeout(openTimer);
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

  const cardStyle = (open: OpenCard): JSX.CSSProperties => ({
    left: `${open.left}px`,
    bottom: `${open.bottom}px`,
    width: `${open.width}px`,
    background: `color-mix(in srgb, ${open.surface} 96%, currentColor)`,
    "box-shadow": isDarkSurface(open.surface) ? CARD_DARK_SHADOW : CARD_LIGHT_SHADOW,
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
      <style>
        {HATCH_CSS}
        {STRIP_CSS}
      </style>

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
        style={{
          "border-right": `1px solid ${STRIP_RULE}`,
          "--zinn-hatch-ink": STRIP_HATCH_INK,
          display: "flex",
          "align-items": "center",
          "justify-content": "flex-end",
          "padding-right": "8px",
          overflow: "hidden",
        } as JSX.CSSProperties}
      />

      <div
        data-zinn-keys=""
        ref={(element: unknown) => {
          keysEl = element as unknown as StripNode;
        }}
        style={{
          display: "flex",
          "align-items": "stretch",
          "justify-content": "flex-end",
          "min-width": "0",
          overflow: "hidden",
        }}
      >
        <For each={orderedKeys()}>
          {(key) => {
            let node: KeyNode | undefined;

            return (
              <span
                data-zinn-key=""
                tabIndex="0"
                ref={(element: unknown) => {
                  node = element as unknown as KeyNode;
                }}
                aria-label={keyLabel(key)}
                aria-describedby={card()?.key === key ? "zinn-hover-card" : undefined}
                onMouseEnter={() => {
                  const entry = entryOf(key);
                  if (entry !== undefined && node !== undefined) {
                    scheduleCard(entry, node);
                  }
                }}
                onMouseLeave={closeCard}
                onFocus={() => {
                  const entry = entryOf(key);
                  if (entry !== undefined && node !== undefined) {
                    scheduleCard(entry, node);
                  }
                }}
                onBlur={closeCard}
                style={{ ...KEY_CELL, "border-left": `1px solid ${STRIP_RULE}` }}
              >
                {key}
              </span>
            );
          }}
        </For>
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
          const entry = () => entryOf(open().key);
          const task = () => taskOf(open().key);

          return (
            <div id="zinn-hover-card" data-zinn-card="" role="tooltip" style={cardStyle(open())}>
              <div style={CARD_HEAD}>
                <b style={CARD_KEY}>{open().key}</b>
                <Show when={task()?.priority}>
                  {(priority: Accessor<string>) => <i style={CARD_META}>{priority()}</i>}
                </Show>
                <Show when={task()?.column}>
                  {(column: Accessor<string>) => <i style={CARD_META}>{column()}</i>}
                </Show>
                <span
                  data-zinn-hatch=""
                  style={
                    {
                      flex: "1 1 8px",
                      height: "6px",
                      "--zinn-hatch-ink": STRIP_HATCH_INK,
                    } as JSX.CSSProperties
                  }
                />
                <Show when={entry()?.at}>
                  {(at: Accessor<string>) => <i style={CARD_META}>{ageOf(at())}</i>}
                </Show>
              </div>

              <div style={CARD_ROWS}>
                <span style={CARD_LABEL}>Task</span>
                <span style={CARD_TITLE}>{task()?.title ?? "not on the board"}</span>
                <span style={CARD_LABEL}>Touched</span>
                <span style={CARD_VALUE}>{ageOf(entry()?.at ?? "")}</span>
                <span style={CARD_LABEL}>Why</span>
                <span style={CARD_VALUE}>
                  {SOURCE_WORD[entry()?.source ?? ""] ?? entry()?.source ?? ""}
                </span>
              </div>
            </div>
          );
        }}
      </Show>
    </div>
  );
}
