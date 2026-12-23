import { Rpc } from "@opencode/plugin/rpc";
import { Schema } from "effect";

export const BOARD_TTL_MS = 60 * 1000;

export const TaskClaimSchema = Schema.Struct({
  state: Schema.Literals(["live", "expired"]),
  sessionId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  renewedAt: Schema.NullOr(Schema.Number),
  leaseMs: Schema.NullOr(Schema.Number),
  expiresAt: Schema.NullOr(Schema.Number),
});
export type TaskClaim = Schema.Schema.Type<typeof TaskClaimSchema>;

export const TaskSchema = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  title: Schema.String,
  status: Schema.String,
  column: Schema.String,
  columnCategory: Schema.NullOr(Schema.String),
  priority: Schema.NullOr(Schema.String),
  labels: Schema.Array(Schema.String),
  claim: Schema.NullOr(TaskClaimSchema),
  updatedAt: Schema.optional(Schema.Number),
});
export type TaskEntry = Schema.Schema.Type<typeof TaskSchema>;

export const ColumnSchema = Schema.Struct({
  name: Schema.String,
  count: Schema.Number,
  category: Schema.String,
});
export type ColumnCount = Schema.Schema.Type<typeof ColumnSchema>;

export const SnapshotSchema = Schema.Struct({
  tasks: Schema.Array(TaskSchema),
  active: Schema.Array(TaskSchema),
  total: Schema.Number,
  columns: Schema.Array(ColumnSchema),
  readAt: Schema.Number,
  error: Schema.String,
});
export type Snapshot = Schema.Schema.Type<typeof SnapshotSchema>;

export type BoardSummary = Pick<Snapshot, "total" | "columns" | "readAt">;

export const SessionKeySchema = Schema.Struct({
  key: Schema.String,
  source: Schema.String,
  pinned: Schema.Boolean,
  at: Schema.String,
});
export type SessionKey = Schema.Schema.Type<typeof SessionKeySchema>;

export const SessionKeysSchema = Schema.Struct({
  touched: Schema.Array(SessionKeySchema),
  current: Schema.optional(Schema.NullOr(SessionKeySchema)),
});

export const SessionActivityEventSchema = Schema.Struct({
  id: Schema.String,
  at: Schema.Number,
  action: Schema.String,
  entityId: Schema.String,
  taskKey: Schema.NullOr(Schema.String),
  changes: Schema.NullOr(Schema.Json),
});
export type SessionActivityEvent = Schema.Schema.Type<typeof SessionActivityEventSchema>;

export const SessionActivitySchema = Schema.Struct({
  events: Schema.Array(SessionActivityEventSchema),
  readAt: Schema.Number,
  error: Schema.String,
});
export type SessionActivity = Schema.Schema.Type<typeof SessionActivitySchema>;

export const SessionActivityInputSchema = Schema.Struct({
  directory: Schema.String,
  session: Schema.String,
  force: Schema.optional(Schema.Boolean),
});

export const SessionInputSchema = Schema.Struct({
  session: Schema.String,
});

export const PinInputSchema = Schema.Struct({
  session: Schema.String,
  key: Schema.String,
  pinned: Schema.Boolean,
});

export const InputSchema = Schema.Struct({
  directory: Schema.String,
  force: Schema.optional(Schema.Boolean),
});

export const DetailInputSchema = Schema.Struct({ directory: Schema.String, key: Schema.String });

export const BoardMoveInputSchema = Schema.Struct({
  directory: Schema.String,
  key: Schema.String,
  from: Schema.String,
  to: Schema.String,
});

export const BoardArchiveInputSchema = Schema.Struct({
  directory: Schema.String,
  key: Schema.String,
});

export const BoardTextEditSchema = Schema.Struct({
  value: Schema.String,
  expected: Schema.String,
});

export const BoardPriorityEditSchema = Schema.Struct({
  value: Schema.NullOr(Schema.String),
  expected: Schema.NullOr(Schema.String),
});

export const BoardEditInputSchema = Schema.Struct({
  directory: Schema.String,
  key: Schema.String,
  title: Schema.optional(BoardTextEditSchema),
  description: Schema.optional(BoardTextEditSchema),
  priority: Schema.optional(BoardPriorityEditSchema),
});

export const BoardWriteResultSchema = Schema.Struct({
  kind: Schema.Literals(["done", "failed"]),
  error: Schema.String,
  changedFields: Schema.optional(Schema.Array(Schema.String)),
  reason: Schema.optional(Schema.String),
});

