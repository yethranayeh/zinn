// The task lookup tool: its definition, the CLI call it makes and how the CLI's answer reads to the model.

export const TOOL_NAME = "task";

export const TOOL_DESCRIPTION =
  "Look up a Zinn task by its key, such as ABC-12: title, column, priority, labels and the first paragraph of the description. Read-only. For comments, relations and the whole description, run zinn task view KEY.";

export const INPUT_SCHEMA = {
  type: "object",
  properties: { key: { type: "string", description: "Task key, such as ABC-12" } },
  required: ["key"],
  additionalProperties: false,
} as const;

/** The CLI call. `--` keeps a key that starts with a dash from being read as an option. */
export function lookupArgv(key: string): string[] {
  return ["zinn", "task", "view", "--json", "--", key];
}

export type Lookup = { ok: true; text: string } | { ok: false; text: string };

type TaskView = {
  key: string;
  title: string;
  status?: unknown;
  column?: unknown;
  priority?: unknown;
  labels?: unknown;
  description?: unknown;
};

function isTaskView(value: unknown): value is TaskView {
  const row = value as Partial<TaskView> | null;
  return (
    typeof row === "object" &&
    row !== null &&
    typeof row.key === "string" &&
    typeof row.title === "string"
  );
}

/** The task as the model reads it: key and title, one line of fields, then the first description paragraph. */
export function taskText(task: TaskView): string {
  const fields: string[] = [];
  if (typeof task.column === "string") {
    fields.push(`In ${task.column}.`);
  }
  if (typeof task.priority === "string" && task.priority !== "none") {
    fields.push(`Priority ${task.priority}.`);
  }
  if (Array.isArray(task.labels) && task.labels.length > 0) {
    fields.push(`Labels: ${task.labels.join(", ")}.`);
  }
  if (task.status === "Archived") {
    fields.push("Archived.");
  }
  const firstParagraph =
    typeof task.description === "string" ? task.description.split(/\n\s*\n/)[0]!.trim() : "";
  const lines = [`${task.key}: ${task.title}`];
  if (fields.length > 0) {
    lines.push(fields.join(" "));
  }
  if (firstParagraph !== "") {
    lines.push("", firstParagraph);
  }
  return lines.join("\n");
}

/** Reads `zinn task view --json`: the task on exit 0, else the error envelope on stderr, by its code. */
export function readLookup(r: { exitCode: number; stdout: string; stderr: string }): Lookup {
  if (r.exitCode === 0) {
    try {
      const task: unknown = JSON.parse(r.stdout);
      if (isTaskView(task)) {
        return { ok: true, text: taskText(task) };
      }
    } catch {
      // falls through to the shape error below
    }
    return { ok: false, text: "zinn task view printed something other than a task." };
  }
  try {
    const envelope = JSON.parse(r.stderr) as { error?: { code?: unknown; message?: unknown } };
    const code = envelope.error?.code;
    const message = envelope.error?.message;
    if (typeof code === "string") {
      return { ok: false, text: typeof message === "string" ? `${message} (${code})` : code };
    }
  } catch {
    // not an envelope: the raw output below
  }
  const output = r.stderr.trim();
  return {
    ok: false,
    text: `zinn task view exited ${r.exitCode}${output === "" ? "" : `: ${output}`}`,
  };
}
