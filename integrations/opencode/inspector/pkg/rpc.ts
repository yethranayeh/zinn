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
  key: Schema.String,
  title: Schema.String,
  status: Schema.String,
  column: Schema.String,
  columnCategory: Schema.NullOr(Schema.String),
  priority: Schema.NullOr(Schema.String),
  labels: Schema.Array(Schema.String),
  claim: Schema.NullOr(TaskClaimSchema),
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
});

export const SessionInputSchema = Schema.Struct({
  session: Schema.String,
});

export const InputSchema = Schema.Struct({
  directory: Schema.String,
  force: Schema.optional(Schema.Boolean),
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
  },
  events: {},
});

/** A key lookup over every task in a read, archived included. */
export function taskMap(tasks: readonly TaskEntry[]): Map<string, TaskEntry> {
  const map = new Map<string, TaskEntry>();
  for (const task of tasks) {
    map.set(task.key, task);
  }
  return map;
}

/** Only tasks whose status is Active, which includes tasks in the Done column. */
export function activeTaskMap(tasks: ReadonlyMap<string, TaskEntry>): Map<string, TaskEntry> {
  return new Map([...tasks].filter(([, task]) => task.status === "Active"));
}
