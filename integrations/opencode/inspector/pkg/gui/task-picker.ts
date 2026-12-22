import type { TaskEntry } from "../rpc.ts";

export type TaskPickerOption = { title: string; description: string; value: string };

/** The picker's options: active tasks, newest update first, then key. */
export function taskPickerOptions(tasks: ReadonlyMap<string, TaskEntry>): Array<TaskPickerOption> {
  const rows = [...tasks.values()].filter(
    (task) => task.status !== "Archived" && task.key !== "" && task.title !== "",
  );

  rows.sort((left, right) => {
    const byUpdate = (right.updatedAt ?? 0) - (left.updatedAt ?? 0);
    if (byUpdate !== 0) {
      return byUpdate;
    }
    if (left.key < right.key) {
      return -1;
    }
    if (left.key > right.key) {
      return 1;
    }
    return 0;
  });

  return rows.map((task) => ({
    title: `${task.key} · ${task.title}`,
    description: task.column,
    value: task.key,
  }));
}

/** The composer text for a picked task key. */
export function insertText(key: string): string {
  return `::${key} `;
}
