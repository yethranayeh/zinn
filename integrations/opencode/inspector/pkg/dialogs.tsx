/** @jsxImportSource @opentui/solid */

import type { BoardWrite } from "./board-write.ts";
import type { ClaimSessionLine, MetaCell } from "./detail.ts";
import type { Ctx, DetailState, Excerpt, Relation, TaskDetail, TaskSummary } from "./types.ts";
import type { ViewSection, Views } from "./views.ts";
import type { ScrollBoxRenderable, TextareaRenderable } from "@opentui/core";
import type { JSX } from "@opentui/solid";
import type { Accessor } from "solid-js";

import { useTerminalDimensions } from "@opentui/solid";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";

import { moveTargets } from "./board-write.ts";
import {
  errorText,
  labelColors,
  loadColumns,
  loadDetail,
  loadKeyMap,
  log,
  writeTask,
} from "./data.ts";
import { descriptionHintSegments } from "./description-hint.ts";
import { detailFooterSegments } from "./detail-hint.ts";
import {
  claimSessionLine,
  claimSessionTarget,
  claimText,
  commentRail,
  commentRows,
  commentTime,
  detailSectionRows,
  LABEL_SEPARATOR,
  META_SEPARATOR,
  metaCells,
  planItems,
  relationRows,
  sectionHasContent,
  textWidth,
  timesText,
  wrappedRows,
} from "./detail.ts";
import { KeycapLine } from "./keycap-view.tsx";
import { pickerOptions } from "./picker.ts";
import { columnTone, taskPriorityCell } from "./presentation.ts";
import { truncate } from "./rows.ts";
import { lastMentionExcerpt, newestIdleID, turnEnded } from "./scan.ts";
import { probeSessions } from "./session.ts";
import { detailActions, runTaskEditFlow } from "./task-edit-flow.ts";
import { columnToneColor, inspectorTheme } from "./theme.ts";
import { loadViews } from "./views.ts";

const LARGE_DIALOG_COLUMNS = 86;
// The dialog's own padding and border plus this content's padding.
const DIALOG_SIDE_COLUMNS = 8;
// A comment's rail column, the gap beside it, and its right padding.
const COMMENT_SIDE_COLUMNS = 3;
// The rows around the content: the dialog's padding, the back and close row, the closing hint, and room above the input frame.
const DIALOG_CHROME_ROWS = 10;
// The task line may wrap onto this many rows before its items give way.
const META_ROWS = 2;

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
        </span>{" "}
        <span
          style={{
            fg: columnToneColor(theme(), columnTone(props.relation.task.columnCategory)),
          }}
        >
          {props.relation.task.column}
        </span>
        {` ${truncate(props.relation.task.title, 40)}`}
        {archived() ? `${META_SEPARATOR}Archived` : ""}
      </text>
    </box>
  );
}

/** Rows each section takes, including the gap before it. */
function sectionRows(detail: TaskDetail, section: ViewSection, columns: number): number {
  if (!sectionHasContent(detail, section)) {
    return 0;
  }
  const block = (rows: number) => rows + 2;
  switch (section.id) {
    case "task":
      return wrappedRows(detail.title, columns) + META_ROWS;
    case "description":
      return block(wrappedRows(detail.description, columns));
    case "relations":
      return block(detail.relations.length);
    case "comments": {
      const width = Math.max(1, columns - COMMENT_SIDE_COLUMNS);
      const rows = detail.comments.reduce((sum, comment) => sum + commentRows(comment, width), 0);
      return block(rows + Math.max(0, detail.comments.length - 1));
    }
    case "times":
      return block(wrappedRows(timesText(detail, section), columns));
    default:
      return 0;
  }
}

