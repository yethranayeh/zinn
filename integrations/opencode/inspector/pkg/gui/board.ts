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

/** One entry per column, in the given order, holding its tasks in the iterable's order. */
export function boardColumns(
  columns: readonly ColumnCount[],
  tasks: Iterable<TaskEntry>,
): BoardColumn[] {
  const byColumn = new Map<string, TaskEntry[]>();
  for (const column of columns) {
    byColumn.set(column.name, []);
  }

  for (const task of tasks) {
    if (task.status === "Archived") {
      continue;
    }
    byColumn.get(task.column)?.push(task);
  }

  return columns.map((column) => ({
    name: column.name,
    category: column.category,
    tasks: byColumn.get(column.name)!,
  }));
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
