// The Zinn pane. `/zinn-show [KEY | PROJECT] [layout]` opens one task, one board, or the list of boards, and the
// person walks between them inside the pane.
//
// This module and ./mentions.tsx are the only code that calls `$`, hooks `on(...)` or builds elements. What it
// draws comes from lib/pane/layouts.ts and lib/pane/views.ts as plain rows. Lib/ never imports the engine.
//
// Zero tokens: ui.render only, no tool, no prompt section, no session.append. The command answers `{}` (no
// text), because a command's text is read by the model on the next request. The store is read by argv only:
// `zinn task view KEY --json` for a task, `zinn project view KEY --json` plus `zinn task list KEY --json` for a
// board, `zinn project list --json` for the list of boards. The pane writes only on a press on a task's page:
// `zinn task move` and `zinn task archive`, recorded as the person's own (lib/pane/person.ts).
//
// One read per question: a key from a selection is judged by the `task view` that would load it anyway.

import type { Claim, ClaimCtx } from "../lib/claims";
import type { Config, EnvReads } from "../lib/pane/config";
import type { Item, ItemTarget, Row } from "../lib/pane/layouts";
import type {
  BoardEntry,
  Entry,
  PaneView,
  ProjectsEntry,
  Tab,
  TaskAction,
  TaskEntry,
} from "../lib/pane/model";
import type { Layout } from "../lib/pane/resolve";
import type { Span } from "../lib/pane/style";
import type { TaskView } from "../lib/pane/task";
import type { ZinnTaskPaneView } from "../types/index";
import type {
  EngineInterface,
  On,
  PluginOptions,
  SessionStartInput,
  RenderElement,
} from "claude-code";

import { atom, read, update } from "claude-code";

import { parseBoard, parseProject, parseProjects } from "../lib/pane/board";
import { parseConfig } from "../lib/pane/config";
import { commentWord, digit, layoutRows } from "../lib/pane/layouts";
import {
  back,
  EMPTY,
  endAction,
  entryName,
  loadingBoard,
  loadingProjects,
  loadingTask,
  onTop,
  PROJECTS_KEY,
  push,
  settle,
  TABS,
} from "../lib/pane/model";
import { PERSON_ENV } from "../lib/pane/person";
import { LAYOUTS, parseArgs, resolveTarget } from "../lib/pane/resolve";
import { resumeArgv, resumeNotice, RESUME_TIMEOUT_MS } from "../lib/pane/resume";
import { bold, dim, sp } from "../lib/pane/style";
import { failureOf, parseTask, projectOf } from "../lib/pane/task";
import {
  boardIsCut,
  boardRows,
  commentRows,
  descriptionRows,
  projectRows,
} from "../lib/pane/views";
import { zinnEnv } from "./client";
import { sessionDatabase } from "./database";
import { unusableText, viewsFor, viewsNow } from "./views";

// The state contract (types/index.d.ts) and the shape lib/pane/model.ts builds must be the same type.
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const CONTRACT_MATCHES: Equal<PaneView, ZinnTaskPaneView> = true;
void CONTRACT_MATCHES;

type Dollar = EngineInterface;
const PANE = "zinn-show";
const COMMAND = "zinn-show";
/** Bump when an entry's fields change: a session that reloads the plugin then reads an older value as empty. */
const VIEW_SHAPE = "view-6";
const view = atom({ plugin: "zinn", key: "view" } as const, EMPTY, { shape: VIEW_SHAPE });
/** Rows asked of the inline seat per layout (a request. The dock ignores it). */
const ROWS_WANTED: Record<Layout, number> = { card: 8, sectioned: 23, table: 11 };
/** Columns asked of the dock (a request. The inline seat ignores it, and a width the person dragged wins). */
const COLUMNS_WANTED: Record<Layout, number> = { card: 56, sectioned: 72, table: 80 };
const BOARD_SEAT = { rows: 24, columns: 100 } as const;
const PROJECTS_SEAT = { rows: 20, columns: 80 } as const;
/** Every key some page of the pane takes. */
const PANE_KEYS = "123456789abcdmnopqrtvy";

