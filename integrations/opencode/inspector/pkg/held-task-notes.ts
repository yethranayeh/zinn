import { commandAtPath } from "./cli-features.ts";
import { asFiniteNumber, asString, isRecord } from "./parse.ts";

/** Options key for the held task note setting. */
export const HELD_TASK_NOTES_OPTION = "heldTaskNotes";
/** Storage key for the serializable held task note state prefix. */
export const HELD_TASK_NOTES_STORAGE_KEY = "heldTaskNotesState";
/** Storage key holding the server setting override. */
export const HELD_TASK_NOTES_SETTING_KEY = "heldTaskNotes";
/** Storage key prefix for one conversation root's note state. */
export const HELD_TASK_NOTES_STATE_PREFIX = `${HELD_TASK_NOTES_STORAGE_KEY}:`;

/** The server storage key for one conversation root's held task note state. */
export function heldTaskNotesStateKey(rootSessionID: string): string {
  return `${HELD_TASK_NOTES_STATE_PREFIX}${rootSessionID}`;
}

export type HeldTaskNotes = "off" | "next-turn" | "wake";

/** The setting used when no valid held task note option is given. */
export const DEFAULT_HELD_TASK_NOTES: HeldTaskNotes = "off";

/** Reads the held task note setting. Any other value means off. */
export function parseHeldTaskNotes(value: unknown): HeldTaskNotes {
  if (value === "off" || value === "next-turn" || value === "wake") {
    return value;
  }
  return DEFAULT_HELD_TASK_NOTES;
}

const ACTIVITY_EXCLUDE_SESSION_PATHS: ReadonlyArray<ReadonlyArray<string>> = [
  ["activity", "list"],
  ["activity", "wait"],
];
const EXCLUDE_SESSION_OPTION = "exclude-session";

function hasOption(command: Record<string, unknown> | undefined, option: string): boolean {
  if (command === undefined) {
    return false;
  }
  const input = command["input"];
  if (!isRecord(input) || Array.isArray(input)) {
    return false;
  }
  const options = input["options"];
  if (!isRecord(options) || Array.isArray(options)) {
    return false;
  }
  return Object.hasOwn(options, option);
}

/** Whether a capabilities manifest offers `--exclude-session` on activity list or wait. */
export function supportsActivityExcludeSession(capabilities: unknown): boolean {
  for (const path of ACTIVITY_EXCLUDE_SESSION_PATHS) {
    if (hasOption(commandAtPath(capabilities, path), EXCLUDE_SESSION_OPTION)) {
      return true;
    }
  }
  return false;
}

/** Whether a capabilities manifest offers `activity wait` with `--timeout`, which held task notes need. */
export function supportsActivityWaitTimeout(capabilities: unknown): boolean {
  return hasOption(commandAtPath(capabilities, ["activity", "wait"]), "timeout");
}

export type HeldTaskActivityListArgsInput = {
  taskKey: string;
  excludeSessionId?: string | null;
  since?: string | null;
  limit?: string | null;
  supported: boolean;
};

export type HeldTaskActivityWaitArgsInput = {
  taskKey: string;
  excludeSessionId?: string | null;
  startingAfter?: string | null;
  timeout?: string | null;
  supported: boolean;
};

function appendExcludeSession(
  args: Array<string>,
  excludeSessionId: string | null | undefined,
  supported: boolean,
): void {
  if (!supported || typeof excludeSessionId !== "string" || excludeSessionId.length === 0) {
    return;
  }
  args.push("--exclude-session", excludeSessionId);
}

function appendOptionalValue(
  args: Array<string>,
  flag: string,
  value: string | null | undefined,
): void {
  if (typeof value !== "string" || value.length === 0) {
    return;
  }
  args.push(flag, value);
}

/** Builds `activity list` arguments for one held task. */
export function heldTaskActivityListArgs(input: HeldTaskActivityListArgsInput): Array<string> {
  const args = ["activity", "list", "--task", input.taskKey];
  appendExcludeSession(args, input.excludeSessionId, input.supported);
  appendOptionalValue(args, "--since", input.since);
  appendOptionalValue(args, "--limit", input.limit);
  args.push("--json");
  return args;
}

