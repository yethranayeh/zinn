// The notes about held tasks: which CLI calls find a change, which changes count and how the note reads.
// A held task is one this session has a live claim on.

export const HELD_NOTE_MODES = ["off", "next-turn", "wake"] as const;
export type HeldNoteMode = (typeof HELD_NOTE_MODES)[number];

/** The `heldTaskNotes` option. Any other value is off. */
export function parseMode(value: unknown): HeldNoteMode {
  return HELD_NOTE_MODES.find((mode) => mode === value) ?? "off";
}

export type HeldTask = {
  id: string;
  key: string;
  claimedAt: number;
  expiresAt: number;
  /** Changes from this time on have not been read yet. */
  readFrom: number;
};

/** One record of `zinn activity list --json`, with the fields the notes read. */
export type Change = {
  id: string;
  created_at: number;
  actor_name: string | null;
  actor_kind: string;
  entity_type: string;
  entity_id: string;
  action: string;
  changes: Record<string, unknown> | null;
};

const CHANGE_FIELDS = [
  "id",
  "created_at",
  "actor_name",
  "actor_kind",
  "entity_type",
  "entity_id",
  "action",
  "changes",
];
/** Records per read. A full page is followed by the next one, so no change is left out. */
export const CHANGES_PER_PAGE = 200;

export function heldArgv(sessionId: string): Array<string> {
  return [
    "zinn",
    "task",
    "list",
    "--all-projects",
    "--claimed-by",
    sessionId,
    "--json",
    "--fields",
    "id,key,claim",
  ];
}

/** Reads what others changed since `since`. With one task it reads that task alone, which also finds its deletion. */
export function changesArgv(
  sessionId: string,
  since: number,
  taskIds: ReadonlyArray<string>,
  olderThanId: string | null,
): Array<string> {
  return [
    "zinn",
    "activity",
    "list",
    "--exclude-session",
    sessionId,
    "--since",
    String(since),
    ...(taskIds.length === 1 ? ["--task-id", taskIds[0]!] : []),
    ...(olderThanId === null ? [] : ["--starting-after", olderThanId]),
    "--limit",
    String(CHANGES_PER_PAGE),
    "--json",
    "--fields",
    CHANGE_FIELDS.join(","),
  ];
}