let cfg: Config = parseConfig({}, {});
/** Tells the transcript part that a task changed. register.tsx passes it, since mentions.tsx imports this module. */
let taskChanged: (key: string) => void = () => undefined;
const errText = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).slice(0, 160);

type Ran = { ok: true; stdout: string } | { ok: false; code: string | null; error: string };

/**
 * One `zinn` run by argv. Never throws: a failure is a value with the envelope's `code` and one line.
 * `env` is set over what every run of the pane gets.
 */
async function zinn(
  $: Dollar,
  argv: Array<string>,
  env: Record<string, string> = {},
): Promise<Ran> {
  try {
    const r = await $.process.run(["zinn", ...argv], {
      timeoutMs: 5000,
      env: { ...(await zinnEnv($, "pane")), ...env },
    });
    if (r.exitCode !== 0 || r.isStdoutTruncated) {
      const f = failureOf(r);
      return { ok: false, code: f.code, error: f.reason };
    }
    return { ok: true, stdout: r.stdout };
  } catch (err) {
    return { ok: false, code: null, error: `zinn did not run: ${errText(err)}` };
  }
}

/**
 * This session's id and the time, so a claim is drawn as this session's or another's, live or expired. Read only
 * when one of `claims` is set: a page without a claim costs no call.
 */
async function claimCtx(
  $: Dollar,
  claims: ReadonlyArray<Claim | null>,
): Promise<ClaimCtx | undefined> {
  if (claims.every((c) => c === null)) {
    return undefined;
  }
  const [me, now] = await Promise.all([$.session.id().catch(() => null), $.clock.now()]);
  return { me, now };
}

type Loaded<E> = { entry: E; code: string | null };

async function loadTask($: Dollar, key: string): Promise<Loaded<TaskEntry>> {
  const r = await zinn($, ["task", "view", key, "--json"]);
  if (!r.ok) {
    return { entry: { ...loadingTask(key), state: "failed", error: r.error }, code: r.code };
  }
  try {
    return {
      entry: { ...loadingTask(key), state: "ready", task: parseTask(r.stdout) },
      code: null,
    };
  } catch (err) {
    return {
      entry: { ...loadingTask(key), state: "failed", error: `bad JSON: ${errText(err)}` },
      code: null,
    };
  }
}

/** A board is two reads, side by side: the project (its columns, in order) and its active tasks. */
async function loadBoard($: Dollar, project: string): Promise<Loaded<BoardEntry>> {
  const [p, t] = await Promise.all([
    zinn($, ["project", "view", project, "--json"]),
    zinn($, ["task", "list", project, "--json"]),
  ]);
  let bad: Extract<Ran, { ok: false }> | null = null;
  if (!p.ok) {
    bad = p;
  } else if (!t.ok) {
    bad = t;
  }
  if (bad !== null) {
    return {
      entry: { ...loadingBoard(project), state: "failed", error: bad.error },
      code: bad.code,
    };
  }
  try {
    return {
      entry: {
        ...loadingBoard(project),
        state: "ready",
        board: parseBoard((p as { stdout: string }).stdout, (t as { stdout: string }).stdout),
      },
      code: null,
    };
  } catch (err) {
    return {
      entry: { ...loadingBoard(project), state: "failed", error: `bad JSON: ${errText(err)}` },
      code: null,
    };
  }
}

async function loadProjects($: Dollar): Promise<Loaded<ProjectsEntry>> {
  const r = await zinn($, ["project", "list", "--json"]);
  if (!r.ok) {
    return { entry: { ...loadingProjects(), state: "failed", error: r.error }, code: r.code };
  }
  try {
    return {
      entry: { ...loadingProjects(), state: "ready", projects: parseProjects(r.stdout) },
      code: null,
    };
  } catch (err) {
    return {
      entry: { ...loadingProjects(), state: "failed", error: `bad JSON: ${errText(err)}` },
      code: null,
    };
  }
}

function load($: Dollar, e: { kind: Entry["kind"]; key: string }): Promise<Loaded<Entry>> {
  if (e.kind === "task") {
    return loadTask($, e.key);
  }
  if (e.kind === "board") {
    return loadBoard($, e.key);
  }
  return loadProjects($);
}