/** Builds `activity wait` arguments for one held task. */
export function heldTaskActivityWaitArgs(input: HeldTaskActivityWaitArgsInput): Array<string> {
  const args = ["activity", "wait", "--task", input.taskKey];
  appendExcludeSession(args, input.excludeSessionId, input.supported);
  appendOptionalValue(args, "--starting-after", input.startingAfter);
  appendOptionalValue(args, "--timeout", input.timeout);
  args.push("--json");
  return args;
}

export type HeldActivity = {
  id: string;
  createdAt: number;
  action: string;
  taskKey: string;
  actorName: string | null;
  actorKind: string | null;
  actorSessionId: string | null;
  actorThreadId: string | null;
  changes: Record<string, unknown> | null;
};

function canonicalTaskKey(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return trimmed.toUpperCase();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) && !Array.isArray(value) ? value : null;
}

function rawActivityRows(raw: string): Array<unknown> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed;
    }
    if (isRecord(parsed) && !Array.isArray(parsed)) {
      return [parsed];
    }
  } catch {
    // Wait output is one JSON record per line.
  }
  const rows: Array<unknown> = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const text = line.trim();
    if (text.length === 0) {
      continue;
    }
    try {
      rows.push(JSON.parse(text) as unknown);
    } catch {
      // Skip lines that are not JSON.
    }
  }
  return rows;
}

/** Parses task activity rows from list JSON arrays and wait JSON lines. */
export function parseHeldTaskActivities(
  raw: string,
  fallbackTaskKey?: string,
): Array<HeldActivity> {
  const fallback = canonicalTaskKey(fallbackTaskKey);
  const activities: Array<HeldActivity> = [];

  for (const row of rawActivityRows(raw)) {
    const record = asRecord(row);
    if (record === null || asString(record["entity_type"]) !== "task") {
      continue;
    }

    const id = asString(record["id"]);
    const createdAt = asFiniteNumber(record["created_at"]);
    const action = asString(record["action"]);
    const taskKey = canonicalTaskKey(asString(record["task_key"])) ?? fallback;
    if (
      id === undefined ||
      id.length === 0 ||
      createdAt === null ||
      action === undefined ||
      action.length === 0 ||
      taskKey === undefined
    ) {
      continue;
    }

    activities.push({
      id,
      createdAt,
      action,
      taskKey,
      actorName: asString(record["actor_name"]) ?? null,
      actorKind: asString(record["actor_kind"]) ?? null,
      actorSessionId: asString(record["actor_session_id"]) ?? null,
      actorThreadId: asString(record["actor_thread_id"]) ?? null,
      changes: asRecord(record["changes"]),
    });
  }

  return activities;
}

/**
 * Orders parsed activity oldest-first. `activity list --json` returns newest-first while
 * `activity wait --json` and note rendering expect oldest-first.
 */
export function chronologicalHeldTaskActivities(
  activities: ReadonlyArray<HeldActivity>,
): Array<HeldActivity> {
  return [...activities].sort((left, right) => {
    if (left.createdAt !== right.createdAt) {
      return left.createdAt - right.createdAt;
    }
    if (left.id === right.id) {
      return 0;
    }
    return left.id < right.id ? -1 : 1;
  });
}

/** Actions that end the holder's claim on a task. */
export const HOLD_ENDING_ACTIONS: ReadonlySet<string> = new Set([
  "claim_release",
  "claim_take",
  "claim",
  "delete",
  "archive",
]);

export type SelectHeldTaskChangesInput = {
  activities: ReadonlyArray<HeldActivity>;
  heldKeys: Iterable<string>;
  family: Iterable<string>;
};

export type HeldTaskChangeSelection = {
  changes: Array<HeldActivity>;
  endedKeys: Array<string>;
};

