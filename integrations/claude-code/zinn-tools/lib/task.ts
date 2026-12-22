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
export function lookupArgv(key: string): Array<string> {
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
  const fields: Array<string> = [];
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

type CliRun = { exitCode: number; stdout: string; stderr: string };

const NOT_A_TASK = "zinn task view printed something other than a task.";

/** The task of a successful `zinn task view --json` run, or undefined when it printed anything else. */
function parseTask(stdout: string): TaskView | undefined {
  try {
    const task: unknown = JSON.parse(stdout);
    return isTaskView(task) ? task : undefined;
  } catch {
    return undefined;
  }
}

/** Reads `zinn task view --json`: the task on exit 0, else the error envelope on stderr, by its code. */
export function readLookup(r: CliRun): Lookup {
  if (r.exitCode === 0) {
    const task = parseTask(r.stdout);
    return task === undefined
      ? { ok: false, text: NOT_A_TASK }
      : { ok: true, text: taskText(task) };
  }
  return { ok: false, text: readFailure(r) };
}

export type TaskJson =
  | { ok: true; key: string; title: string; json: string }
  | { ok: false; text: string };

/** Like readLookup, but keeps the CLI's JSON whole for a reader that wants every field. */
export function readTaskJson(r: CliRun): TaskJson {
  if (r.exitCode === 0) {
    const task = parseTask(r.stdout);
    return task === undefined
      ? { ok: false, text: NOT_A_TASK }
      : { ok: true, key: task.key, title: task.title, json: r.stdout.trim() };
  }
  return { ok: false, text: readFailure(r) };
}

/** A failed run as one line: the error envelope's message and code, else what the CLI printed. */
function readFailure(r: CliRun): string {
  try {
    const envelope = JSON.parse(r.stderr) as { error?: { code?: unknown; message?: unknown } };
    const code = envelope.error?.code;
    const message = envelope.error?.message;
    if (typeof code === "string") {
      return typeof message === "string" ? `${message} (${code})` : code;
    }
  } catch {
    // not an envelope: the raw output below
  }
  const output = r.stderr.trim();
  return `zinn task view exited ${r.exitCode}${output === "" ? "" : `: ${output}`}`;
}