/**
 * A press on the claim holder's session: Rex opens it. Silent when it opened, else a toast with the reason.
 * Never throws. Zero tokens: nothing is written to the model's context.
 */
async function resume($: Dollar, task: string, session: string): Promise<void> {
  let notice: string | null;
  try {
    notice = resumeNotice(
      task,
      session,
      await $.process.run(resumeArgv(task, session, sessionDatabase()), {
        timeoutMs: RESUME_TIMEOUT_MS,
      }),
    );
  } catch (err) {
    notice = `rex did not run: ${errText(err)}`;
  }
  if (notice !== null) {
    $.ui.toast(`zinn-show: ${notice}`);
  }
}

/** Whether the holder's session can be pressed: Claude Code runs inside Rex, and the surface is not the desktop app's. */
async function canResume($: Dollar, surface: string): Promise<boolean> {
  const rexServer = await $.env.get("REX_SERVER").catch(() => undefined);
  return surface !== "desktop" && rexServer !== undefined && rexServer !== "";
}

/** A press inside the pane: the entry goes on the stack as loading, then settles with the CLI's answer. Never throws. */
async function open($: Dollar, target: { kind: Entry["kind"]; key: string }): Promise<void> {
  let loading: Entry;
  if (target.kind === "task") {
    loading = loadingTask(target.key);
  } else if (target.kind === "board") {
    loading = loadingBoard(target.key);
  } else {
    loading = loadingProjects();
  }
  await update($, view, (v) => push(v, loading));
  const { entry } = await load($, target);
  await update($, view, (v) => settle(v, entry));
}

/** `r`: reads the top entry again. A failed read keeps what is drawn and says why in a toast. */
async function refresh($: Dollar): Promise<void> {
  const cur = await read($, view);
  const top = cur.stack[cur.stack.length - 1];
  if (top === undefined) {
    return;
  }
  const { entry } = await load($, top);
  if (entry.state === "failed") {
    $.ui.toast(notReadText(entry));
    return;
  }
  // A move or an archive begun while this read ran goes on: it reads the task again itself.
  let isBusy = false;
  await update($, view, (v) => {
    isBusy = v.stack.some((x) => x.kind === "task" && x.key === entry.key && x.action !== null);
    return isBusy ? v : settle(v, entry);
  });
  if (!isBusy) {
    $.ui.toast(`zinn-show: ${entryName(top)} re-read`);
  }
}

const notReadText = (e: Entry): string =>
  `zinn-show: ${entryName(e)} not re-read: ${e.error ?? "not available"}`;

/**
 * Takes the open task's page from one action to the next, and answers the task it shows. Null when the page is not
 * at `from`: `update` runs the change again when another press landed first, so of two presses one gets the task.
 */
async function step(
  $: Dollar,
  key: string,
  from: TaskAction["kind"] | null,
  action: TaskAction | null,
): Promise<TaskView | null> {
  let task: TaskView | null = null;
  await update($, view, (v) => {
    task = null;
    return onTop(v, (t) => {
      if (t.kind !== "task" || t.key !== key || (t.action?.kind ?? null) !== from) {
        return t;
      }
      task = t.task;
      return { ...t, action };
    });
  });
  return task;
}

/** `m`: the page becomes the list of columns, read now. A failed read is a toast and the task's page again. */
async function chooseColumn($: Dollar, key: string): Promise<void> {
  if ((await step($, key, null, { kind: "move", columns: null })) === null) {
    return;
  }
  const project = projectOf(key);
  const r = await zinn($, ["project", "view", project, "--json"]);
  let columns: Array<string> | null = null;
  let error = r.ok ? "" : r.error;
  if (r.ok) {
    try {
      columns = parseProject(r.stdout).columns.map((c) => c.name);
    } catch (err) {
      error = `bad JSON: ${errText(err)}`;
    }
  }
  const open = await step($, key, "move", columns === null ? null : { kind: "move", columns });
  if (columns === null && open !== null) {
    $.ui.toast(`zinn-show: columns of ${project} not read: ${error}`);
  }
}