export const ColumnsInputSchema = Schema.Struct({ directory: Schema.String, key: Schema.String });

export const ColumnsReadSchema = Schema.Struct({
  kind: Schema.Literals(["ready", "error"]),
  error: Schema.String,
  columns: Schema.Array(Schema.String),
});

export const HeldTaskNotesValueSchema = Schema.Literals(["off", "next-turn", "wake"]);
export type HeldTaskNotesValue = Schema.Schema.Type<typeof HeldTaskNotesValueSchema>;

export const HeldTaskNotesReadSchema = Schema.Struct({
  value: HeldTaskNotesValueSchema,
});
export type HeldTaskNotesRead = Schema.Schema.Type<typeof HeldTaskNotesReadSchema>;

export const HeldTaskNotesSetInputSchema = Schema.Struct({
  value: HeldTaskNotesValueSchema,
});

export const EmptyInputSchema = Schema.Struct({});

export const DetailReadSchema = Schema.Struct({
  kind: Schema.Literals(["ready", "incompatible", "missing", "error"]),
  error: Schema.String,
  views: Schema.NullOr(Schema.Unknown),
  task: Schema.NullOr(Schema.Unknown),
});

export const ViewsReadSchema = Schema.Struct({
  kind: Schema.Literals(["ready", "incompatible", "error"]),
  error: Schema.String,
  views: Schema.NullOr(Schema.Unknown),
});

export const ZinnSnapshot = Rpc.define({
  id: "zinn.snapshot",
  methods: {
    snapshot: {
      input: Schema.toStandardSchemaV1(InputSchema),
      output: Schema.toStandardSchemaV1(SnapshotSchema),
    },
    keys: {
      input: Schema.toStandardSchemaV1(SessionInputSchema),
      output: Schema.toStandardSchemaV1(SessionKeysSchema),
    },
    detail: {
      input: Schema.toStandardSchemaV1(DetailInputSchema),
      output: Schema.toStandardSchemaV1(DetailReadSchema),
    },
    views: {
      input: Schema.toStandardSchemaV1(InputSchema),
      output: Schema.toStandardSchemaV1(ViewsReadSchema),
    },
    pin: {
      input: Schema.toStandardSchemaV1(PinInputSchema),
      output: Schema.toStandardSchemaV1(SessionKeysSchema),
    },
    receipt: {
      input: Schema.toStandardSchemaV1(SessionActivityInputSchema),
      output: Schema.toStandardSchemaV1(SessionActivitySchema),
    },
    move: {
      input: Schema.toStandardSchemaV1(BoardMoveInputSchema),
      output: Schema.toStandardSchemaV1(BoardWriteResultSchema),
    },
    archive: {
      input: Schema.toStandardSchemaV1(BoardArchiveInputSchema),
      output: Schema.toStandardSchemaV1(BoardWriteResultSchema),
    },
    edit: {
      input: Schema.toStandardSchemaV1(BoardEditInputSchema),
      output: Schema.toStandardSchemaV1(BoardWriteResultSchema),
    },
    columns: {
      input: Schema.toStandardSchemaV1(ColumnsInputSchema),
      output: Schema.toStandardSchemaV1(ColumnsReadSchema),
    },
    heldTaskNotes: {
      input: Schema.toStandardSchemaV1(EmptyInputSchema),
      output: Schema.toStandardSchemaV1(HeldTaskNotesReadSchema),
    },
    setHeldTaskNotes: {
      input: Schema.toStandardSchemaV1(HeldTaskNotesSetInputSchema),
      output: Schema.toStandardSchemaV1(HeldTaskNotesReadSchema),
    },
  },
  events: {},
});

/** A key lookup over every task in a read, archived included. */
export function taskMap(tasks: ReadonlyArray<TaskEntry>): Map<string, TaskEntry> {
  const map = new Map<string, TaskEntry>();
  for (const task of tasks) {
    map.set(task.key, task);
  }
  return map;
}

/** A task lookup by stored task ID, for joining recorded activity to board rows. */
export function taskMapById(tasks: ReadonlyArray<TaskEntry>): Map<string, TaskEntry> {
  const map = new Map<string, TaskEntry>();
  for (const task of tasks) {
    if (task.id !== "") {
      map.set(task.id, task);
    }
  }
  return map;
}

/** Only tasks whose status is Active, which includes tasks in the Done column. */
export function activeTaskMap(tasks: ReadonlyMap<string, TaskEntry>): Map<string, TaskEntry> {
  return new Map([...tasks].filter(([, task]) => task.status === "Active"));
}
