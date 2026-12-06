/** @jsxImportSource @opentui/solid */
import type { Accessor } from "solid-js";
import type { ScrollBoxRenderable } from "@opentui/core";
import type { JSX } from "@opentui/solid";
import type { ClaimSessionLine, DetailForm, PlannedSection } from "./detail.ts";
import type { Ctx, DetailState, Excerpt, Relation, TaskDetail, TaskSummary } from "./types.ts";
import type { ViewItem, ViewSection, Views } from "./views.ts";

import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { useTerminalDimensions } from "@opentui/solid";

import { labelColors, loadDetail, log } from "./data.ts";
import {
  claimSessionLine,
  claimSessionTarget,
  claimText,
  formatLocalTime,
  planItems,
  planSections,
  textWidth,
  wrappedRows,
} from "./detail.ts";
import { pickerOptions } from "./picker.ts";
import { taskPriorityCell } from "./presentation.ts";
import { firstParagraph, truncate } from "./rows.ts";
import { lastMentionExcerpt, newestIdleID, turnEnded } from "./scan.ts";
import { probeSessions } from "./session.ts";
import { inspectorTheme } from "./theme.ts";
import { loadViews, priorityWord, relationWord } from "./views.ts";

const RELATION_ROWS = 3;
const LARGE_DIALOG_COLUMNS = 86;
// The dialog's own padding and border plus this content's padding.
const DIALOG_SIDE_COLUMNS = 8;
// The rows around the content: the dialog's offset and border, the back and close row, and the closing hint.
const DIALOG_CHROME_ROWS = 10;
const META_SEPARATOR = " · ";
// The task line may wrap onto this many rows before its items give way.
const META_ROWS = 2;
const LABEL_SEPARATOR = ", ";

type HolderRow = ClaimSessionLine & { target: string | undefined };

/** The task detail and the CLI's description of it, or why the modal cannot draw the task. */
async function loadTaskView(key: string): Promise<DetailState> {
  const [views, task] = await Promise.all([loadViews(), loadDetail(key)]);
  if (views.kind !== "ready") {
    return views;
  }
  if (!task.ok) {
    return { kind: "error", error: task.error };
  }
  return { kind: "ready", detail: task.value, views: views.views };
}

export function RelationLine(props: {
  ctx: Ctx;
  relation: Relation;
  word: string;
  onOpen: (key: string) => void;
}): JSX.Element {
  const theme = () => inspectorTheme(props.ctx);
  const archived = () => props.relation.task.status === "Archived";
  const navigable = () => !archived();
  const [hovered, setHovered] = createSignal(false);

  return (
    <box
      width="100%"
      backgroundColor={navigable() && hovered() ? theme().backgroundElement : undefined}
      onMouseOver={() => setHovered(navigable())}
      onMouseOut={() => setHovered(false)}
      onMouseUp={() => {
        if (navigable()) {
          props.onOpen(props.relation.task.key);
        }
      }}
    >
      <text wrapMode="none" fg={theme().textMuted}>
        {`${props.word} `}
        <span style={{ fg: navigable() ? theme().accent : theme().textMuted }}>
          {props.relation.task.key}
        </span>
        {` ${props.relation.task.column} ${truncate(props.relation.task.title, 40)}`}
        {archived() ? `${META_SEPARATOR}Archived` : ""}
      </text>
    </box>
  );
}