/** A press on a column. It passes the column the page showed, so the CLI refuses when the task has moved since. */
async function move($: Dollar, key: string, column: string): Promise<void> {
  const task = await step($, key, "move", { kind: "writing", label: `Moving to ${column}…` });
  if (task !== null) {
    await writeTask($, key, {
      argv: ["task", "move", key, column, "--from", task.column, "--json"],
      done: `${key} moved to ${column}`,
      refused: `${key} not moved`,
    });
  }
}

/** `y`: archives the task the page asked about. */
async function archive($: Dollar, key: string): Promise<void> {
  const task = await step($, key, "archive", { kind: "writing", label: `Archiving ${key}…` });
  if (task !== null) {
    await writeTask($, key, {
      argv: ["task", "archive", key, "--json"],
      done: `${key} archived`,
      refused: `${key} not archived`,
    });
  }
}

/**
 * Runs one write as the person and says in a toast how it went. The task is read again either way. After a write
 * the CLI took, so are its board, when that is open behind it, and the key map. Never throws.
 */
async function writeTask(
  $: Dollar,
  key: string,
  w: { argv: Array<string>; done: string; refused: string },
): Promise<void> {
  const r = await zinn($, w.argv, PERSON_ENV);
  $.ui.toast(r.ok ? w.done : `zinn-show: ${w.refused}: ${r.error}`);
  const reads: Array<Promise<Loaded<Entry>>> = [loadTask($, key)];
  if (r.ok) {
    taskChanged(key);
    const { stack } = await read($, view);
    if (stack.some((x) => x.kind === "board" && x.key === projectOf(key))) {
      reads.push(loadBoard($, projectOf(key)));
    }
  }
  for (const { entry } of await Promise.all(reads)) {
    if (entry.state === "failed") {
      $.ui.toast(notReadText(entry));
      await update($, view, (v) => endAction(v, entry.key));
    } else {
      await update($, view, (v) => settle(v, entry));
    }
  }
}

async function readEnv($: Dollar): Promise<EnvReads> {
  const none = (): undefined => undefined;
  return { layout: await $.env.get("ZINN_TASK_PANE_LAYOUT").catch(none) };
}

/** `/zinn-show <rawArgs>`: a toast for a problem, the pane for success. */
async function showCommand($: Dollar, rawArgs: string): Promise<void> {
  if (!cfg.enabled) {
    $.ui.toast("the zinn pane is off (option pane = false)");
    return;
  }
  const args = parseArgs(rawArgs);
  const named = args.key !== null || args.project !== null || args.bad !== null;
  const selected = named ? undefined : (await $.ui.selection().catch(() => undefined))?.text;
  const now = await read($, view);
  // `/zinn-show table` with the pane open and nothing else named or selected: only the layout changes.
  if (!named && args.layout !== null && (selected ?? "").trim() === "" && now.stack.length > 0) {
    await update($, view, (v) => ({ ...v, layout: args.layout }));
    return;
  }
  const target = resolveTarget({ args, selection: selected });
  if (target.kind === "none") {
    $.ui.toast(target.message);
    return;
  }
  // A task and a board are drawn from the CLI's task view description. Without a usable one, the toast says which
  // side to update.
  if (target.kind === "task" || target.kind === "board") {
    const views = await viewsFor($);
    if (views.state !== "ready") {
      $.ui.toast(`zinn-show: ${unusableText(views)}`);
      return;
    }
  }
  // Something that cannot be loaded is a toast, not a pane with an error in it. So the entry is loaded before
  // the pane opens. A press inside the pane (`open` above) still settles in place, because a relation or a
  // board row names a real task.
  let entry: Entry;
  if (target.kind === "task") {
    // A selection may hold several key-shaped words (SHA-256, then ABC-8): the first one the store has wins.
    // Only "no such task" moves on to the next word; any other failure is the store's and ends the search.
    let found: TaskEntry | null = null;
    let failed: Loaded<TaskEntry> | null = null;
    for (const key of target.keys) {
      const got = await loadTask($, key);
      if (got.entry.state === "ready") {
        found = got.entry;
        break;
      }
      failed = failed ?? got;
      if (got.code !== "not_found") {
        failed = got;
        break;
      }
    }
    if (found === null) {
      const f = failed!;
      $.ui.toast(
        target.from === "selection" && f.code === "not_found"
          ? `zinn-show: ${target.keys[0]} is not a task in the store`
          : `zinn-show: ${f.entry.key}: ${f.entry.error ?? "not available"}`,
      );
      return;
    }
    entry = found;
  } else {
    const got =
      target.kind === "board" ? await loadBoard($, target.project) : await loadProjects($);
    if (got.entry.state === "failed") {
      $.ui.toast(`zinn-show: ${entryName(got.entry)}: ${got.entry.error ?? "not available"}`);
      return;
    }
    entry = got.entry;
  }
  if (args.layout !== null) {
    await update($, view, (v) => ({ ...v, layout: args.layout }));
  }
  const layout = args.layout ?? now.layout ?? cfg.layout;
  await update($, view, (v) => push(v, entry));
  let seat: { rows: number; columns: number } = PROJECTS_SEAT;
  if (entry.kind === "task") {
    seat = { rows: ROWS_WANTED[layout], columns: COLUMNS_WANTED[layout] };
  } else if (entry.kind === "board") {
    seat = BOARD_SEAT;
  }
  const opened = await $.ui.open({
    id: PANE,
    title: entryName(entry),
    focus: true,
    rows: seat.rows,
    columns: seat.columns,
  });
  if (!opened.isPlaced) {
    $.ui.toast(`zinn-show: pane waits undrawn (${opened.reason})`);
  }
}

