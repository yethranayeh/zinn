// What the pane keeps in $.state (key `view`): a stack of what was opened, the top one drawn. An entry is one
// task, one board, or the list of boards, so `b` steps back along the way the person came:
// boards > ABC > ABC-8 > ABC-6. Pure. types/index.d.ts declares the same shape for the engine.
import type { BoardColumn, BoardView, ProjectRow } from "./board";
import type { TaskView } from "./task";

import { isProjectKey, isTaskKey } from "./resolve";

export type LoadState = "loading" | "ready" | "failed";

/** What the person is doing on a task's page. A page with an action draws that action in place of the task. */
export type TaskAction =
  /** Picking the column to move to. `columns` is the board's, in order, null while they are read. */
  | { kind: "move"; columns: Array<Omit<BoardColumn, "tasks">> | null }
  /** Asked to confirm the archive. */
  | { kind: "archive" }
  /** The write runs. `label` says which. */
  | { kind: "writing"; label: string };

export type TaskEntry = {
  kind: "task";
  key: string;
  state: LoadState;
  task: TaskView | null;
  /** One short line when state is failed. */
  error: string | null;
  /** Null while the task is only read. */
  action: TaskAction | null;
};

export type BoardEntry = {
  kind: "board";
  /** The project key. */
  key: string;
  state: LoadState;
  board: BoardView | null;
  error: string | null;
  /** False: the first and the last column are cut to a few rows. True: every task. */
  showAll: boolean;
};

export type ProjectsEntry = {
  kind: "projects";
  /** Always PROJECTS_KEY: there is one list. */
  key: string;
  state: LoadState;
  projects: Array<ProjectRow> | null;
  error: string | null;
};

export type Entry = TaskEntry | BoardEntry | ProjectsEntry;

export type PaneView = { stack: Array<Entry> };

export const EMPTY: PaneView = { stack: [] };
export const MAX_STACK = 12;
export const PROJECTS_KEY = "*";

export const loadingTask = (key: string): TaskEntry => ({
  kind: "task",
  key,
  state: "loading",
  task: null,
  error: null,
  action: null,
});
export const loadingBoard = (key: string): BoardEntry => ({
  kind: "board",
  key,
  state: "loading",
  board: null,
  error: null,
  showAll: false,
});
export const loadingProjects = (): ProjectsEntry => ({
  kind: "projects",
  key: PROJECTS_KEY,
  state: "loading",
  projects: null,
  error: null,
});

const same = (a: Entry, b: Entry): boolean => a.kind === b.kind && a.key === b.key;

/** Push (a new entry on top. The same one as the top is replaced, not stacked), capped. */
export function push(v: PaneView, e: Entry): PaneView {
  const top = v.stack[v.stack.length - 1];
  const base = top !== undefined && same(top, e) ? v.stack.slice(0, -1) : v.stack;
  return { ...v, stack: [...base, e].slice(-MAX_STACK) };
}

/**
 * Replace the entry of the same kind and key (the load's answer), wherever it is in the stack. A board keeps the
 * person's choice to show all of it. An action is over.
 */
export function settle(v: PaneView, e: Entry): PaneView {
  return {
    ...v,
    stack: v.stack.map((x) => {
      if (!same(x, e)) {
        return x;
      }
      if (x.kind === "board" && e.kind === "board") {
        return { ...e, showAll: x.showAll };
      }
      return e;
    }),
  };
}

/** Changes the top entry in place (show all, an action). Another kind of top is left alone. */
export function onTop(v: PaneView, change: (top: Entry) => Entry): PaneView {
  const top = v.stack[v.stack.length - 1];
  return top === undefined ? v : { ...v, stack: [...v.stack.slice(0, -1), change(top)] };
}

/** Ends what the person is doing on a task's page, wherever the task is in the stack. */
export function endAction(v: PaneView, key: string): PaneView {
  return {
    ...v,
    stack: v.stack.map((x) => (x.kind === "task" && x.key === key ? { ...x, action: null } : x)),
  };
}

/** The same pages with every column list, archive question and running write taken off. */
export function withoutActions(v: PaneView): PaneView {
  return {
    ...v,
    stack: v.stack.map((x) => (x.kind === "task" ? { ...x, action: null } : x)),
  };
}

/** Which page an entry is, without its content: what is kept with the conversation. */
export type PageRef = { kind: Entry["kind"]; key: string };

export const pagesOf = (v: PaneView): Array<PageRef> =>
  v.stack.map(({ kind, key }) => ({ kind, key }));

export const samePages = (a: ReadonlyArray<PageRef>, b: ReadonlyArray<PageRef>): boolean =>
  a.length === b.length && a.every((p, i) => p.kind === b[i]?.kind && p.key === b[i]?.key);

/** The entry of a page that is not read yet. */
export function loadingEntry(p: PageRef): Entry {
  if (p.kind === "task") {
    return loadingTask(p.key);
  }
  return p.kind === "board" ? loadingBoard(p.key) : loadingProjects();
}

/** The pages a transcript kept. Anyone can edit that file, so anything that names no page is left out. */
export function parsePages(value: unknown): Array<PageRef> {
  const pages: Array<PageRef> = [];
  for (const item of Array.isArray(value) ? value : []) {
    const { kind, key } = (item ?? {}) as { kind?: unknown; key?: unknown };
    if (kind === "projects") {
      pages.push({ kind, key: PROJECTS_KEY });
    } else if (typeof key === "string") {
      if (kind === "task" && isTaskKey(key)) {
        pages.push({ kind, key });
      } else if (kind === "board" && isProjectKey(key)) {
        pages.push({ kind, key });
      }
    }
  }
  return pages.slice(-MAX_STACK);
}

/** `b`: pop one. Returns null when there is nothing under the top. */
export function back(v: PaneView): PaneView | null {
  return v.stack.length > 1 ? { ...v, stack: v.stack.slice(0, -1) } : null;
}

/** What a tab or a back button calls an entry: `ABC-8`, `ABC board`, `boards`. */
export function entryName(e: Entry): string {
  if (e.kind === "task") {
    return e.key;
  }
  if (e.kind === "board") {
    return `${e.key} board`;
  }
  return "boards";
}
