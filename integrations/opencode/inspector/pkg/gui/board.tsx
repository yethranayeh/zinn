/** @jsxImportSource solid-js */
import type { JSX } from "solid-js";
import type { BoardSummary, TaskEntry } from "../rpc.ts";
import type { Views } from "../views-parse.ts";

import { For, Show } from "solid-js";

import { MONO } from "./card.tsx";
import { boardColumns, boardRow, type BoardRow } from "./board.ts";
import { ZINN_WORDMARK } from "./wordmark.ts";

const PANEL_CSS = `
[data-zinn-board] button { cursor: pointer; }
[data-zinn-board] button:hover { opacity: .7; }
[data-zinn-board] button:active { opacity: 1; }
[data-zinn-board] button:focus-visible { outline: 1px solid currentColor; outline-offset: 2px; }
`;

const ROW_RULE = "color-mix(in srgb, currentColor 10%, transparent)";
const GROUP_RULE = "color-mix(in srgb, currentColor 17%, transparent)";

const clock = (at: number) => {
  const date = new Date(at);
  return [date.getHours(), date.getMinutes()]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
};

const rowLabel = (row: BoardRow): string => {
  const facts = [row.key, row.title];
  if (row.priority !== undefined) {
    facts.push(row.priority);
  }
  if (row.age !== "") {
    facts.push(`updated ${row.age}`);
  }
  if (row.claim !== undefined) {
    facts.push(row.claim.words);
  }
  return facts.filter((fact) => fact !== "").join(", ");
};

const MUTED: JSX.CSSProperties = { opacity: 0.6 };
const LABEL: JSX.CSSProperties = {
  "font-size": "9.5px",
  "letter-spacing": "0.12em",
  "text-transform": "uppercase",
  opacity: 0.6,
  "white-space": "nowrap",
};
const PRIORITY: JSX.CSSProperties = {
  "font-size": "9px",
  "letter-spacing": "0.12em",
  "text-transform": "uppercase",
  opacity: 0.9,
  "white-space": "nowrap",
};
const KEY: JSX.CSSProperties = { "font-family": MONO, "font-size": "12px" };
const TITLE: JSX.CSSProperties = {
  overflow: "hidden",
  "text-overflow": "ellipsis",
  "white-space": "nowrap",
  "font-size": "11.5px",
};
const AGE: JSX.CSSProperties = {
  "font-family": MONO,
  "font-size": "10px",
  opacity: 0.6,
  "font-variant-numeric": "tabular-nums",
  "white-space": "nowrap",
};
const CLAIM: JSX.CSSProperties = { "font-family": MONO, "font-size": "11px" };
const STAMP: JSX.CSSProperties = {
  "font-family": MONO,
  "font-size": "10px",
  "font-variant-numeric": "tabular-nums",
  "white-space": "nowrap",
};
const ROW_BUTTON: JSX.CSSProperties = {
  display: "grid",
  "grid-template-columns": "max-content minmax(0, 1fr) max-content max-content max-content",
  gap: "8px",
  "align-items": "center",
  height: "28px",
  width: "100%",
  padding: 0,
  margin: 0,
  border: 0,
  background: "transparent",
  color: "inherit",
  "font-size": "12px",
  "text-align": "left",
};
const ERROR_BOX: JSX.CSSProperties = {
  margin: "0 12px 8px",
  padding: "8px 10px",
  border: `1px solid ${GROUP_RULE}`,
  "white-space": "pre-wrap",
  "font-size": "11.5px",
  opacity: 0.85,
};
const EMPTY: JSX.CSSProperties = {
  padding: "0 12px 12px",
  ...MUTED,
  "font-size": "11.5px",
  "line-height": "1.5",
};
const NO_DIRECTORY: JSX.CSSProperties = {
  padding: "12px",
  ...MUTED,
  "font-size": "11.5px",
  "line-height": "1.5",
};

type BoardPanelProps = {
  summary: () => BoardSummary | undefined;
  error: () => string;
  ready: () => boolean;
  tasks: () => ReadonlyMap<string, TaskEntry>;
  views: () => Views | undefined;
  session: () => string;
  onOpenTask: (key: string) => void;
  onOpenDocs: () => void;
};

export function BoardPanel(props: BoardPanelProps) {
  const readAt = () => props.summary()?.readAt ?? 0;
  const reading = () => readAt() === 0 && props.error() === "";
  const columns = () => boardColumns(props.summary()?.columns ?? [], props.tasks().values());

  const summaryText = () => {
    if (reading()) {
      return "reading…";
    }
    const summary = props.summary();
    return summary === undefined ? "" : `${summary.total} tasks`;
  };

  return (
    <div
      data-zinn-board=""
      role="region"
      aria-label="Zinn board"
      style={{
        display: "flex",
        "flex-direction": "column",
        height: "100%",
        "overflow-y": "auto",
        "font-size": "12px",
      }}
    >
      <style>{PANEL_CSS}</style>

      <Show
        when={props.ready()}
        fallback={<div style={NO_DIRECTORY}>No Zinn directory for this session.</div>}
      >
        <div
          style={{
            display: "flex",
            "align-items": "center",
            gap: "8px",
            padding: "12px 12px 8px",
          }}
        >
          <button
            type="button"
            title="Open the Zinn documentation"
            aria-label="Open the Zinn documentation"
            onClick={props.onOpenDocs}
            style={{
              display: "flex",
              "align-items": "center",
              padding: 0,
              margin: 0,
              border: 0,
              background: "transparent",
              color: "inherit",
            }}
          >
            <span aria-hidden="true" innerHTML={ZINN_WORDMARK} />
          </button>
          <span style={MUTED}>{summaryText()}</span>
          <span style={{ "margin-left": "auto" }} />
          <span style={STAMP}>{readAt() > 0 ? `synced ${clock(readAt())}` : "no read"}</span>
        </div>

        <Show when={props.error() !== ""}>
          <div style={ERROR_BOX}>{`Could not read the board.\n${props.error()}`}</div>
        </Show>

        <Show when={readAt() > 0 && columns().length === 0}>
          <div style={EMPTY}>The board has no tasks.</div>
        </Show>

        <For each={columns()}>
          {(column) => (
            <div style={{ "border-bottom": `1px solid ${ROW_RULE}`, padding: "8px 12px" }}>
              <div
                style={{
                  display: "flex",
                  "align-items": "baseline",
                  gap: "8px",
                  "margin-bottom": "4px",
                }}
              >
                <span style={LABEL}>{column.name}</span>
                <span
                  style={{
                    "font-family": MONO,
                    "font-size": "10px",
                    opacity: 0.6,
                    "font-variant-numeric": "tabular-nums",
                  }}
                >
                  {column.tasks.length}
                </span>
              </div>
              <div style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
                <For each={column.tasks}>
                  {(task) => {
                    const row = () =>
                      boardRow(task, props.views(), new Set([props.session()]), Date.now());

                    return (
                      <button
                        type="button"
                        title={row().title}
                        aria-label={rowLabel(row())}
                        onClick={() => props.onOpenTask(task.key)}
                        style={ROW_BUTTON}
                      >
                        <span style={KEY}>{row().key}</span>
                        <span style={TITLE}>{row().title}</span>
                        <span style={PRIORITY}>{row().priority ?? ""}</span>
                        <span style={AGE}>{row().age}</span>
                        <span style={CLAIM}>{row().claim?.glyph ?? ""}</span>
                      </button>
                    );
                  }}
                </For>
              </div>
            </div>
          )}
        </For>
      </Show>
    </div>
  );
}