type CliRun = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean };
/** `old-cli`: this CLI does not know an option of the read, so no later read can work either. */
export type Read<Row> = { ok: true; rows: Array<Row> } | { ok: false; why: "old-cli" | "failed" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRows<Row>(run: CliRun, toRow: (row: unknown) => Row | null): Read<Row> {
  try {
    if (run.exitCode !== 0) {
      const envelope = JSON.parse(run.stderr) as { error?: { code?: unknown } };
      return { ok: false, why: envelope.error?.code === "invalid_input" ? "old-cli" : "failed" };
    }
    const rows: unknown = JSON.parse(run.stdout);
    if (run.isStdoutTruncated || !Array.isArray(rows)) {
      return { ok: false, why: "failed" };
    }
    return { ok: true, rows: rows.map(toRow).filter((row) => row !== null) };
  } catch {
    return { ok: false, why: "failed" };
  }
}

/** Reads the answer to `heldArgv`. A task that was not held before is read from the moment it was claimed. */
export function readHeld(run: CliRun): Read<HeldTask> {
  return readRows(run, (row) => {
    const claim = isRecord(row) && isRecord(row["claim"]) ? row["claim"] : null;
    if (!isRecord(row) || claim === null) {
      return null;
    }
    const { id, key } = row;
    const claimedAt = claim["claimed_at"];
    const expiresAt = claim["expires_at"];
    return typeof id === "string" &&
      typeof key === "string" &&
      typeof claimedAt === "number" &&
      typeof expiresAt === "number"
      ? { id, key, claimedAt, expiresAt, readFrom: claimedAt }
      : null;
  });
}

/** Reads the answer to `changesArgv`, newest first as the CLI prints it. */
export function readChanges(run: CliRun): Read<Change> {
  return readRows(run, (row) =>
    isRecord(row) && typeof row["id"] === "string" && typeof row["created_at"] === "number"
      ? (row as unknown as Change)
      : null,
  );
}

const NAMES_ZINN = /\bzinn\b/;
const CHANGES_CLAIMS = /\b(?:claim|heartbeat|release|move|archive|delete|rm|restore)\b/;
const WRITES_TO_TASK = /\b(?:edit|comment|label|relation|order|unarchive)\b/;

/**
 * Whether a shell command can change which tasks the session holds. Judged by its words alone: a wrong yes costs one
 * extra read. Any change to a task revives the session's own claim after it ran out, so once a claim has run out
 * (`hasLapsed`), every write to a task counts.
 */
export function canChangeHeld(command: string, hasLapsed: boolean): boolean {
  return (
    NAMES_ZINN.test(command) &&
    (CHANGES_CLAIMS.test(command) || (hasLapsed && WRITES_TO_TASK.test(command)))
  );
}

/** The held tasks after a new read. A task that was already held keeps the time its changes were read up to. */
export function mergeHeld(
  before: ReadonlyArray<HeldTask>,
  now: ReadonlyArray<HeldTask>,
): Array<HeldTask> {
  return now.map((task) => {
    const known = before.find((other) => other.id === task.id);
    return known === undefined ? task : { ...task, readFrom: known.readFrom };
  });
}

export type TaskNews = {
  key: string;
  isHeld: boolean;
  isDeleted: boolean;
  /** Oldest first. */
  changes: Array<Change>;
};

function isTheirs(claim: unknown, sessionId: string): boolean {
  return isRecord(claim) && claim["actor_session_id"] === sessionId;
}

/** Whether this change ended the session's claim on the task. */
function endsClaim(change: Change, sessionId: string): boolean {
  switch (change.action) {
    case "claim_release":
      return isTheirs(change.changes, sessionId);
    case "claim":
    case "claim_take":
      return isTheirs(change.changes?.["replaced"], sessionId);
    default:
      return change.action === "delete";
  }
}

function concerns(change: Change, task: HeldTask): boolean {
  if (change.entity_type === "task") {
    return change.entity_id === task.id;
  }
  const deletedTasks = change.entity_type === "project" ? change.changes?.["tasks"] : undefined;
  return (
    change.action === "delete" &&
    Array.isArray(deletedTasks) &&
    deletedTasks.some((deleted) => isRecord(deleted) && deleted["id"] === task.id)
  );
}

/**
 * The changes to tell the agent about, by task. `watched` are the tasks held now or at the last check and `heldNow`
 * the IDs of those held now. Once a change ended the session's claim, later changes to that task are left out.
 */
export function newsOf(
  watched: ReadonlyArray<HeldTask>,
  heldNow: ReadonlySet<string>,
  newestFirst: ReadonlyArray<Change>,
  toldIds: ReadonlySet<string>,
  sessionId: string,
): Array<TaskNews & { id: string }> {
  return watched.map((task) => {
    const all = newestFirst
      .filter((change) => concerns(change, task) && change.created_at >= task.readFrom)
      .reverse();
    const isCurrentClaim = (change: Change) =>
      !heldNow.has(task.id) || change.created_at >= task.claimedAt;
    const end = all.find((change) => endsClaim(change, sessionId) && isCurrentClaim(change));
    // One command can record several changes at the same time, such as a move that also releases the claim.
    const counted = end === undefined ? all : all.filter((c) => c.created_at <= end.created_at);
    return {
      id: task.id,
      key: task.key,
      isHeld: heldNow.has(task.id) && end === undefined,
      isDeleted: counted.some((change) => change.action === "delete"),
      changes: counted.filter((change) => !toldIds.has(change.id)),
    };
  });
}

/** Names are text from someone else, so each one stays on one line and is cut when very long. */
const NAME_MAX = 40;
const EDITED_FIELDS: Record<string, string> = {
  title: "title",
  description: "description",
  priority: "priority",
  due_at: "deadline",
  labels: "labels",
};

function shortName(name: string): string {
  const letters = [...name.replace(/[\s\p{C}]+/gu, " ").trim()];
  return letters.length > NAME_MAX
    ? `${letters.slice(0, NAME_MAX - 1).join("")}…`
    : letters.join("");
}

/** The actor as the CLI shows it. */
export function actorText(change: Pick<Change, "actor_name" | "actor_kind">): string {
  return `${shortName(change.actor_name ?? "unknown")} (${change.actor_kind})`;
}

/** "a", "a and b" or "a, b and c". */
function listText(items: ReadonlyArray<string>): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function keyOf(value: unknown): string {
  return isRecord(value) ? String(value["key"]) : "a task";
}

function relationText(change: Change, key: string): string {
  const type = String(change.changes?.["type"]);
  const source = keyOf(change.changes?.["source"]);
  const target = keyOf(change.changes?.["target"]);
  if (change.action === "relation_delete") {
    return `removed the ${type} relation between ${source} and ${target}`;
  }
  switch (type) {
    case "duplicate":
      return `marked ${source} as a duplicate of ${target}`;
    case "dependency":
      return source === key
        ? `added a blocker to ${source}: ${source} depends on ${target}`
        : `made ${source} depend on ${target}`;
    case "subtask":
      return `made ${source} a subtask of ${target}`;
    case "related":
      return `linked ${source} with ${target}`;
    default:
      return `added a ${type} relation between ${source} and ${target}`;
  }
}

function moveText(change: Change, key: string): string {
  const column = change.changes?.["column"];
  const destination = Array.isArray(column) ? column[1] : undefined;
  return isRecord(destination) && typeof destination["name"] === "string"
    ? `moved ${key} to ${shortName(destination["name"])}`
    : `moved ${key}`;
}

/** What someone did. Of the text people write, it holds only the name of a column. */
function changeText(change: Change, key: string): string {
  const { action, changes } = change;
  switch (action) {
    case "comment_create":
      return `added comment ${keyOf(changes?.["comment"])}`;
    case "comment_edit":
      return `edited comment ${keyOf(changes?.["comment"])}`;
    case "comment_delete":
      return `deleted comment ${keyOf(changes?.["comment"])}`;
    case "edit": {
      const fields = Object.keys(changes ?? {}).flatMap((field) => EDITED_FIELDS[field] ?? []);
      return fields.length === 0 ? `edited ${key}` : `edited the ${listText(fields)} on ${key}`;
    }
    case "move":
      return moveText(change, key);
    case "order":
      return `reordered ${key}`;
    case "archive":
      return `archived ${key}`;
    case "unarchive":
      return `unarchived ${key}`;
    case "delete":
      return change.entity_type === "project"
        ? `deleted the project and ${key} with it`
        : `deleted ${key}`;
    case "relation_create":
    case "relation_delete":
      return relationText(change, key);
    case "claim":
      return `claimed ${key}`;
    case "claim_take":
      return `took over the claim on ${key}`;
    case "claim_release":
      return `released the claim on ${key}`;
    default:
      return `changed ${key} (${action})`;
  }
}

/** An activity ID as the CLI's text output shows it, which `zinn activity view` accepts. */
const shortId = (id: string): string => `…${id.slice(-8)}`;

/** Changes named per task. The note counts the older ones. */
export const CHANGES_NAMED_MAX = 5;

/** The note the model reads, one paragraph for all tasks. Null when there is nothing to tell. */
export function noteText(news: ReadonlyArray<TaskNews & { id: string }>): string | null {
  const changed = news.filter((task) => task.changes.length > 0);
  if (changed.length === 0) {
    return null;
  }
  const subjects = changed.map((task) => `${task.key}, which you ${task.isHeld ? "hold" : "held"}`);
  const subject =
    subjects.length === 1
      ? subjects[0]
      : `${subjects.slice(0, -1).join(", ")}, and ${subjects.at(-1)}`;
  const sentences = changed.flatMap((task) => {
    const named = task.changes.slice(-CHANGES_NAMED_MAX);
    const olderCount = task.changes.length - named.length;
    const older =
      olderCount === 0 ? [] : [`Older changes to ${task.key} not listed here: ${olderCount}.`];
    return [
      ...older,
      ...named.map(
        (change) =>
          `${actorText(change)} ${changeText(change, task.key)} (activity ${shortId(change.id)}).`,
      ),
    ];
  });
  const commands = changed.map((task) =>
    task.isDeleted ? `zinn activity view ${task.changes.at(-1)!.id}` : `zinn task view ${task.key}`,
  );
  return `Zinn: someone else changed ${subject}. ${sentences.join(" ")} Read ${commands.length === 1 ? "it" : "them"} with: ${listText(commands)}`;
}