function commentLine(comment: TaskDetail["comments"][number]): string {
  const at =
    comment.createdAt === null ? "" : `${formatLocalTime(comment.createdAt)}${META_SEPARATOR}`;
  return `${comment.key}${META_SEPARATOR}${at}${comment.text}`;
}
function commentSummary(detail: TaskDetail, columns: number): string {
  const count = detail.comments.length;
  const latest = detail.comments.at(-1);
  const total = `${count} ${count === 1 ? "comment" : "comments"}`;
  if (latest === undefined) {
    return total;
  }
  const prefix = `${total}${META_SEPARATOR}${latest.key}: `;
  return `${prefix}${truncate(latest.text, Math.max(1, columns - prefix.length))}`;
}
function timesText(detail: TaskDetail, section: ViewSection): string {
  const values: Record<string, number | null> = {
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
  return section.items
    .flatMap((item) => {
      const at = values[item.role];
      return at === undefined || at === null
        ? []
        : [`${item.label ?? item.role}: ${formatLocalTime(at)}`];
    })
    .join(META_SEPARATOR);
}

/** Rows each section takes, including the gap before it. */
function measureSection(
  detail: TaskDetail,
  section: ViewSection,
  form: DetailForm,
  columns: number,
): number {
  const block = (rows: number) => rows + 2;
  switch (section.id) {
    case "task":
      return wrappedRows(detail.title, columns) + META_ROWS;
    case "description":
      if (detail.description.trim() === "") {
        return 0;
      }
      return block(
        wrappedRows(
          form === "short" ? firstParagraph(detail.description) : detail.description,
          columns,
        ),
      );
    case "relations":
      if (detail.relations.length === 0) {
        return 0;
      }
      return form === "short"
        ? block(
            wrappedRows(detail.relations.map((relation) => relation.task.key).join(" "), columns),
          )
        : block(Math.min(detail.relations.length, RELATION_ROWS));
    case "comments":
      if (detail.comments.length === 0) {
        return 0;
      }
      return form === "short"
        ? block(1)
        : block(
            detail.comments.reduce(
              (rows, comment) => rows + wrappedRows(commentLine(comment), columns),
              0,
            ),
          );
    case "times": {
      const text = timesText(detail, section);
      return text === "" ? 0 : 1 + wrappedRows(text, columns);
    }
    default:
      return 0;
  }
}

export function Detail(props: {
  ctx: Ctx;
  taskKey: string;
  unknown: boolean;
  mentions?: ReadonlyMap<string, number>;
  sessionID?: string;
}): JSX.Element {
  const theme = () => inspectorTheme(props.ctx);
  const dimensions = useTerminalDimensions();
  const [key, setKey] = createSignal(props.taskKey);
  const [history, setHistory] = createSignal<readonly string[]>([]);
  const [state, setState] = createSignal<DetailState>({ kind: "loading" });
  const [excerpt, setExcerpt] = createSignal<Excerpt | undefined>();
  const [backHovered, setBackHovered] = createSignal(false);
  const [closeHovered, setCloseHovered] = createSignal(false);
  const [holderHovered, setHolderHovered] = createSignal(false);

  // Load the task on open and navigation, and again at each turn end while the dialog stays open.
  const [reloadDue, setReloadDue] = createSignal(0);
  let loadedKey: string | undefined;
  createEffect(() => {
    const taskKey = key();
    reloadDue();
    const isSameKey = loadedKey === taskKey;
    loadedKey = taskKey;
    const showLoading = !isSameKey || untrack(() => state()).kind !== "ready";
    let alive = true;

    if (showLoading) {
      setState({ kind: "loading" });
    }

    const started = Date.now();

    log(props.ctx, "detail loading", { key: taskKey, reload: isSameKey });
    void loadTaskView(taskKey).then((result) => {
      log(props.ctx, "detail settled", {
        key: taskKey,
        kind: result.kind,
        ms: Date.now() - started,
        excerpt: untrack(() => excerpt()) !== undefined,
      });
      if (alive) {
        setState(result);
      }
    });

    onCleanup(() => {
      alive = false;
    });
  });

  // The mention excerpt follows the conversation without reloading the task.
  createEffect(() => {
    const taskKey = key();
    const sessionID = props.sessionID;
    const mentioned = props.mentions?.get(taskKey) !== undefined;
    if (!mentioned || sessionID === undefined) {
      setExcerpt(undefined);
      return;
    }
    setExcerpt(lastMentionExcerpt(props.ctx, sessionID, taskKey));
  });

  // A turn end is the only transcript event that refreshes an open task.
  let baselineSession: string | undefined;
  let lastIdleID: string | undefined;
  createEffect(() => {
    const sessionID = props.sessionID;
    if (sessionID === undefined) {
      return;
    }
    const messages = props.ctx.data.session.message.list(sessionID);
    if (baselineSession !== sessionID) {
      baselineSession = sessionID;
      lastIdleID = newestIdleID(messages);
      return;
    }
    const turn = turnEnded(messages, lastIdleID);
    if (turn === undefined) {
      return;
    }
    lastIdleID = turn.id;
    // An incompatible CLI stays so until the person opens a task again, so a turn end does not re-read it.
    if (untrack(() => state()).kind === "incompatible") {
      return;
    }
    setReloadDue((count) => count + 1);
  });

  const open = (next: string) => {
    if (next === key()) {
      return;
    }
    setHistory((previous) => [...previous, key()]);
    setKey(next);
  };

  const back = () => {
    const previous = history();
    const target = previous[previous.length - 1];
    if (target === undefined) {
      return;
    }
    setHistory(previous.slice(0, -1));
    setKey(target);
  };

  const mentionLine = () => {
    const count = props.mentions?.get(key());
    if (count === undefined) {
      return undefined;
    }

    return `mentioned ${count} ${count === 1 ? "time" : "times"} in this chat`;
  };

  // A claim is this session's when the session or a relative holds it.
  const sessions = createMemo(() =>
    props.sessionID === undefined ? undefined : new Set(probeSessions(props.ctx, props.sessionID)),
  );
  const columns = () =>
    Math.max(1, Math.min(LARGE_DIALOG_COLUMNS, dimensions().width) - DIALOG_SIDE_COLUMNS);

  const routedSessionID = () => {
    const route = props.ctx.ui.router.current();
    return route.type === "session" ? route.sessionID : undefined;
  };
  const holderRow = (detail: TaskDetail, section: ViewSection): HolderRow | undefined => {
    const line = claimSessionLine(section.items, detail.claim);
    if (line === undefined) {
      return undefined;
    }
    return {
      ...line,
      target: claimSessionTarget(detail.claim, sessions(), routedSessionID() ?? props.sessionID),
    };
  };
  // The holder's conversation replaces this one, so the modal closes first.
  const openHolderSession = (sessionID: string) => {
    log(props.ctx, "claim session opened", { key: key(), session: sessionID });
    props.ctx.ui.dialog.clear();
    props.ctx.ui.router.navigate({ type: "session", sessionID });
  };
  const holderLine = (row: HolderRow) => {
    const opens = row.target !== undefined;
    return (
      <box
        width="100%"
        backgroundColor={opens && holderHovered() ? theme().backgroundElement : undefined}
        onMouseOver={() => setHolderHovered(opens)}
        onMouseOut={() => setHolderHovered(false)}
        onMouseUp={() => {
          if (row.target !== undefined) {
            openHolderSession(row.target);
          }
        }}
      >
        <text wrapMode="none" fg={theme().textMuted}>
          {row.label === undefined ? "" : `${row.label}: `}
          <span style={{ fg: opens ? theme().accent : theme().textMuted }}>{row.value}</span>
        </text>
      </box>
    );
  };

  const metaLine = (detail: TaskDetail, views: Views, section: ViewSection) => {
    const priority =
      detail.priority === null ? null : taskPriorityCell(detail.priority, { full: true });
    const claim = claimText(views, detail.claim, detail.claimHolder, sessions(), Date.now());
    const texts: Record<string, string | undefined> = {
      key: detail.key,
      status: detail.status === "Archived" ? detail.status : undefined,
      column: detail.column || undefined,
      priority: detail.priority === null ? undefined : priorityWord(views, detail.priority),
      due: detail.dueAt === null ? undefined : `Due ${formatLocalTime(detail.dueAt)}`,
      claim,
      labels: detail.labels.length === 0 ? undefined : detail.labels.join(LABEL_SEPARATOR),
    };
    const items = planItems(
      section.items.filter((item) => item.role !== "title"),
      (item: ViewItem) => textWidth(texts[item.role] ?? ""),
      columns() * META_ROWS,
      META_SEPARATOR.length,
    );
    const cell = (item: ViewItem): JSX.Element => {
      switch (item.role) {
        case "key":
          return <span style={{ fg: theme().text }}>{detail.key}</span>;
        case "priority":
          return (
            <span style={{ fg: priority?.color ?? theme().textMuted }}>{texts["priority"]}</span>
          );
        case "labels":
          return (
            <For each={detail.labels}>
              {(label, index) => (
                <>
                  <Show when={index() > 0}>
                    <span>{LABEL_SEPARATOR}</span>
                  </Show>
                  <span style={{ fg: labelColors().get(label) ?? theme().textMuted }}>{label}</span>
                </>
              )}
            </For>
          );
        default:
          return <span>{texts[item.role]}</span>;
      }
    };
    return (
      <text fg={theme().textMuted}>
        <For each={items}>
          {(item, index) => (
            <>
              <Show when={index() > 0}>
                <span>{META_SEPARATOR}</span>
              </Show>
              {cell(item)}
            </>
          )}
        </For>
      </text>
    );
  };

  const heading = (text: string | undefined, hint?: string) => (
    <text fg={theme().textMuted}>
      <b>{text ?? ""}</b>
      {hint === undefined ? "" : `  ${hint}`}
    </text>
  );

  const relations = (detail: TaskDetail, views: Views, entry: PlannedSection) => {
    if (entry.form === "short") {
      return (
        <box flexDirection="column">
          {heading(entry.section.heading)}
          <text fg={theme().textMuted}>
            {detail.relations.map((relation) => relation.task.key).join(" ")}
          </text>
        </box>
      );
    }
    const words = detail.relations.map((relation) =>
      relationWord(views, relation.type, relation.direction),
    );
    const wordWidth = Math.max(...words.map((word) => word.length));
    const lines = () => (
      <For each={detail.relations}>
        {(relation, index) => (
          <RelationLine
            ctx={props.ctx}
            relation={relation}
            word={words[index()]!.padEnd(wordWidth)}
            onOpen={open}
          />
        )}
      </For>
    );
    const scrolls = detail.relations.length > RELATION_ROWS;
    return (
      <box flexDirection="column">
        {heading(
          entry.section.heading,
          scrolls ? `${detail.relations.length}  ↑↓ scroll` : undefined,
        )}
        <Show when={scrolls} fallback={lines()}>
          <scrollbox
            height={RELATION_ROWS}
            width="100%"
            focused
            ref={(element: ScrollBoxRenderable | undefined) =>
              setTimeout(() => element?.focus?.(), 0)
            }
          >
            {lines()}
          </scrollbox>
        </Show>
      </box>
    );
  };

  const section = (detail: TaskDetail, views: Views, entry: PlannedSection): JSX.Element => {
    switch (entry.section.id) {
      case "task": {
        const row = holderRow(detail, entry.section);
        return (
          <box flexDirection="column">
            <text fg={theme().text}>
              <b>{detail.title}</b>
            </text>
            {metaLine(detail, views, entry.section)}
            <Show when={row}>{(value: Accessor<HolderRow>) => holderLine(value())}</Show>
          </box>
        );
      }
      case "description":
        return (
          <box flexDirection="column">
            {heading(entry.section.heading)}
            <text fg={theme().text}>
              {entry.form === "short" ? firstParagraph(detail.description) : detail.description}
            </text>
          </box>
        );
      case "relations":
        return relations(detail, views, entry);
      case "comments":
        return (
          <box flexDirection="column">
            {heading(entry.section.heading)}
            <Show
              when={entry.form === "full"}
              fallback={<text fg={theme().textMuted}>{commentSummary(detail, columns())}</text>}
            >
              <For each={detail.comments}>
                {(comment) => <text fg={theme().text}>{commentLine(comment)}</text>}
              </For>
            </Show>
          </box>
        );
      case "times":
        return <text fg={theme().textMuted}>{timesText(detail, entry.section)}</text>;
      default:
        return undefined;
    }
  };

  const body = createMemo<JSX.Element>(() => {
    const current = state();
    if (current.kind === "loading") {
      return <text fg={theme().textMuted}>Loading {key()}…</text>;
    }
    if (current.kind === "incompatible") {
      return <text fg={theme().warning}>{current.error}</text>;
    }
    if (current.kind === "error") {
      return (
        <box flexDirection="column" gap={1}>
          <Show when={props.unknown}>
            <text fg={theme().warning}>{key()} is not in this store. Check the task key.</text>
          </Show>
          <text fg={theme().error}>{current.error}</text>
        </box>
      );
    }

    const { detail, views } = current;
    const taskSection = views.sections.find((section) => section.id === "task");
    const holderRows =
      taskSection !== undefined && claimSessionLine(taskSection.items, detail.claim) !== undefined
        ? 1
        : 0;
    const extraRows =
      (mentionLine() === undefined ? 0 : 2) + (excerpt() === undefined ? 0 : 2) + holderRows;
    const plan = planSections(
      views.sections,
      (viewSection, form) => measureSection(detail, viewSection, form, columns()),
      dimensions().height - DIALOG_CHROME_ROWS - extraRows,
    );
    return (
      <box flexDirection="column" gap={1}>
        <For each={plan}>{(entry) => section(detail, views, entry)}</For>
        <Show when={mentionLine()}>
          <text fg={theme().textMuted}>{mentionLine()}</text>
        </Show>
        <Show when={excerpt()}>
          {(value: Accessor<Excerpt>) => (
            <text wrapMode="none" fg={theme().textMuted}>
              <span>last: </span>
              <span>{value().before}</span>
              <span style={{ fg: theme().accent }}>{value().match}</span>
              <span>{value().after}</span>
            </text>
          )}
        </Show>
      </box>
    );
  });

  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2}>
      <box flexDirection="row" width="100%">
        <Show when={history().length > 0}>
          <box
            backgroundColor={backHovered() ? theme().backgroundElement : undefined}
            onMouseOver={() => setBackHovered(true)}
            onMouseOut={() => setBackHovered(false)}
            onMouseUp={back}
          >
            <text fg={theme().accent}>← back</text>
          </box>
        </Show>
        <box flexGrow={1} />
        <box
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={closeHovered() ? theme().backgroundElement : undefined}
          onMouseOver={() => setCloseHovered(true)}
          onMouseOut={() => setCloseHovered(false)}
          onMouseUp={() => props.ctx.ui.dialog.clear()}
        >
          <text fg={theme().textMuted}>[X]</text>
        </box>
      </box>
      {body()}
      <text fg={theme().textMuted}>[esc] to close</text>
    </box>
  );
}