function DescriptionEditor(props: {
  ctx: Ctx;
  keyLabel: string;
  initialValue: string;
  onFinish: (value: string | undefined) => void;
}): JSX.Element {
  const theme = () => inspectorTheme(props.ctx);
  let textarea: TextareaRenderable | undefined;
  const submit = () => {
    props.onFinish(textarea?.plainText ?? props.initialValue);
  };
  const cancel = () => {
    props.onFinish(undefined);
  };
  onMount(() => {
    textarea?.focus();
  });
  props.ctx.keymap.layer(() => ({
    mode: "modal",
    priority: 10,
    commands: [
      {
        bind: "return,enter,kpenter,linefeed",
        title: "Insert line",
        group: "Dialog",
        run: () => {
          textarea?.insertText("\n");
        },
      },
      {
        bind: "ctrl+return,meta+return,super+return,ctrl+enter,meta+enter,super+enter,ctrl+s,meta+s,super+s",
        title: "Save description",
        group: "Dialog",
        run: submit,
      },
      {
        bind: "escape",
        title: "Cancel description",
        group: "Dialog",
        run: cancel,
      },
    ],
  }));

  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2} gap={1}>
      <text fg={theme().text}>
        <b>{`Edit description · ${props.keyLabel}`}</b>
      </text>
      <KeycapLine segments={descriptionHintSegments()} color={theme().textMuted} />
      <box width="100%" height={12} borderStyle="single" borderColor={theme().borderSubtle}>
        <textarea
          ref={(element: TextareaRenderable | undefined) => {
            textarea = element;
          }}
          width="100%"
          height="100%"
          focused
          wrapMode="word"
          initialValue={props.initialValue}
          textColor={theme().text}
          backgroundColor={theme().backgroundElement}
          focusedBackgroundColor={theme().backgroundElement}
          focusedTextColor={theme().text}
        />
      </box>
      <box flexDirection="row" gap={2}>
        <box onMouseUp={submit}>
          <text fg={theme().accent}>Save</text>
        </box>
        <box onMouseUp={cancel}>
          <text fg={theme().accent}>Cancel</text>
        </box>
      </box>
    </box>
  );
}

function openDescriptionEditor(
  ctx: Ctx,
  options: { key: string; value: string },
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | undefined) => {
      if (settled) {
        return;
      }
      settled = true;
      ctx.ui.dialog.clear();
      resolve(value);
    };
    ctx.ui.dialog.show(
      () => (
        <DescriptionEditor
          ctx={ctx}
          keyLabel={options.key}
          initialValue={options.value}
          onFinish={finish}
        />
      ),
      () => {
        if (!settled) {
          settled = true;
          resolve(undefined);
        }
      },
    );
    ctx.ui.dialog.set({ size: "large" });
  });
}

function actionRowCount(detail: TaskDetail | undefined): number {
  const visibility = detailActions(detail);
  if (!visibility.edit && !visibility.board) {
    return 0;
  }
  // The Actions heading plus its single row of actions.
  return 2;
}

