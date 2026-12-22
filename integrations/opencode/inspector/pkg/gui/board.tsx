/** @jsxImportSource solid-js */

import type { BoardWrite, BoardWriteResult, ConfirmableBoardWrite } from "../board-write.ts";
import type { BoardSummary, TaskEntry } from "../rpc.ts";
import type { Views } from "../views-parse.ts";
import type { BoardFilter, BoardRow } from "./board.ts";
import type { Context, UiMenuEntry } from "@opencode/plugin/gui";
import type { JSX } from "solid-js";

import { createSignal, For, Show } from "solid-js";

import { boardWriteConfirmation } from "./board-write.ts";
import {
  boardColumns,
  boardFilterValues,
  boardRow,
  boardTotal,
  moveTargets,
  toggleCollapsed,
} from "./board.ts";
import { MONO } from "./card.tsx";
import { columnInk } from "./column-ink.ts";
import { ZINN_WORDMARK } from "./wordmark.ts";

const PANEL_CSS = `
[data-zinn-board] button { cursor: pointer; }
[data-zinn-board] button:hover { opacity: .7; }
[data-zinn-board] button:active { opacity: 1; }
[data-zinn-board] button:focus-visible { outline: 1px solid currentColor; outline-offset: 2px; }
[data-zinn-row-actions] { opacity: 0; }
[data-zinn-row]:hover [data-zinn-row-actions], [data-zinn-row]:focus-within [data-zinn-row-actions] { opacity: 1; }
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
const COLUMN_HEADER: JSX.CSSProperties = {
  display: "flex",
  "align-items": "baseline",
  gap: "8px",
  width: "100%",
  padding: 0,
  margin: 0,
  border: 0,
  background: "transparent",
  color: "inherit",
  "text-align": "left",
};
const GLYPH: JSX.CSSProperties = { "font-size": "9px", opacity: 0.6 };
const COUNT: JSX.CSSProperties = {
  "font-family": MONO,
  "font-size": "10px",
  opacity: 0.6,
  "font-variant-numeric": "tabular-nums",
};
const CLEAR_BUTTON: JSX.CSSProperties = {
  padding: 0,
  margin: 0,
  border: 0,
  background: "transparent",
  color: "inherit",
  "font-size": "11.5px",
  "text-decoration": "underline",
};

type BoardPanelProps = {
  ctx: Context;
  summary: () => BoardSummary | undefined;
  error: () => string;
  ready: () => boolean;
  tasks: () => ReadonlyMap<string, TaskEntry>;
  views: () => Views | undefined;
  session: () => string;
  onOpenTask: (key: string) => void;
  onOpenDocs: () => void;
  onWrite: (write: BoardWrite) => Promise<BoardWriteResult>;
};

export function BoardPanel(props: BoardPanelProps) {
  const TextInput = props.ctx.ui.TextInput;
  const Select = props.ctx.ui.Select;
  const Menu = props.ctx.ui.Menu;

  const [text, setText] = createSignal("");
  const [label, setLabel] = createSignal("");
  const [priority, setPriority] = createSignal("");
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set<string>());

  const readAt = () => props.summary()?.readAt ?? 0;
  const reading = () => readAt() === 0 && props.error() === "";
  const filter = (): BoardFilter => ({ text: text(), label: label(), priority: priority() });
  const allColumns = () => boardColumns(props.summary()?.columns ?? [], props.tasks().values());
  const columns = () =>
    boardColumns(props.summary()?.columns ?? [], props.tasks().values(), filter());
  const total = () => boardTotal(props.tasks().values(), filter());
  const filterActive = () => text().trim() !== "" || label() !== "" || priority() !== "";
  const filterValues = () =>
    boardFilterValues(
      allColumns().flatMap((column) => column.tasks),
      props.views(),
    );
  const labelOptions = () => filterValues().labels.map((value) => ({ value, label: value }));
  const priorityOptions = () =>
    filterValues().priorities.map((entry) => ({ value: entry.value, label: entry.word }));

  const clearFilters = () => {
    setText("");
    setLabel("");
    setPriority("");
  };

  const summaryText = () => {
    if (reading()) {
      return "reading…";
    }
    const summary = props.summary();
    return summary === undefined ? "" : `${total()} ${total() === 1 ? "task" : "tasks"}`;
  };

  const writeWithConfirmation = async (task: TaskEntry, write: ConfirmableBoardWrite) => {
    const confirmed = await props.ctx.dialogs.confirm(boardWriteConfirmation(write, task.title));
    if (!confirmed) {
      return;
    }

    const verb = write.kind === "move" ? "move" : "archive";

    try {
      const result = await props.onWrite(write);
      if (result.kind === "failed") {
        await props.ctx.dialogs.alert({
          title: `Could not ${verb} ${write.key}`,
          description: result.error,
        });
        return;
      }

      props.ctx.toast.show({
        title: "Zinn",
        description:
          write.kind === "move" ? `Moved ${write.key} to ${write.to}.` : `Archived ${write.key}.`,
        variant: "success",
      });
    } catch (cause) {
      await props.ctx.dialogs.alert({
        title: `Could not ${verb} ${write.key}`,
        description: cause instanceof Error ? cause.message : String(cause),
      });
    }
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

        <div
          style={{
            display: "flex",
            "flex-wrap": "wrap",
            "align-items": "center",
            gap: "8px",
            padding: "0 12px 8px",
          }}
        >
          <TextInput
            value={text()}
            onInput={setText}
            label="Filter tasks by key or title"
            placeholder="Filter by key or title"
            type="search"
          />
          <Select
            label="Filter by label"
            options={[{ value: "", label: "Any label" }, ...labelOptions()]}
            value={label()}
            onChange={setLabel}
          />
          <Select
            label="Filter by priority"
            options={[{ value: "", label: "Any priority" }, ...priorityOptions()]}
            value={priority()}
            onChange={setPriority}
          />
        </div>

        <Show when={props.error() !== ""}>
          <div style={ERROR_BOX}>{`Could not read the board.\n${props.error()}`}</div>
        </Show>

        <Show when={readAt() > 0 && filterActive() && total() === 0}>
          <div style={{ ...EMPTY, display: "flex", "align-items": "center", gap: "8px" }}>
            <span>No tasks match the filters.</span>
            <button type="button" onClick={clearFilters} style={CLEAR_BUTTON}>
              Clear filters
            </button>
          </div>
        </Show>

        <Show when={readAt() > 0 && !filterActive() && columns().length === 0}>
          <div style={EMPTY}>The board has no tasks.</div>
        </Show>

        <For each={columns()}>
          {(column) => (
            <div style={{ "border-bottom": `1px solid ${ROW_RULE}`, padding: "8px 12px" }}>
              <button
                type="button"
                aria-expanded={!collapsed().has(column.name)}
                onClick={() => setCollapsed((previous) => toggleCollapsed(previous, column.name))}
                style={{ ...COLUMN_HEADER, "margin-bottom": "4px" }}
              >
                <span aria-hidden="true" style={GLYPH}>
                  {collapsed().has(column.name) ? "▸" : "▾"}
                </span>
                <span style={{ ...LABEL, ...columnInk(column.category) }}>{column.name}</span>
                <span style={{ ...COUNT, ...columnInk(column.category) }}>
                  {column.tasks.length}
                </span>
              </button>
              <Show when={!collapsed().has(column.name)}>
                <div style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
                  <For each={column.tasks}>
                    {(task) => {
                      const row = () =>
                        boardRow(task, props.views(), new Set([props.session()]), Date.now());
                      const actionItems = (): Array<UiMenuEntry> => {
                        const items: Array<UiMenuEntry> = [];
                        const targets = moveTargets(columns(), column.name);
                        if (targets.length > 0) {
                          items.push({
                            type: "group",
                            label: "Move to…",
                            items: targets.map((name) => ({
                              label: name,
                              onSelect: () => {
                                void writeWithConfirmation(task, {
                                  kind: "move",
                                  key: task.key,
                                  from: column.name,
                                  to: name,
                                });
                              },
                            })),
                          });
                          items.push({ type: "separator" });
                        }
                        items.push({
                          label: "Archive",
                          icon: "archive",
                          onSelect: () => {
                            void writeWithConfirmation(task, { kind: "archive", key: task.key });
                          },
                        });
                        return items;
                      };

                      return (
                        <div
                          data-zinn-row=""
                          style={{
                            display: "flex",
                            "align-items": "center",
                            gap: "4px",
                          }}
                        >
                          <button
                            type="button"
                            title={row().title}
                            aria-label={rowLabel(row())}
                            onClick={() => props.onOpenTask(task.key)}
                            style={{ ...ROW_BUTTON, flex: 1, "min-width": 0, width: "auto" }}
                          >
                            <span style={KEY}>{row().key}</span>
                            <span style={TITLE}>{row().title}</span>
                            <span style={PRIORITY}>{row().priority ?? ""}</span>
                            <span style={AGE}>{row().age}</span>
                            <span style={CLAIM}>{row().claim?.glyph ?? ""}</span>
                          </button>
                          <span data-zinn-row-actions="">
                            <Menu label={`Actions for ${task.key}`} items={actionItems()} />
                          </span>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </div>
          )}
        </For>
      </Show>
    </div>
  );
}
