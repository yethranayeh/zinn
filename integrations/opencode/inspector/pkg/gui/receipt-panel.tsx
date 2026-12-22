/** @jsxImportSource solid-js */

import type { SessionActivity } from "../rpc.ts";
import type { ReceiptState } from "./receipt.ts";
import type { Context, MountedSession } from "@opencode/plugin/gui";
import type { JSX } from "solid-js";

import { usePanel } from "@opencode/plugin/gui";
import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";

import { errorText } from "../parse.ts";
import { ZinnSnapshot, taskMapById } from "../rpc.ts";
import { MONO } from "./card.tsx";
import { columnInk } from "./column-ink.ts";
import { ageOf } from "./keys.ts";
import {
  EMPTY_RECEIPT,
  RECEIPT_POLL_MS,
  beginReceipt,
  describeEvent,
  receiptGroups,
  settleReceipt,
} from "./receipt.ts";
import { ZINN_WORDMARK } from "./wordmark.ts";

const PANEL_CSS = `
[data-zinn-receipt] button { cursor: pointer; }
[data-zinn-receipt] button:hover { opacity: .7; }
[data-zinn-receipt] button:active { opacity: 1; }
[data-zinn-receipt] button:focus-visible { outline: 1px solid currentColor; outline-offset: 2px; }
`;

const ROW_RULE = "color-mix(in srgb, currentColor 10%, transparent)";
const GROUP_RULE = "color-mix(in srgb, currentColor 17%, transparent)";

const clock = (at: number) => {
  const date = new Date(at);
  return [date.getHours(), date.getMinutes()]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
};

const when = (at: number) => ageOf(new Date(at).toISOString());

const MUTED: JSX.CSSProperties = { opacity: 0.6 };
const LABEL: JSX.CSSProperties = {
  "font-size": "9.5px",
  "letter-spacing": "0.12em",
  "text-transform": "uppercase",
  opacity: 0.6,
  "white-space": "nowrap",
};