/** Selects changes by others on held tasks, keeping input order and dropping heartbeats. */
export function selectHeldTaskChanges(input: SelectHeldTaskChangesInput): HeldTaskChangeSelection {
  const held = new Set<string>();
  for (const key of input.heldKeys) {
    const canonical = canonicalTaskKey(key);
    if (canonical !== undefined) {
      held.add(canonical);
    }
  }
  const family = new Set<string>(input.family);
  const changes: Array<HeldActivity> = [];
  const endedKeys: Array<string> = [];

  for (const activity of input.activities) {
    const key = canonicalTaskKey(activity.taskKey);
    if (key === undefined || !held.has(key)) {
      continue;
    }
    if (activity.action === "claim_heartbeat") {
      continue;
    }
    if (activity.actorSessionId !== null && family.has(activity.actorSessionId)) {
      continue;
    }
    if (activity.actorThreadId !== null && family.has(activity.actorThreadId)) {
      continue;
    }

    changes.push(key === activity.taskKey ? activity : { ...activity, taskKey: key });
    if (HOLD_ENDING_ACTIONS.has(activity.action) && !endedKeys.includes(key)) {
      endedKeys.push(key);
    }
  }

  return { changes, endedKeys };
}

const UNKNOWN_ACTOR_PART = "unknown";
const ACTIVITY_ID_SUFFIX_LENGTH = 8;
const ACTIVITY_ID_SUFFIX_MARK = "…";

/** Actor label in the same form the CLI prints, naming unknown parts. */
export function heldActorLabel(activity: Pick<HeldActivity, "actorName" | "actorKind">): string {
  return `${activity.actorName ?? UNKNOWN_ACTOR_PART} (${activity.actorKind ?? UNKNOWN_ACTOR_PART})`;
}

/** Short activity ID in the same form the CLI prints, using its last eight characters. */
export function shortActivityId(id: string): string {
  const characters = [...id];
  if (characters.length <= ACTIVITY_ID_SUFFIX_LENGTH) {
    return id;
  }
  return `${ACTIVITY_ID_SUFFIX_MARK}${characters.slice(-ACTIVITY_ID_SUFFIX_LENGTH).join("")}`;
}

