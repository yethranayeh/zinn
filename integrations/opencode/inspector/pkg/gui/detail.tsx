/** @jsxImportSource solid-js */

import type { DetailRow } from "../detail.ts";
import type { TaskDetail } from "../types.ts";
import type { Views } from "../views-parse.ts";
import type { Context } from "@opencode/plugin/gui";
import type { JSX } from "solid-js";

import { For, createSignal, onCleanup, onMount } from "solid-js";

import { META_SEPARATOR, claimText, detailRows } from "../detail.ts";
import { ZinnSnapshot } from "../rpc.ts";
import { MONO } from "./card.tsx";
import { columnInk } from "./column-ink.ts";

const HEADING: JSX.CSSProperties = {
  margin: 0,
  "font-size": "10px",
  "letter-spacing": "0.12em",
  "text-transform": "uppercase",
  opacity: 0.6,
};
const TEXT: JSX.CSSProperties = { "font-size": "12px", "line-height": "1.5" };
const MUTED: JSX.CSSProperties = { ...TEXT, opacity: 0.65 };
const MONO_TEXT: JSX.CSSProperties = { ...TEXT, "font-family": MONO };

type DetailState =
  | { kind: "loading" }
  | { kind: "ready"; views: Views; task: TaskDetail }
  | { kind: "incompatible"; error: string }
  | { kind: "missing"; error: string }
  | { kind: "error"; error: string };

function DetailRowView(props: { row: DetailRow }): JSX.Element {
  const row = props.row;

  switch (row.kind) {
    case "meta":
      return (
        <div style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
          <div style={TEXT}>
            <For each={row.cells}>
              {(cell, index) => (
                <>
                  {index() > 0 ? META_SEPARATOR : ""}
                  <span style={cell.role === "column" ? columnInk(row.columnCategory) : undefined}>
                    {cell.text}
                  </span>
                </>
              )}
            </For>
          </div>
          {row.claimSession !== undefined && (
            <div style={MONO_TEXT}>
              {row.claimSession.label === undefined
                ? row.claimSession.value
                : `${row.claimSession.label}: ${row.claimSession.value}`}
            </div>
          )}
        </div>
      );
    case "description":
      return (
        <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
          {row.heading !== undefined && <div style={HEADING}>{row.heading}</div>}
          <div style={{ ...TEXT, "white-space": "pre-wrap" }}>{row.text}</div>
        </div>
      );
    case "relations":
      return (
        <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
          {row.heading !== undefined && <div style={HEADING}>{row.heading}</div>}
          <For each={row.rows}>
            {(entry) => (
              <div
                style={{
                  display: "flex",
                  "align-items": "baseline",
                  gap: "8px",
                  ...TEXT,
                }}
              >
                <span style={MUTED}>{entry.word}</span>
                <span style={MONO_TEXT}>{entry.relation.task.key}</span>
                <span style={{ ...MUTED, ...columnInk(entry.relation.task.columnCategory) }}>
                  {entry.relation.task.column}
                </span>
                <span style={{ flex: 1, "min-width": 0 }}>{entry.relation.task.title}</span>
                {entry.relation.task.status === "Archived" && (
                  <span style={MUTED}>{`${META_SEPARATOR}Archived`}</span>
                )}
              </div>
            )}
          </For>
        </div>
      );
    case "comments":
      return (
        <div style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
          {row.heading !== undefined && <div style={HEADING}>{row.heading}</div>}
          <For each={row.lines}>{(line) => <div style={TEXT}>{line}</div>}</For>
        </div>
      );
    case "times":
      return <div style={MUTED}>{row.text}</div>;
  }
}

export function TaskDetailDialog(props: {
  ctx: Context;
  taskKey: string;
  directory: string;
  session: string;
  onClose: () => void;
}): JSX.Element {
  const Dialog = props.ctx.ui.Dialog;
  const Button = props.ctx.ui.Button;
  const Loader = props.ctx.ui.Loader;
  const [state, setState] = createSignal<DetailState>({ kind: "loading" });
  let alive = true;

  onMount(() => {
    void props.ctx.client
      .rpc(ZinnSnapshot)
      .detail({ directory: props.directory, key: props.taskKey })
      .then((payload) => {
        if (!alive) {
          return;
        }
        if (payload.kind === "ready") {
          if (payload.views === null || payload.task === null) {
            setState({ kind: "error", error: "The detail read returned no task." });
            return;
          }
          setState({
            kind: "ready",
            views: payload.views as Views,
            task: payload.task as TaskDetail,
          });
          return;
        }
        if (payload.kind === "incompatible") {
          setState({ kind: "incompatible", error: payload.error });
          return;
        }
        if (payload.kind === "missing") {
          setState({ kind: "missing", error: payload.error });
          return;
        }
        setState({ kind: "error", error: payload.error });
      })
      .catch((cause: unknown) => {
        if (!alive) {
          return;
        }
        setState({ kind: "error", error: cause instanceof Error ? cause.message : String(cause) });
      });
  });

  onCleanup(() => {
    alive = false;
  });

  const title = () => {
    const current = state();
    return current.kind === "ready" ? current.task.title : props.taskKey;
  };

  const body = (): JSX.Element => {
    const current = state();
    if (current.kind === "loading") {
      return <Loader />;
    }
    if (current.kind === "incompatible") {
      return <div style={TEXT}>{current.error}</div>;
    }
    if (current.kind === "missing") {
      return (
        <div style={{ display: "flex", "flex-direction": "column", gap: "6px" }}>
          <div style={TEXT}>{`${props.taskKey} is not in this store. Check the task key.`}</div>
          <div style={MUTED}>{current.error}</div>
        </div>
      );
    }
    if (current.kind === "error") {
      return <div style={TEXT}>{current.error}</div>;
    }

    const { views, task } = current;
    const claim = claimText(
      views,
      task.claim,
      task.claimHolder,
      props.session ? new Set([props.session]) : undefined,
      Date.now(),
    );
    const rows = detailRows(task, views, claim);

    return (
      <div style={{ display: "flex", "flex-direction": "column", gap: "14px" }}>
        <For each={rows}>{(row) => <DetailRowView row={row} />}</For>
      </div>
    );
  };

  return (
    <Dialog title={title()} size="large" footer={<Button onClick={props.onClose}>Close</Button>}>
      {body()}
    </Dialog>
  );
}

export function openTaskDetail(
  ctx: Context,
  input: { key: string; directory: string; session: string },
): void {
  ctx.dialogs.open((dialog) => (
    <TaskDetailDialog
      ctx={ctx}
      taskKey={input.key}
      directory={input.directory}
      session={input.session}
      onClose={dialog.close}
    />
  ));
}