/** Opens the pane on one task, as `/zinn-show KEY` does. The legend's key press uses it. */
export async function showKey($: Dollar, key: string): Promise<void> {
  await showCommand($, key);
}

export const registerPane = (on: On, _options: PluginOptions): void => {
  // The answer carries no text: a toast for a problem, the pane for success.
  on("command.run", { command: COMMAND }, async ($, e) => {
    await showCommand($, e.args);
    return {};
  }).catch(($, _e, _next) => {
    $.ui.toast("zinn-show: /zinn-show failed");
    return {};
  });

  // No Esc. The engine takes Escape to hand the keys back, so a pane that used Esc to step back left the next Esc
  // to the composer, where it interrupts a running turn. Back is `b`, close is `q` (the buttons in the footer), and
  // `closeOnEscape` is not set. Any close that does arrive (the close mark, `q`) resets the view.
  on("ui.close", { id: PANE }, async ($, e, next) => {
    await update($, view, (v) => ({ ...EMPTY, layout: v.layout }));
    return next(e);
  }).catch(($, e, next) => next(e)); // a failing hook never traps the pane: the close goes through

  on("ui.render", { component: "Pane", requestId: PANE }, async ($, e) => {
    const { Box, Text: Txt, Button, Markdown } = $.ui.resolve(e);
    const T = (s: Span, k: number) =>
      Object.keys(s.style).length === 0 ? (
        s.s
      ) : (
        <Txt key={String(k)} {...s.style}>
          {s.s}
        </Txt>
      );
    const v = await read($, view);
    const top = v.stack[v.stack.length - 1];
    const width = e.props.bodyColumns;
    const layout: Layout = v.layout ?? cfg.layout;
    const line = (spans: ReadonlyArray<Span>, wrap: "wrap" | "truncate" = "wrap") => (
      <Txt wrap={wrap}>{spans.map(T)}</Txt>
    );
    // A minimized pane on the desktop app: one line that reads at a glance, no buttons (clicks may not reach it).
    if (e.props.placement === "widget") {
      return <Txt wrap="truncate">{top === undefined ? "Zinn" : `Zinn · ${entryName(top)}`}</Txt>;
    }
    const go = (t: ItemTarget) => () => {
      void open($, t);
    };
    // The engine draws a Button's own hotkey as `m: move`. The pane draws `[m] move` instead: the Button that
    // shows has no hotkey, and a twin in a Box that is not displayed takes the key with the same press.
    const twins: Array<RenderElement> = [];
    const taken = new Set<string>();
    const twin = (key: string, onPress: () => void): void => {
      taken.add(key);
      twins.push(
        <Button key={`hotkey:${key}`} plain hotkey={key} onPress={onPress}>
          {key}
        </Button>,
      );
    };
    /** A pressable label with its key as a keycap. A null key draws the label alone. */
    const keycap = (
      id: string,
      key: string | null,
      label: ReadonlyArray<Span>,
      onPress: () => void,
      isDim = false,
    ): RenderElement => {
      if (key !== null) {
        twin(key, onPress);
      }
      const spans = key === null ? label : [dim("["), sp(key), dim("] "), ...label];
      return (
        <Button key={id} plain dimColor={isDim} onPress={onPress}>
          {spans.map((s, i) => T(isDim ? sp(s.s, { ...s.style, dimColor: true }) : s, i))}
        </Button>
      );
    };
    const item = (i: Item) =>
      keycap(`open:${i.target.key}`, i.n > 0 ? String(i.n) : null, i.spans, go(i.target));
    const draw = (rows: ReadonlyArray<Row>): Array<RenderElement> =>
      rows.map((r, i) => {
        if (r.kind === "blank") {
          return <Txt key={`b${i}`}> </Txt>;
        }
        if (r.kind === "md") {
          return (
            <Box key={`m${i}`}>
              <Markdown text={r.text} />
            </Box>
          );
        }
        if (r.kind === "line") {
          return <Box key={`l${i}`}>{line(r.spans, r.wrap === true ? "wrap" : "truncate")}</Box>;
        }
        if (r.kind === "rels") {
          return (
            <Box key={`r${i}`} flexDirection="row" flexWrap="wrap" columnGap={2}>
              {r.lead === undefined ? null : <Txt wrap="truncate">{r.lead.map(T)}</Txt>}
              {r.items.map(item)}
            </Box>
          );
        }
        if (r.kind === "resume") {
          return (
            <Box key={`s${i}`} flexDirection="row">
              <Box flexShrink={0}>
                <Txt wrap="truncate">{r.lead.map(T)}</Txt>
              </Box>
              <Button
                key={`resume:${r.session}`}
                plain
                onPress={() => {
                  void resume($, r.task, r.session);
                }}
              >
                {r.spans.map(T)}
              </Button>
            </Box>
          );
        }
        return (
          <Box key={`e${i}`} flexDirection="row">
            <Box flexShrink={0}>
              <Txt wrap="truncate">{r.lead.map(T)}</Txt>
            </Box>
            {item(r.item)}
          </Box>
        );
      });
    const failedLine = (x: Entry) => [
      line([
        sp("✗ ", { color: "error", bold: true }),
        sp(entryName(x), { bold: true }),
        sp(`  ${x.error ?? "not available"}`, { dimColor: true }),
      ]),
    ];
    // The overview and the board are drawn from the CLI's task view description (hooks/views.ts).
    const views = viewsNow();
    const viewsLine = () => [
      line([sp("✗ ", { color: "error", bold: true }), sp(unusableText(views), { dimColor: true })]),
    ];
    const blank = () => <Txt> </Txt>;
    /** What a task's page draws while the person moves or archives the task. */
    const actionBody = (task: TaskView, action: TaskAction): Array<RenderElement> => {
      const head = [
        line([bold(`${task.key} | ${task.column} | ${task.title}`)], "truncate"),
        blank(),
      ];
      if (action.kind === "writing") {
        return [...head, line([sp(action.label)])];
      }
      if (action.kind === "archive") {
        return [...head, line([sp(`Archive ${task.key} from ${task.column}?`)])];
      }
      if (action.columns === null) {
        return [...head, line([dim("loading columns…")])];
      }
      const others = action.columns.filter((column) => column !== task.column);
      return [
        ...head,
        line([sp(others.length === 0 ? "No other column to move to" : "Move to")]),
        ...others.map((column, i) => {
          const n = digit(i);
          return (
            <Box key={`column:${i}`} flexDirection="row">
              {n === 0 ? <Txt>{"    "}</Txt> : null}
              {keycap(`move:${column}`, n === 0 ? null : String(n), [sp(column)], () => {
                void move($, task.key, column);
              })}
            </Box>
          );
        }),
      ];
    };
    let body: Array<RenderElement>;
    if (top === undefined) {
      body = [
        line([
          sp("nothing opened: /zinn-show KEY, /zinn-show PROJECT, or /zinn-show for the boards", {
            dimColor: true,
          }),
        ]),
      ];
    } else if (top.state === "loading") {
      body = [line([sp(`loading ${entryName(top)}…`, { dimColor: true })])];
    } else if (top.kind === "task") {
      if (top.state === "failed" || top.task === null) {
        body = failedLine(top);
      } else if (top.action !== null) {
        body = actionBody(top.task, top.action);
      } else if (top.tab === "description") {
        body = draw(descriptionRows(top.task, { width }));
      } else if (top.tab === "comments") {
        body = draw(commentRows(top.task, { width }));
      } else if (views.state === "ready") {
        body = draw(
          layoutRows(layout, top.task, {
            width,
            views: views.views,
            claims: await claimCtx($, [top.task.claim]),
            canResume: await canResume($, e.surface),
          }),
        );
      } else {
        body = viewsLine();
      }
    } else if (top.kind === "board") {
      if (top.state === "failed" || top.board === null) {
        body = failedLine(top);
      } else if (views.state === "ready") {
        body = draw(
          boardRows(top.board, {
            width,
            showAll: top.showAll,
            views: views.views,
            claims: await claimCtx(
              $,
              top.board.columns.flatMap((c) => c.tasks.map((t) => t.claim)),
            ),
          }),
        );
      } else {
        body = viewsLine();
      }
    } else {
      body =
        top.state === "failed" || top.projects === null
          ? failedLine(top)
          : draw(projectRows(top.projects, { width }));
    }

    // ---- the footer: chrome, the keys always written out ------------------------------------------------
    // One letter has one meaning on every page. Letters, not Esc (see the ui.close hook).
    const isDim = !e.props.isFocused && e.surface !== "mobile"; // the mobile apps have no keyboard to give
    const choice = (
      id: string,
      key: string,
      label: string,
      onPress: () => void,
      isCurrent = false,
    ): RenderElement => keycap(id, key, [isCurrent ? bold(label) : sp(label)], onPress, isDim);
    const row = (id: string, choices: ReadonlyArray<RenderElement>): RenderElement => (
      <Box key={id} flexDirection="row" flexWrap="wrap" columnGap={2}>
        {choices}
      </Box>
    );
    const close = () =>
      choice("nav:close", "q", "close", () => {
        void $.ui.close({ id: PANE });
      });
    const task = top?.kind === "task" && top.state === "ready" ? top.task : null;
    const action = top?.kind === "task" && task !== null ? top.action : null;
    const footer: Array<RenderElement> = [];
    if (task !== null && action !== null) {
      const cancel = () => {
        void step($, task.key, action.kind, null);
      };
      if (action.kind === "move") {
        footer.push(row("hint", [choice("nav:cancel", "b", "cancel", cancel)]));
      } else if (action.kind === "archive") {
        const confirm = () => {
          void archive($, task.key);
        };
        twin("b", cancel); // the key that cancels the move list cancels here too
        footer.push(
          row("hint", [
            choice("archive:yes", "y", "archive", confirm),
            choice("nav:cancel", "n", "cancel", cancel),
          ]),
        );
      } else {
        footer.push(row("hint", [close()]));
      }
      // The engine types a key no Button takes into the prompt, and the pane loses the keyboard. So a key pressed
      // twice, or before the columns are read, does nothing here.
      for (const key of PANE_KEYS) {
        if (!taken.has(key)) {
          twins.push(
            <Button key={`idle:${key}`} plain hotkey={key} onPress={() => undefined}>
              {key}
            </Button>,
          );
        }
      }
    } else {
      if (top?.kind === "task" && task !== null) {
        const count = task.commentCount;
        const label: Record<Tab, string> = {
          overview: "overview",
          description: "description",
          comments: count === 0 ? "comments" : commentWord(count),
        };
        const hot: Record<Tab, string> = { overview: "o", description: "d", comments: "c" };
        const pages = TABS.map((tab) =>
          choice(
            `tab:${tab}`,
            hot[tab],
            label[tab],
            () => {
              void update($, view, (x) => onTop(x, (t) => (t.kind === "task" ? { ...t, tab } : t)));
            },
            tab === top.tab,
          ),
        );
        // The layout belongs to the overview: the other two pages have one form.
        if (top.tab === "overview") {
          pages.push(
            choice("layout", "v", `layout: ${layout}`, () => {
              void update($, view, (x) => {
                const at = LAYOUTS.indexOf(x.layout ?? cfg.layout);
                return { ...x, layout: LAYOUTS[(at + 1) % LAYOUTS.length]! };
              });
            }),
          );
        }
        footer.push(row("tabs", pages));
      }
      const nav: Array<RenderElement> = [];
      if (task !== null && task.status !== "Archived") {
        nav.push(
          choice("task:move", "m", "move", () => {
            void chooseColumn($, task.key);
          }),
          choice("task:archive", "a", "archive", () => {
            void step($, task.key, null, { kind: "archive" });
          }),
        );
      }
      if (top?.kind === "board" && top.board !== null && boardIsCut(top.board)) {
        nav.push(
          choice("nav:all", "t", top.showAll ? "fewer" : "all tasks", () => {
            void update($, view, (x) =>
              onTop(x, (t) => (t.kind === "board" ? { ...t, showAll: !t.showAll } : t)),
            );
          }),
        );
      }
      // Up one level, when that level is not already the entry underneath: a task's board, a board's list.
      const depth = v.stack.length;
      const under = v.stack[depth - 2];
      if (top?.kind === "task") {
        const project = projectOf(top.key);
        if (!(under?.kind === "board" && under.key === project)) {
          nav.push(
            choice("nav:board", "p", `${project} board`, go({ kind: "board", key: project })),
          );
        }
      }
      if (top?.kind === "board" && under?.kind !== "projects") {
        nav.push(
          choice("nav:boards", "p", "all boards", () => {
            void open($, { kind: "projects", key: PROJECTS_KEY });
          }),
        );
      }
      // Back one entry, and close when nothing is behind.
      const goBack = () => {
        void read($, view).then(async (cur) => {
          const prev = back(cur);
          if (prev === null) {
            await $.ui.close({ id: PANE });
          } else {
            await update($, view, () => prev);
          }
        });
      };
      const backLabel =
        under === undefined
          ? "back (closes)"
          : `back to ${entryName(under)}${depth > 2 ? ` (${depth - 1} behind)` : ""}`;
      nav.push(choice("nav:back", "b", backLabel, goBack));
      if (top !== undefined && top.state !== "loading") {
        nav.push(
          choice("nav:refresh", "r", "refresh", () => {
            void refresh($);
          }),
        );
      }
      nav.push(close());
      footer.push(row("hint", nav));
    }
    if (isDim) {
      footer.push(line([dim("click here or ctrl+x tab to use keys")]));
    }
    return (
      <Box flexDirection="column">
        {body}
        {blank()}
        {footer}
        <Box key="hotkeys" display="none">
          {twins}
        </Box>
      </Box>
    );
  });
};

/** The part's `session.start`, which register.tsx runs. */
export async function startPane(
  options: PluginOptions,
  $: Dollar,
  _e: SessionStartInput,
  onTaskChanged: (key: string) => void,
): Promise<void> {
  taskChanged = onTaskChanged;
  cfg = parseConfig(options, await readEnv($));
  if (cfg.enabled) {
    try {
      // `immediate` lets a press inside the pane run mid-turn. A command typed mid-turn still waits for idle.
      await $.command.register({
        name: COMMAND,
        description:
          "Zinn pane: /zinn-show KEY a task, /zinn-show PROJECT its board, /zinn-show alone the selection or the list of boards",
        argumentHint: "[KEY | PROJECT] [layout]",
        immediate: true,
      });
    } catch (err) {
      $.ui.log(`zinn: command refused: ${errText(err)}`);
    }
  }
}
