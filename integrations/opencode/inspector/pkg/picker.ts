import type { TaskSummary } from "./types.ts";

import { DELETED_GLYPH, MISSING_GLYPH, columnGlyph, taskPriorityCell } from "./presentation.ts";
import { truncate } from "./rows.ts";

export type PickerOption = {
  title: string;
  value: string;
};
export function pickerOptions(
  keys: ReadonlyArray<string>,
  map: Map<string, TaskSummary> | undefined,
  includeUnknown: boolean,
  deletedKeys?: ReadonlySet<string>,
): Array<PickerOption> {
  const isDeleted = (key: string) => deletedKeys?.has(key.toUpperCase()) === true;
  const shown = keys.filter(
    (key) => map?.get(key) !== undefined || includeUnknown || isDeleted(key),
  );
  let keyWidth = 0;
  for (const key of shown) {
    keyWidth = Math.max(keyWidth, key.length);
  }

  const out: Array<PickerOption> = [];
  for (const key of shown) {
    const summary = map?.get(key);
    const keyCell = key.padEnd(keyWidth);

    if (!summary) {
      const marker = isDeleted(key) ? `${DELETED_GLYPH} deleted` : `${MISSING_GLYPH} not in store`;
      out.push({ title: `${keyCell} | ${marker}`, value: key });
      continue;
    }

    const glyph = columnGlyph(summary.column, summary.columnCategory, summary.status);
    // The CLI's `none` keyword clears the priority, so it counts as unassigned.
    const priority = summary.priority === "none" ? null : summary.priority;
    const priorityCell = taskPriorityCell(priority, { full: false });
    out.push({
      title: `${keyCell} | ${glyph} ${priorityCell.text} | ${truncate(summary.title, 64)}`,
      value: key,
    });
  }
  return out;
}