function joinWithAnd(items: ReadonlyArray<string>): string {
  if (items.length <= 1) {
    return items[0] ?? "";
  }
  const last = items[items.length - 1] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${last}`;
}

function joinWithOxfordAnd(items: ReadonlyArray<string>): string {
  if (items.length <= 1) {
    return items[0] ?? "";
  }
  const last = items[items.length - 1] ?? "";
  return `${items.slice(0, -1).join(", ")}, and ${last}`;
}

const EDIT_FIELD_NAMES: ReadonlyArray<{ field: string; label: string }> = [
  { field: "title", label: "title" },
  { field: "description", label: "description" },
  { field: "priority", label: "priority" },
  { field: "due_at", label: "deadline" },
  { field: "labels", label: "labels" },
];

function commentKeyOf(changes: Record<string, unknown> | null): string | undefined {
  if (changes === null) {
    return undefined;
  }
  const comment = asRecord(changes["comment"]);
  if (comment === null) {
    return undefined;
  }
  const key = asString(comment["key"]);
  return key !== undefined && key.length > 0 ? key : undefined;
}

function editPhrase(activity: HeldActivity, key: string): string {
  const fields: Array<string> = [];
  if (activity.changes !== null) {
    for (const entry of EDIT_FIELD_NAMES) {
      if (Object.hasOwn(activity.changes, entry.field)) {
        fields.push(entry.label);
      }
    }
  }
  if (fields.length === 0) {
    return `edited ${key}`;
  }
  return `edited the ${joinWithAnd(fields)} on ${key}`;
}

function movePhrase(activity: HeldActivity, key: string): string {
  const column = activity.changes === null ? undefined : activity.changes["column"];
  if (Array.isArray(column) && column.length >= 2) {
    const destination = asRecord(column[1]);
    if (destination !== null) {
      const name = asString(destination["name"]);
      if (name !== undefined && name.length > 0) {
        return `moved ${key} to ${name}`;
      }
    }
  }
  return `moved ${key}`;
}

function entityTaskKey(value: unknown): string | undefined {
  const record = asRecord(value);
  if (record === null) {
    return undefined;
  }
  return canonicalTaskKey(asString(record["key"]));
}

function relationParts(
  changes: Record<string, unknown> | null,
): { type: string; source: string; target: string } | null {
  if (changes === null) {
    return null;
  }
  const type = asString(changes["type"]);
  const source = entityTaskKey(changes["source"]);
  const target = entityTaskKey(changes["target"]);
  if (type === undefined || type.length === 0 || source === undefined || target === undefined) {
    return null;
  }
  return { type, source, target };
}

function relationCreatePhrase(activity: HeldActivity, key: string): string {
  const parts = relationParts(activity.changes);
  if (parts === null) {
    return "added relation";
  }
  const { type, source, target } = parts;
  if (type === "duplicate") {
    return `marked ${source} as a duplicate of ${target}`;
  }
  if (type === "dependency") {
    if (key === source) {
      return `added a blocker to ${source}: ${source} depends on ${target}`;
    }
    if (key === target) {
      return `made ${source} depend on ${target}`;
    }
    return `added a ${type} relation between ${source} and ${target}`;
  }
  if (type === "subtask") {
    return `made ${source} a subtask of ${target}`;
  }
  if (type === "related") {
    return `linked ${source} with ${target}`;
  }
  return `added a ${type} relation between ${source} and ${target}`;
}

function relationDeletePhrase(activity: HeldActivity): string {
  const parts = relationParts(activity.changes);
  if (parts === null) {
    return "removed relation";
  }
  return `removed the ${parts.type} relation between ${parts.source} and ${parts.target}`;
}

/** One change as a sentence fragment without the actor label. */
export function heldTaskChangePhrase(activity: HeldActivity): string {
  const key = canonicalTaskKey(activity.taskKey) ?? activity.taskKey;
  const changes = activity.changes;

  switch (activity.action) {
    case "comment_create": {
      const commentKey = commentKeyOf(changes);
      return commentKey === undefined ? "added a comment" : `added comment ${commentKey}`;
    }
    case "comment_edit": {
      const commentKey = commentKeyOf(changes);
      return commentKey === undefined ? "edited a comment" : `edited comment ${commentKey}`;
    }
    case "comment_delete": {
      const commentKey = commentKeyOf(changes);
      return commentKey === undefined ? "deleted a comment" : `deleted comment ${commentKey}`;
    }
    case "edit":
      return editPhrase(activity, key);
    case "move":
      return movePhrase(activity, key);
    case "relation_create":
      return relationCreatePhrase(activity, key);
    case "relation_delete":
      return relationDeletePhrase(activity);
    case "claim":
      return `claimed ${key}`;
    case "claim_take":
      return `took over the claim on ${key}`;
    case "claim_release":
      return `released the claim on ${key}`;
    case "archive":
      return `archived ${key}`;
    case "unarchive":
      return `unarchived ${key}`;
    case "delete":
      return `deleted ${key}`;
    case "order":
      return `reordered ${key}`;
    case "create":
      return `created ${key}`;
    default:
      return `changed ${key} (${activity.action})`;
  }
}

export type RenderHeldTaskNoteOptions = {
  endedKeys?: ReadonlySet<string>;
};

/** Renders one note for the batch, or undefined when the batch is empty. */
export function renderHeldTaskNote(
  changes: ReadonlyArray<HeldActivity>,
  options: RenderHeldTaskNoteOptions = {},
): string | undefined {
  if (changes.length === 0) {
    return undefined;
  }

  const ended = new Set<string>();
  for (const change of changes) {
    if (!HOLD_ENDING_ACTIONS.has(change.action)) {
      continue;
    }
    const key = canonicalTaskKey(change.taskKey);
    if (key !== undefined) {
      ended.add(key);
    }
  }
  if (options.endedKeys !== undefined) {
    for (const key of options.endedKeys) {
      const canonical = canonicalTaskKey(key);
      if (canonical !== undefined) {
        ended.add(canonical);
      }
    }
  }

  const keys: Array<string> = [];
  for (const change of changes) {
    const key = canonicalTaskKey(change.taskKey);
    if (key === undefined || keys.includes(key)) {
      continue;
    }
    keys.push(key);
  }

  const taskParts = keys.map((key) => `${key}, which you ${ended.has(key) ? "held" : "hold"}`);
  const subjects = taskParts.length === 1 ? (taskParts[0] ?? "") : joinWithOxfordAnd(taskParts);
  const header = `Zinn: someone else changed ${subjects}.`;

  const sentences = changes.map((change) => {
    const key = canonicalTaskKey(change.taskKey) ?? change.taskKey;
    const canonicalChange = key === change.taskKey ? change : { ...change, taskKey: key };
    return `${heldActorLabel(canonicalChange)} ${heldTaskChangePhrase(canonicalChange)} (activity ${shortActivityId(canonicalChange.id)}).`;
  });

  const commands = keys.map((key) => `zinn task view ${key}`);
  const readLine =
    commands.length === 1
      ? `Read it with: ${commands[0] ?? ""}`
      : `Read them with: ${joinWithAnd(commands)}`;

  return `${header} ${sentences.join(" ")} ${readLine}`;
}

export type HeldTaskWatch = {
  /** Last consumed row ID for `--starting-after`, including ignored rows. */
  cursor: string | null;
  /** Last accepted row ID, advanced only after ackHeldTaskNote. */
  reported: string | null;
  heldSince: number | null;
  expiresAt: number | null;
};

export type HeldTaskPendingNote = {
  id: string;
  text: string;
  lastActivityId: string;
  changes: Array<HeldActivity>;
};

export type HeldTaskNotesState = {
  version: 1;
  watches: Record<string, HeldTaskWatch>;
  waiting: Array<HeldActivity>;
  pending: Array<HeldTaskPendingNote>;
};

/** A fresh, empty held task note state. */
export function createHeldTaskNotesState(): HeldTaskNotesState {
  return { version: 1, watches: {}, waiting: [], pending: [] };
}

function storedNullableString(value: unknown): string | null | undefined {
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === "string" ? value : undefined;
}

function storedNullableNumber(value: unknown): number | null | undefined {
  if (value === null || value === undefined) {
    return null;
  }
  const number = asFiniteNumber(value);
  return number === null ? undefined : number;
}

function parseStoredWatch(value: unknown): HeldTaskWatch | null {
  if (!isRecord(value) || Array.isArray(value)) {
    return null;
  }
  const cursor = storedNullableString(value["cursor"]);
  const reported = storedNullableString(value["reported"]);
  const heldSince = storedNullableNumber(value["heldSince"]);
  const expiresAt = storedNullableNumber(value["expiresAt"]);
  if (
    cursor === undefined ||
    reported === undefined ||
    heldSince === undefined ||
    expiresAt === undefined
  ) {
    return null;
  }
  return { cursor, reported, heldSince, expiresAt };
}

function parseStoredActivity(value: unknown): HeldActivity | null {
  if (!isRecord(value) || Array.isArray(value)) {
    return null;
  }
  const id = asString(value["id"]);
  const createdAt = asFiniteNumber(value["createdAt"]);
  const action = asString(value["action"]);
  const taskKey = canonicalTaskKey(asString(value["taskKey"]));
  if (
    id === undefined ||
    id.length === 0 ||
    createdAt === null ||
    action === undefined ||
    action.length === 0 ||
    taskKey === undefined
  ) {
    return null;
  }
  const changesValue = value["changes"];
  return {
    id,
    createdAt,
    action,
    taskKey,
    actorName: asString(value["actorName"]) ?? null,
    actorKind: asString(value["actorKind"]) ?? null,
    actorSessionId: asString(value["actorSessionId"]) ?? null,
    actorThreadId: asString(value["actorThreadId"]) ?? null,
    changes: changesValue === null || changesValue === undefined ? null : asRecord(changesValue),
  };
}

function parseStoredPending(value: unknown): HeldTaskPendingNote | null {
  if (!isRecord(value) || Array.isArray(value)) {
    return null;
  }
  const id = asString(value["id"]);
  const text = asString(value["text"]);
  const lastActivityId = asString(value["lastActivityId"]);
  const rawChanges = value["changes"];
  if (
    id === undefined ||
    id.length === 0 ||
    text === undefined ||
    lastActivityId === undefined ||
    lastActivityId.length === 0 ||
    !Array.isArray(rawChanges)
  ) {
    return null;
  }
  const changes: Array<HeldActivity> = [];
  for (const item of rawChanges) {
    const activity = parseStoredActivity(item);
    if (activity === null) {
      return null;
    }
    changes.push(activity);
  }
  if (changes.length === 0) {
    return null;
  }
  return { id, text, lastActivityId, changes };
}

/** Reads stored note state, dropping invalid entries and falling back to an empty state. */
export function parseHeldTaskNotesState(value: unknown): HeldTaskNotesState {
  const state = createHeldTaskNotesState();
  if (!isRecord(value) || Array.isArray(value) || value["version"] !== 1) {
    return state;
  }

  const rawWatches = value["watches"];
  if (isRecord(rawWatches) && !Array.isArray(rawWatches)) {
    for (const [rawKey, rawWatch] of Object.entries(rawWatches)) {
      const key = canonicalTaskKey(rawKey);
      if (key === undefined) {
        continue;
      }
      const watch = parseStoredWatch(rawWatch);
      if (watch !== null) {
        state.watches[key] = watch;
      }
    }
  }

  const rawWaiting = value["waiting"];
  if (Array.isArray(rawWaiting)) {
    for (const item of rawWaiting) {
      const activity = parseStoredActivity(item);
      if (activity !== null) {
        state.waiting.push(activity);
      }
    }
  }

  const rawPending = value["pending"];
  if (Array.isArray(rawPending)) {
    for (const item of rawPending) {
      const note = parseStoredPending(item);
      if (note !== null) {
        state.pending.push(note);
      }
    }
  }

  return state;
}

export type WatchHeldTaskOptions = {
  now?: number;
  expiresAt?: number | null;
  cursor?: string | null;
  reported?: string | null;
};

/** Starts or refreshes a watch for one task, keeping any progress already recorded. */
export function watchHeldTask(
  state: HeldTaskNotesState,
  taskKey: string,
  options: WatchHeldTaskOptions = {},
): HeldTaskNotesState {
  const key = canonicalTaskKey(taskKey);
  if (key === undefined) {
    return state;
  }
  const existing = state.watches[key];
  const watch: HeldTaskWatch =
    existing === undefined
      ? {
          cursor: options.cursor ?? null,
          reported: options.reported ?? null,
          heldSince: options.now ?? null,
          expiresAt: options.expiresAt ?? null,
        }
      : {
          cursor: options.cursor === undefined ? existing.cursor : options.cursor,
          reported: options.reported === undefined ? existing.reported : options.reported,
          heldSince: existing.heldSince ?? options.now ?? null,
          expiresAt: options.expiresAt === undefined ? existing.expiresAt : options.expiresAt,
        };

  return { ...state, watches: { ...state.watches, [key]: watch } };
}

/** Removes a watch without dropping changes already waiting or pending for its key. */
export function unwatchHeldTask(state: HeldTaskNotesState, taskKey: string): HeldTaskNotesState {
  const key = canonicalTaskKey(taskKey);
  if (key === undefined || state.watches[key] === undefined) {
    return state;
  }
  const watches: Record<string, HeldTaskWatch> = {};
  for (const [watchKey, watch] of Object.entries(state.watches)) {
    if (watchKey !== key) {
      watches[watchKey] = watch;
    }
  }
  return { ...state, watches };
}

export type ConsumeHeldTaskActivityInput = {
  activities: ReadonlyArray<HeldActivity>;
  family: Iterable<string>;
};

/**
 * Consumes activity for watched tasks in arrival order.
 * Every row advances the watch cursor, reportable rows wait for the next note, and a
 * hold-ending row removes the watch after its change is kept.
 */
export function consumeHeldTaskActivity(
  state: HeldTaskNotesState,
  input: ConsumeHeldTaskActivityInput,
): HeldTaskNotesState {
  const recordedIds = new Set<string>();
  for (const change of state.waiting) {
    recordedIds.add(change.id);
  }
  for (const note of state.pending) {
    for (const change of note.changes) {
      recordedIds.add(change.id);
    }
  }

  const family = new Set<string>(input.family);
  const watches: Record<string, HeldTaskWatch> = { ...state.watches };
  const waiting = [...state.waiting];
  let changed = false;

  for (const activity of input.activities) {
    const key = canonicalTaskKey(activity.taskKey);
    if (key === undefined) {
      continue;
    }
    const watch = watches[key];
    if (watch === undefined) {
      continue;
    }
    if (
      recordedIds.has(activity.id) ||
      activity.id === watch.cursor ||
      activity.id === watch.reported
    ) {
      continue;
    }

    watches[key] = { ...watch, cursor: activity.id };
    changed = true;

    const fromFamily =
      (activity.actorSessionId !== null && family.has(activity.actorSessionId)) ||
      (activity.actorThreadId !== null && family.has(activity.actorThreadId));
    if (activity.action === "claim_heartbeat" || fromFamily) {
      if (HOLD_ENDING_ACTIONS.has(activity.action)) {
        delete watches[key];
      }
      continue;
    }

    const canonicalChange = key === activity.taskKey ? activity : { ...activity, taskKey: key };
    waiting.push(canonicalChange);
    recordedIds.add(activity.id);
    if (HOLD_ENDING_ACTIONS.has(activity.action)) {
      delete watches[key];
    }
  }

  if (!changed) {
    return state;
  }
  return { ...state, watches, waiting };
}

export type TakeHeldTaskNoteResult = {
  state: HeldTaskNotesState;
  note: HeldTaskPendingNote | undefined;
};

/**
 * Returns the pending note, or seals all waiting changes into one pending note first.
 * The note is stored in state before it is returned, so a retry keeps the same message ID.
 */
export function takeHeldTaskNote(state: HeldTaskNotesState): TakeHeldTaskNoteResult {
  const existing = state.pending[0];
  if (existing !== undefined) {
    return { state, note: existing };
  }
  if (state.waiting.length === 0) {
    return { state, note: undefined };
  }

  const changes = state.waiting.map((change) => ({ ...change }));
  const lastChange = changes[changes.length - 1];
  const text = renderHeldTaskNote(changes);
  if (lastChange === undefined || text === undefined) {
    return { state, note: undefined };
  }

  const note: HeldTaskPendingNote = {
    id: `msg_${lastChange.id}`,
    text,
    lastActivityId: lastChange.id,
    changes,
  };
  return {
    state: { ...state, waiting: [], pending: [...state.pending, note] },
    note,
  };
}

/** Marks a pending note accepted, advances the reported cursors and drops it. */
export function ackHeldTaskNote(state: HeldTaskNotesState, messageId: string): HeldTaskNotesState {
  const index = state.pending.findIndex((note) => note.id === messageId);
  if (index < 0) {
    return state;
  }
  const note = state.pending[index];
  if (note === undefined) {
    return state;
  }

  const watches: Record<string, HeldTaskWatch> = { ...state.watches };
  for (const change of note.changes) {
    const key = canonicalTaskKey(change.taskKey);
    if (key === undefined) {
      continue;
    }
    const watch = watches[key];
    if (watch === undefined) {
      continue;
    }
    watches[key] = { ...watch, reported: change.id };
  }

  const pending = [...state.pending.slice(0, index), ...state.pending.slice(index + 1)];
  return { ...state, watches, pending };
}

/** The pending note awaiting acknowledgement, or undefined when none is. */
export function pendingHeldTaskNote(state: HeldTaskNotesState): HeldTaskPendingNote | undefined {
  return state.pending[0];
}