export function Detail(props: {
  ctx: Ctx;
  taskKey: string;
  unknown: boolean;
  deleted: boolean;
  mentions?: ReadonlyMap<string, number>;
  sessionID?: string;
  backStack?: ReadonlyArray<string>;
  onAfterWrite?: () => void;
}): JSX.Element {
  const theme = () => inspectorTheme(props.ctx);
  const dimensions = useTerminalDimensions();
  const [key, setKey] = createSignal(props.taskKey);
  const [history, setHistory] = createSignal<ReadonlyArray<string>>(props.backStack ?? []);
  const [state, setState] = createSignal<DetailState>({ kind: "loading" });
  const [excerpt, setExcerpt] = createSignal<Excerpt | undefined>();
  const [backHovered, setBackHovered] = createSignal(false);
  const [closeHovered, setCloseHovered] = createSignal(false);
  const [holderHovered, setHolderHovered] = createSignal(false);
  const [editHovered, setEditHovered] = createSignal(false);
  const [moveHovered, setMoveHovered] = createSignal(false);
  const [archiveHovered, setArchiveHovered] = createSignal(false);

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
      if (alive) {
        setState(result);
      }
      log(props.ctx, "detail settled", {
        key: taskKey,
        kind: result.kind,
        ms: Date.now() - started,
        excerpt: untrack(() => excerpt()) !== undefined,
      });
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
  const commentColumns = () => Math.max(1, columns() - COMMENT_SIDE_COLUMNS);
  const bodyRows = () => detailSectionRows(dimensions().height, DIALOG_CHROME_ROWS);
  const scrollPage = () => Math.max(1, bodyRows() - 1);
  let bodyScroll: ScrollBoxRenderable | undefined;

  // Move and archive run through the host dialogs, which replace this detail while
  // they are open. Each handler captures what it needs first and reopens the detail
  // seeded with the captured back stack when the dialogs settle.
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  type WriteCapture = { key: string; title: string; from: string; history: ReadonlyArray<string> };
  const readyDetail = () => {
    const current = state();
    return current.kind === "ready" ? current.detail : undefined;
  };
  const actions = () => detailActions(readyDetail());
  const canWrite = () => actions().board;
  const captureDetail = (): WriteCapture | undefined => {
    const detail = readyDetail();
    if (detail === undefined) {
      return undefined;
    }
    return { key: detail.key, title: detail.title, from: detail.column, history: history() };
  };
  const captureWrite = (): WriteCapture | undefined => {
    if (!canWrite()) {
      return undefined;
    }
    return captureDetail();
  };
  const reopenDetail = (capture: WriteCapture) => {
    log(props.ctx, "detail reopened", { key: capture.key });
    openDetail(
      props.ctx,
      capture.key,
      false,
      false,
      props.mentions,
      props.sessionID,
      capture.history,
      props.onAfterWrite,
    );
  };
  const refreshAfterWrite = async () => {
    if (props.onAfterWrite !== undefined) {
      props.onAfterWrite();
      return;
    }
    if (props.sessionID !== undefined) {
      await loadKeyMap(props.ctx, props.sessionID, true);
    }
  };
  const attemptWrite = async (write: BoardWrite, capture: WriteCapture) => {
    const result = await writeTask(props.ctx, props.sessionID, write);
    log(props.ctx, "detail write settled", {
      key: write.key,
      kind: write.kind,
      result: result.kind,
      ...(result.error === "" ? {} : { error: result.error }),
    });
    await refreshAfterWrite();
    if (result.kind === "failed") {
      await props.ctx.ui.dialog.alert({
        title: `Could not ${write.kind === "move" ? "move" : "archive"} ${capture.key}`,
        message: result.error,
      });
      reopenDetail(capture);
      return;
    }
    props.ctx.ui.toast.show({
      variant: "success",
      title: "Zinn",
      message:
        write.kind === "move" ? `Moved ${capture.key} to ${write.to}.` : `Archived ${capture.key}.`,
      sessionID: props.sessionID,
    });
    reopenDetail(capture);
  };
  let writeBusy = false;
  const startMove = async () => {
    if (writeBusy) {
      return;
    }
    const capture = captureWrite();
    if (capture === undefined) {
      return;
    }
    writeBusy = true;
    try {
      const read = await loadColumns(props.ctx, props.sessionID, capture.key);
      if (disposed) {
        return;
      }
      if (read.kind !== "ready") {
        props.ctx.ui.toast.show({
          variant: "error",
          title: "Zinn",
          message: read.error,
          sessionID: props.sessionID,
        });
        return;
      }
      const targets = moveTargets(
        read.columns.map((name) => ({ name })),
        capture.from,
      );
      if (targets.length === 0) {
        props.ctx.ui.toast.show({
          variant: "warning",
          title: "Zinn",
          message: `${capture.key} has no other column to move to.`,
          sessionID: props.sessionID,
        });
        return;
      }
      log(props.ctx, "detail move picker opened", {
        key: capture.key,
        from: capture.from,
        targets,
      });
      const to = await props.ctx.ui.dialog.select({
        title: `Move ${capture.key} to…`,
        placeholder: "search columns",
        options: targets.map((name) => ({ title: name, value: name })),
      });
      if (to === undefined) {
        reopenDetail(capture);
        return;
      }
      // Picking the destination is the move's confirmation. A move can be undone
      // from this same detail by moving the task back, so it writes at once.
      const write: BoardWrite = { kind: "move", key: capture.key, from: capture.from, to };
      await attemptWrite(write, capture);
    } catch (error) {
      log(props.ctx, "detail move failed", { key: capture.key, error: errorText(error) });
      reopenDetail(capture);
    } finally {
      writeBusy = false;
    }
  };
  const startArchive = async () => {
    if (writeBusy) {
      return;
    }
    const capture = captureWrite();
    if (capture === undefined) {
      return;
    }
    writeBusy = true;
    try {
      const write: BoardWrite = { kind: "archive", key: capture.key };
      log(props.ctx, "detail archive opened", { key: capture.key });
      const confirmed = await props.ctx.ui.dialog.confirm({
        title: `Archive ${capture.key} · ${capture.from}`,
        message: `Archive ${capture.key} "${capture.title}" from ${capture.from}?`,
        label: { confirm: "Archive", cancel: "Cancel" },
      });
      if (!confirmed) {
        reopenDetail(capture);
        return;
      }
      await attemptWrite(write, capture);
    } catch (error) {
      log(props.ctx, "detail archive failed", { key: capture.key, error: errorText(error) });
      reopenDetail(capture);
    } finally {
      writeBusy = false;
    }
  };
  let editBusy = false;
  const startEdit = async () => {
    if (editBusy) {
      return;
    }
    const current = state();
    if (current.kind !== "ready") {
      return;
    }
    const capture = captureDetail();
    if (capture === undefined) {
      return;
    }
    editBusy = true;
    try {
      await runTaskEditFlow({
        key: capture.key,
        detail: current.detail,
        views: current.views,
        host: {
          select: (options) => props.ctx.ui.dialog.select(options),
          prompt: (options) => props.ctx.ui.dialog.prompt(options),
          editDescription: (options) => openDescriptionEditor(props.ctx, options),
          confirm: (options) => props.ctx.ui.dialog.confirm(options),
          alert: (options) => props.ctx.ui.dialog.alert(options),
          write: (write) => writeTask(props.ctx, props.sessionID, write),
          refreshBoard: refreshAfterWrite,
          readDetail: (target) => loadTaskView(target),
          reopenDetail: () => reopenDetail(capture),
          toast: (options) =>
            props.ctx.ui.toast.show({
              ...options,
              sessionID: props.sessionID,
            }),
          log: (message, extra) => log(props.ctx, message, extra),
        },
      });
    } catch (error) {
      log(props.ctx, "detail edit failed", { key: capture.key, error: errorText(error) });
      reopenDetail(capture);
    } finally {
      editBusy = false;
    }
  };
  props.ctx.keymap.layer(() => ({
    mode: "modal",
    commands: [
      { bind: "up", title: "Scroll up", group: "Dialog", run: () => bodyScroll?.scrollBy(-1) },
      { bind: "down", title: "Scroll down", group: "Dialog", run: () => bodyScroll?.scrollBy(1) },
      {
        bind: "pageup",
        title: "Previous page",
        group: "Dialog",
        run: () => bodyScroll?.scrollBy(-scrollPage()),
      },
      {
        bind: "pagedown",
        title: "Next page",
        group: "Dialog",
        run: () => bodyScroll?.scrollBy(scrollPage()),
      },
      {
        bind: "home",
        title: "Scroll to top",
        group: "Dialog",
        run: () => bodyScroll?.scrollTo(0),
      },
      {
        bind: "end",
        title: "Scroll to bottom",
        group: "Dialog",
        run: () => bodyScroll?.scrollTo(Number.POSITIVE_INFINITY),
      },
      {
        bind: "e",
        title: "Edit task…",
        group: "Dialog",
        enabled: () => actions().edit,
        run: () => {
          void startEdit();
        },
      },
      {
        bind: "m",
        title: "Move task…",
        group: "Dialog",
        enabled: () => canWrite(),
        run: () => {
          void startMove();
        },
      },
      {
        bind: "a",
        title: "Archive task",
        group: "Dialog",
        enabled: () => canWrite(),
        run: () => {
          void startArchive();
        },
      },
    ],
  }));
  createEffect(() => {
    key();
    bodyScroll?.scrollTo(0);
  });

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

  const metaLine = (detail: TaskDetail, views: Views) => {
    const priority =
      detail.priority === null ? null : taskPriorityCell(detail.priority, { full: true });
    const claim = claimText(views, detail.claim, detail.claimHolder, sessions(), Date.now());
    const cells = metaCells(detail, views, claim);
    const items = planItems(
      cells,
      (cell: MetaCell) => textWidth(cell.text),
      columns() * META_ROWS,
      META_SEPARATOR.length,
    );
    const cell = (item: MetaCell): JSX.Element => {
      switch (item.role) {
        case "key":
          return <span style={{ fg: theme().text }}>{detail.key}</span>;
        case "priority":
          return <span style={{ fg: priority?.color ?? theme().textMuted }}>{item.text}</span>;
        case "column":
          return (
            <span style={{ fg: columnToneColor(theme(), columnTone(detail.columnCategory)) }}>
              {item.text}
            </span>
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
          return <span>{item.text}</span>;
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

  const heading = (text: string | undefined) => (
    <box flexDirection="row" gap={1} width="100%">
      <text fg={theme().textMuted}>{(text ?? "").toUpperCase()}</text>
      <box
        flexGrow={1}
        height={1}
        borderStyle="single"
        border={["top"]}
        borderColor={theme().borderSubtle}
      />
    </box>
  );

  const relations = (detail: TaskDetail, views: Views, viewSection: ViewSection) => {
    const lines = relationRows(detail, views);
    const wordWidth = Math.max(...lines.map((row) => row.word.length));
    return (
      <box flexDirection="column">
        {heading(viewSection.heading)}
        <For each={lines}>
          {(row) => (
            <RelationLine
              ctx={props.ctx}
              relation={row.relation}
              word={row.word.padEnd(wordWidth)}
              onOpen={open}
            />
          )}
        </For>
      </box>
    );
  };

  const section = (detail: TaskDetail, views: Views, viewSection: ViewSection): JSX.Element => {
    switch (viewSection.id) {
      case "task": {
        const row = holderRow(detail, viewSection);
        return (
          <box flexDirection="column">
            <text fg={theme().text}>
              <b>{detail.title}</b>
            </text>
            {metaLine(detail, views)}
            <Show when={row}>{(value: Accessor<HolderRow>) => holderLine(value())}</Show>
          </box>
        );
      }
      case "description":
        return (
          <box flexDirection="column">
            {heading(viewSection.heading)}
            <text fg={theme().text}>{detail.description}</text>
          </box>
        );
      case "relations":
        return relations(detail, views, viewSection);
      case "comments":
        return (
          <box flexDirection="column">
            {heading(viewSection.heading)}
            <box flexDirection="column" gap={1}>
              <For each={detail.comments}>
                {(comment) => {
                  const time = commentTime(comment);
                  return (
                    <box width="100%" flexDirection="row" gap={1}>
                      <text fg={theme().borderSubtle}>
                        {commentRail(commentRows(comment, commentColumns()))}
                      </text>
                      <box flexDirection="column" flexGrow={1} paddingRight={1}>
                        <text fg={theme().text}>
                          <b>{comment.key}</b>
                          {time === undefined ? (
                            ""
                          ) : (
                            <span style={{ fg: theme().textMuted }}>
                              {`${META_SEPARATOR}${time}`}
                            </span>
                          )}
                        </text>
                        <text fg={theme().text}>{comment.text}</text>
                      </box>
                    </box>
                  );
                }}
              </For>
            </box>
          </box>
        );
      case "times":
        return (
          <box flexDirection="column">
            {heading(viewSection.heading ?? "Times")}
            <text fg={theme().textMuted}>{timesText(detail, viewSection)}</text>
          </box>
        );
      default:
        return undefined;
    }
  };

  const shownSections = createMemo<ReadonlyArray<ViewSection>>(() => {
    const current = state();
    if (current.kind !== "ready") {
      return [];
    }
    return current.views.sections.filter(
      (viewSection) => !viewSection.onRequest && sectionHasContent(current.detail, viewSection),
    );
  });

  const scrolls = createMemo(() => {
    const current = state();
    if (current.kind !== "ready") {
      return false;
    }
    const { detail, views } = current;
    const taskSection = views.sections.find((section) => section.id === "task");
    const holderRows =
      taskSection !== undefined && claimSessionLine(taskSection.items, detail.claim) !== undefined
        ? 1
        : 0;
    const hasContext = mentionLine() !== undefined || excerpt() !== undefined;
    const extraRows =
      (hasContext ? 1 : 0) +
      (mentionLine() === undefined ? 0 : 2) +
      (excerpt() === undefined ? 0 : 2) +
      holderRows +
      actionRowCount(detail);
    const contentRows =
      shownSections().reduce(
        (rows, viewSection) => rows + sectionRows(detail, viewSection, columns()),
        0,
      ) + extraRows;
    return contentRows > bodyRows();
  });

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
          <Show when={props.deleted}>
            <text fg={theme().textMuted}>{key()} was deleted from this store.</text>
          </Show>
          <text fg={theme().error}>{current.error}</text>
        </box>
      );
    }

    const { detail, views } = current;
    return (
      <box flexDirection="column" gap={1}>
        <For each={shownSections()}>{(viewSection) => section(detail, views, viewSection)}</For>
        <Show when={mentionLine() !== undefined || excerpt() !== undefined}>
          <box flexDirection="column" gap={1} width="100%">
            {heading("In this chat")}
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
        </Show>
        <Show when={actions().edit || actions().board}>
          <box flexDirection="column" gap={1} width="100%">
            {heading("Actions")}
            <box flexDirection="row" gap={2} width="100%">
              <Show when={actions().edit}>
                <box
                  flexGrow={1}
                  backgroundColor={editHovered() ? theme().backgroundElement : undefined}
                  onMouseOver={() => setEditHovered(true)}
                  onMouseOut={() => setEditHovered(false)}
                  onMouseUp={() => {
                    void startEdit();
                  }}
                >
                  <text fg={theme().accent}>Edit…</text>
                </box>
              </Show>
              <Show when={actions().board}>
                <box
                  flexGrow={1}
                  backgroundColor={moveHovered() ? theme().backgroundElement : undefined}
                  onMouseOver={() => setMoveHovered(true)}
                  onMouseOut={() => setMoveHovered(false)}
                  onMouseUp={() => {
                    void startMove();
                  }}
                >
                  <text fg={theme().accent}>Move…</text>
                </box>
              </Show>
              <Show when={actions().board}>
                <box
                  flexGrow={1}
                  backgroundColor={archiveHovered() ? theme().backgroundElement : undefined}
                  onMouseOver={() => setArchiveHovered(true)}
                  onMouseOut={() => setArchiveHovered(false)}
                  onMouseUp={() => {
                    void startArchive();
                  }}
                >
                  <text fg={theme().accent}>Archive</text>
                </box>
              </Show>
            </box>
          </box>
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
      <scrollbox
        width="100%"
        maxHeight={bodyRows()}
        contentOptions={{ minHeight: 0 }}
        scrollbarOptions={{ visible: false }}
        ref={(element: ScrollBoxRenderable | undefined) => {
          bodyScroll = element;
        }}
      >
        {body()}
      </scrollbox>
      <KeycapLine
        segments={detailFooterSegments({
          scrolls: scrolls(),
          edit: actions().edit,
          board: actions().board,
        })}
        color={theme().textMuted}
      />
    </box>
  );
}

export function openDetail(
  ctx: Ctx,
  key: string,
  unknown: boolean,
  deleted: boolean,
  mentions?: ReadonlyMap<string, number>,
  sessionID?: string,
  backStack?: ReadonlyArray<string>,
  onAfterWrite?: () => void,
): void {
  log(ctx, "row clicked, opening dialog", { key, unknown, deleted });
  ctx.ui.dialog.show(
    () => (
      <Detail
        ctx={ctx}
        taskKey={key}
        unknown={unknown}
        deleted={deleted}
        mentions={mentions}
        sessionID={sessionID}
        backStack={backStack}
        onAfterWrite={onAfterWrite}
      />
    ),
    () => log(ctx, "dialog closed", { key }),
  );
  ctx.ui.dialog.set({ size: "large" });
}
export function openPicker(
  ctx: Ctx,
  title: string,
  keys: ReadonlyArray<string>,
  map: Map<string, TaskSummary> | undefined,
  includeUnknown: boolean,
  mentions?: ReadonlyMap<string, number>,
  sessionID?: string,
  deletedKeys?: ReadonlySet<string>,
): void {
  const options = pickerOptions(keys, map, includeUnknown, deletedKeys);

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
    const deleted = deletedKeys?.has(value.toUpperCase()) === true;
    openDetail(ctx, value, includeUnknown && !deleted, deleted, mentions, sessionID);
  });
}
