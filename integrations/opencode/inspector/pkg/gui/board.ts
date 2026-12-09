import type { ColumnCount, TaskEntry } from "../rpc.ts";
import type { ClaimMark, Views } from "../views-parse.ts";

import { claimHolder } from "../rows.ts";
import { priorityWord } from "../views-parse.ts";
import { ageOf } from "./keys.ts";

export type BoardColumn = { name: string; category: string; tasks: readonly TaskEntry[] };

export type BoardRow = {
  key: string;
  title: string;
  priority?: string;
  age: string;
  claim?: ClaimMark;
};

export type BoardFilter = { text: string; label: string; priority: string };

export const EMPTY_FILTER: BoardFilter = { text: "", label: "", priority: "" };

/** Matches one task: text anywhere in key or title (case-insensitive), exact stored label, exact stored priority. Empty fields match all. */
export function matchesFilter(task: TaskEntry, filter: BoardFilter): boolean {
  const text = filter.text.trim().toLowerCase();
  if (text !== "") {
    const key = task.key.toLowerCase();
    const title = task.title.toLowerCase();
    if (!key.includes(text) && !title.includes(text)) {
      return false;
    }
  }
  if (filter.label !== "" && !task.labels.includes(filter.label)) {
    return false;
  }
  if (filter.priority !== "" && task.priority !== filter.priority) {
    return false;
  }
  return true;
}

/** One entry per column, in the given order, holding its matching tasks in the iterable's order. Archived tasks stay out. */
export function boardColumns(
  columns: readonly ColumnCount[],
  tasks: Iterable<TaskEntry>,
  filter: BoardFilter = EMPTY_FILTER,
): BoardColumn[] {
  const byColumn = new Map<string, TaskEntry[]>();
  for (const column of columns) {
    byColumn.set(column.name, []);
  }

  for (const task of tasks) {
    if (task.status === "Archived") {
      continue;
    }
    const bucket = byColumn.get(task.column);
    if (bucket === undefined) {
      continue;
    }
    if (!matchesFilter(task, filter)) {
      continue;
    }
    bucket.push(task);
  }

  return columns.map((column) => ({
    name: column.name,
    category: column.category,
    tasks: byColumn.get(column.name)!,
  }));
}

/** How many non-archived tasks the filter matches across every task, including column-less ones. With EMPTY_FILTER equals the snapshot total. */
export function boardTotal(tasks: Iterable<TaskEntry>, filter: BoardFilter): number {
  let total = 0;
  for (const task of tasks) {
    if (task.status === "Archived") {
      continue;
    }
    if (matchesFilter(task, filter)) {
      total += 1;
    }
  }
  return total;
}

/** The label and priority values the given drawn tasks carry, for the filter choices. */
export function boardFilterValues(
  drawn: readonly TaskEntry[],
  views: Views | undefined,
): { labels: string[]; priorities: Array<{ value: string; word: string }> } {
  const labels = new Set<string>();
  const present = new Set<string>();

  for (const task of drawn) {
    for (const label of task.labels) {
      labels.add(label);
    }
    if (task.priority !== null) {
      present.add(task.priority);
    }
  }

  const ordered: string[] = [];
  for (const value of Object.keys(views?.priorities ?? {})) {
    if (present.has(value)) {
      ordered.push(value);
    }
  }
  for (const value of present) {
    if (!ordered.includes(value)) {
      ordered.push(value);
    }
  }

  return {
    labels: [...labels].sort((a, b) => a.localeCompare(b)),
    priorities: ordered.map((value) => ({ value, word: priorityWord(views, value) })),
  };
}

/** The collapsed set with the column toggled, returned as a new set. */
export function toggleCollapsed(collapsed: ReadonlySet<string>, name: string): Set<string> {
  const next = new Set(collapsed);
  if (next.has(name)) {
    next.delete(name);
  } else {
    next.add(name);
  }
  return next;
}

/** The board's other column names in board order, for a move from `current`. */
export function moveTargets(columns: readonly { name: string }[], current: string): string[] {
  const targets: string[] = [];
  for (const column of columns) {
    if (column.name === current) {
      continue;
    }
    targets.push(column.name);
  }
  return targets;
}

/** The row's text fields for one task, with the marks the CLI's description supplies. */
export function boardRow(
  task: TaskEntry,
  views: Views | undefined,
  sessions: ReadonlySet<string>,
  now: number,
): BoardRow {
  const updatedAt = task.updatedAt ?? 0;
  const holder = claimHolder(task.claim, sessions, now);

  const claim =
    views === undefined || holder === null
      ? undefined
      : holder === "mine"
        ? views.claimHolder.thisSession
        : views.claimHolder.otherHolder;

  return {
    key: task.key,
    title: task.title,
    priority: task.priority === null ? undefined : priorityWord(views, task.priority),
    age: updatedAt > 0 ? ageOf(new Date(updatedAt).toISOString(), now) : "",
    claim,
  };
}