export function openDetail(
  ctx: Ctx,
  key: string,
  unknown: boolean,
  mentions?: ReadonlyMap<string, number>,
  sessionID?: string,
): void {
  log(ctx, "row clicked, opening dialog", { key, unknown });
  ctx.ui.dialog.show(
    () => (
      <Detail ctx={ctx} taskKey={key} unknown={unknown} mentions={mentions} sessionID={sessionID} />
    ),
    () => log(ctx, "dialog closed", { key }),
  );
  ctx.ui.dialog.set({ size: "large" });
}
export function openPicker(
  ctx: Ctx,
  title: string,
  keys: readonly string[],
  map: Map<string, TaskSummary> | undefined,
  includeUnknown: boolean,
  mentions?: ReadonlyMap<string, number>,
  sessionID?: string,
): void {
  const options = pickerOptions(keys, map, includeUnknown);

  if (options.length === 0) {
    ctx.ui.toast.show({
      variant: "warning",
      title: "Zinn",
      message: "nothing to pick: no tasks in the store",
    });
    return;
  }

  log(ctx, "picker opened", { title, options: options.length });

  void ctx.ui.dialog.select({ title, placeholder: "search tasks", options }).then((value) => {
    if (value === undefined) {
      return;
    }
    openDetail(ctx, value, includeUnknown, mentions, sessionID);
  });
}
