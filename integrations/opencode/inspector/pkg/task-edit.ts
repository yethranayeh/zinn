/** The CLI spelling that clears priority and expects an unassigned priority. */
export const PRIORITY_CLEAR_VALUE = "none";

export type TaskEditValues = {
  title: string;
  description: string;
  priority: string | null;
};

export type TaskTextChange = { value: string; expected: string };
export type TaskPriorityChange = { value: string | null; expected: string | null };

export type TaskEditFields = {
  title?: TaskTextChange;
  description?: TaskTextChange;
  priority?: TaskPriorityChange;
};

/** The fields whose draft value differs from the base, each carrying the base value as expected. */
export function taskEditChanges(
  base: TaskEditValues,
  draft: TaskEditValues,
): TaskEditFields | undefined {
  const fields: TaskEditFields = {};
  if (draft.title !== base.title) {
    fields.title = { value: draft.title, expected: base.title };
  }
  if (draft.description !== base.description) {
    fields.description = { value: draft.description, expected: base.description };
  }
  if (draft.priority !== base.priority) {
    fields.priority = { value: draft.priority, expected: base.priority };
  }
  return fields.title === undefined &&
    fields.description === undefined &&
    fields.priority === undefined
    ? undefined
    : fields;
}

function priorityOptionValue(priority: string | null): string {
  return priority ?? PRIORITY_CLEAR_VALUE;
}

/** The canonical `zinn task edit` argv for changed fields, using equals for every value. */
export function taskEditArgv(key: string, fields: TaskEditFields): Array<string> {
  const argv = ["task", "edit", key];
  if (fields.title !== undefined) {
    argv.push(`--title=${fields.title.value}`, `--expect-title=${fields.title.expected}`);
  }
  if (fields.description !== undefined) {
    argv.push(
      `--description=${fields.description.value}`,
      `--expect-description=${fields.description.expected}`,
    );
  }
  if (fields.priority !== undefined) {
    argv.push(
      `--priority=${priorityOptionValue(fields.priority.value)}`,
      `--expect-priority=${priorityOptionValue(fields.priority.expected)}`,
    );
  }
  argv.push("--json");
  return argv;
}