export function ReceiptPanel(props: {
  ctx: Context;
  session: MountedSession;
  onOpenDocs: () => void;
}) {
  const panel = usePanel();
  const [state, setState] = createSignal<ReceiptState>(EMPTY_RECEIPT);
  let generation = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  const read = async (session: string, directory: string, force: boolean) => {
    const request = ++generation;
    setState((current) => beginReceipt(current, session, request));

    if (directory === "") {
      setState((current) =>
        settleReceipt(current, session, request, {
          activity: { events: [], readAt: 0, error: "No Zinn directory for this session." },
          board: undefined,
        }),
      );
      return;
    }

    const client = props.ctx.client.rpc(ZinnSnapshot);
    const [activity, snapshot] = await Promise.all([
      client
        .receipt({ directory, session, force })
        .catch((cause): SessionActivity => ({ events: [], readAt: 0, error: errorText(cause) })),
      client.snapshot({ directory, force }).catch(() => undefined),
    ]);

    setState((current) =>
      settleReceipt(current, session, request, {
        activity,
        board: snapshot === undefined ? undefined : taskMapById(snapshot.tasks),
      }),
    );
  };

  createEffect(() => {
    const visible = panel.visible();
    const session = props.session;
    if (!visible || session.id === "") {
      return;
    }
    void read(session.id, session.directory, false);
  });

  onMount(() => {
    timer = setInterval(() => {
      const session = props.session;
      if (!panel.visible() || session.id === "") {
        return;
      }
      void read(session.id, session.directory, false);
    }, RECEIPT_POLL_MS);
  });

  onCleanup(() => {
    if (timer !== undefined) {
      clearInterval(timer);
    }
  });

  const current = () => (state().session === props.session.id ? state() : undefined);
  const events = () => current()?.events ?? [];
  const groups = () => receiptGroups(events(), (entityId) => current()?.board.get(entityId));
  const error = () => current()?.error ?? "";
  const loading = () => {
    const view = current();
    return view === undefined || (view.loading && view.events.length === 0);
  };
  const readAt = () => current()?.readAt ?? 0;
  const stampTitle = () => (error() === "" ? "Read this chat's activity again" : error());
  const summary = () => {
    if (loading()) {
      return "reading…";
    }
    if (events().length === 0) {
      return error() === "" ? "no changes" : "no read";
    }
    return `${events().length} changes`;
  };

  return (
    <div
      data-zinn-receipt=""
      role="region"
      aria-label="This session's Zinn activity"
      style={{
        display: "flex",
        "flex-direction": "column",
        height: "100%",
        "overflow-y": "auto",
        "font-size": "12px",
      }}
    >
      <style>{PANEL_CSS}</style>

      <div
        style={{ display: "flex", "align-items": "center", gap: "8px", padding: "12px 12px 8px" }}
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
        <span style={MUTED}>{summary()}</span>
        <span style={{ "margin-left": "auto" }} />
        <button
          type="button"
          title={stampTitle()}
          aria-label="Read this chat's activity again"
          onClick={() => void read(props.session.id, props.session.directory, true)}
          style={{
            display: "block",
            "max-width": "100%",
            overflow: "hidden",
            "text-overflow": "ellipsis",
            "white-space": "nowrap",
            border: 0,
            margin: 0,
            padding: 0,
            background: "transparent",
            color: "inherit",
            "font-family": MONO,
            "font-size": "10px",
            "font-variant-numeric": "tabular-nums",
          }}
        >
          {readAt() > 0 ? `synced ${clock(readAt())}` : "no read"}
        </button>
      </div>

      <Show when={!loading()}>
        <Show when={error() !== ""}>
          <div
            style={{
              margin: "0 12px 8px",
              padding: "8px 10px",
              border: `1px solid ${GROUP_RULE}`,
              "white-space": "pre-wrap",
              "font-size": "11.5px",
              opacity: 0.85,
            }}
          >
            {`Could not read this chat's activity.\n${error()}`}
          </div>
        </Show>

        <Show when={error() === "" && events().length === 0}>
          <div
            style={{
              padding: "0 12px 12px",
              ...MUTED,
              "font-size": "11.5px",
              "line-height": "1.5",
            }}
          >
            This chat has not changed a task yet. A move, a comment or a new task appears here.
          </div>
        </Show>

        <For each={groups().groups}>
          {(group) => (
            <div style={{ "border-bottom": `1px solid ${ROW_RULE}`, padding: "8px 12px" }}>
              <div style={{ display: "flex", "align-items": "baseline", gap: "8px" }}>
                <Show when={group.key !== ""}>
                  <span style={{ "font-family": MONO, "font-size": "12px" }}>{group.key}</span>
                </Show>
                <span
                  title={group.title}
                  style={{
                    flex: 1,
                    "min-width": 0,
                    overflow: "hidden",
                    "text-overflow": "ellipsis",
                    "white-space": "nowrap",
                    "font-size": "11.5px",
                  }}
                >
                  {group.title}
                </span>
                <Show when={group.column !== ""}>
                  <span style={{ ...LABEL, ...columnInk(group.columnCategory) }}>
                    {group.column}
                  </span>
                </Show>
              </div>
              <div
                style={{
                  display: "flex",
                  "flex-direction": "column",
                  gap: "2px",
                  "margin-top": "4px",
                }}
              >
                <For each={group.events}>
                  {(event) => (
                    <div style={{ display: "flex", "align-items": "baseline", gap: "8px" }}>
                      <span
                        style={{
                          "font-family": MONO,
                          "font-size": "10px",
                          opacity: 0.55,
                          "min-width": "52px",
                          "text-align": "right",
                          "font-variant-numeric": "tabular-nums",
                        }}
                      >
                        {when(event.at)}
                      </span>
                      <span
                        title={describeEvent(event.action, event.changes)}
                        style={{
                          flex: 1,
                          "min-width": 0,
                          overflow: "hidden",
                          "text-overflow": "ellipsis",
                          "white-space": "nowrap",
                          "font-size": "11.5px",
                        }}
                      >
                        {describeEvent(event.action, event.changes)}
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </div>
          )}
        </For>

        <Show when={groups().hidden > 0}>
          <div style={{ padding: "6px 12px 12px", "font-size": "10px", opacity: 0.6 }}>
            {`+${groups().hidden} more`}
          </div>
        </Show>
      </Show>
    </div>
  );
}
