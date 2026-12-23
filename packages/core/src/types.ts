import type { ActivityAction, ActivityEntityType } from "./schemas/activity.js";
import type { ActorKind } from "./schemas/actor.js";
import type { ColumnCategory } from "./schemas/column.js";
import type { LabelColor } from "./schemas/label.js";
import type { RelationCreateInput } from "./schemas/relation.js";
import type { TaskPriority } from "./schemas/task.js";

export type { ActivityAction, ActivityEntityType } from "./schemas/activity.js";
export type { LabelColor } from "./schemas/label.js";
export type { TaskPriority } from "./schemas/task.js";
export type { ColumnCategory } from "./schemas/column.js";
export type { Actor, ActorKind } from "./schemas/actor.js";

// https://www.typescriptlang.org/docs/handbook/2/template-literal-types.html
type BoundProperty<P extends string> = `$${P}`;
// https://www.typescriptlang.org/docs/handbook/2/mapped-types.html
export type Bind<T, K extends string & keyof T = string & keyof T> = {
  [Property in K as BoundProperty<Property>]: T[Property];
};

export type WithId<T extends { id: string }> = Pick<T, "id"> & Partial<Omit<T, "id">>;

export type Project = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  task_count: number;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
};

export type Task = {
  id: string;
  project_id: string;
  column_id: string;
  number: number;
  title: string;
  description: string | null;
  task_order: string;
  priority: TaskPriority | null;
  due_at: number | null;
  comment_count: number;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
};

/** The stored claim on a task */
export type TaskClaimRecord = {
  task_id: string;
  actor_kind: ActorKind;
  actor_name: string | null;
  actor_session_id: string | null;
  actor_thread_id: string | null;
  claimed_at: number;
  renewed_at: number;
  worked_at: number;
  lease_ms: number;
};

/** A task's claim as read at call time */
export type TaskClaim = { state: "live" | "expired" } & Omit<TaskClaimRecord, "task_id"> & {
    expires_at: number;
  };

/** Someone else's live claim, with the key of the claimed task */
export type OthersClaim = { key: string } & Omit<
  TaskClaimRecord,
  "task_id" | "renewed_at" | "worked_at" | "lease_ms"
> & { expires_at: number };

/** Someone else's live claim made from the caller's directory */
export type NearbyClaim = OthersClaim;

/** Set when a write released someone else's live claim */
export type ReleasedClaim = { releasedClaim?: OthersClaim };

/** Set when someone else holds a live claim on the task a write concerns */
export type HeldTaskClaim = { othersClaim?: OthersClaim };

/** A task with its readable key, before its claim is read. */
export type KeyedTask = Task & { key: string };

export type TaskWithKey = KeyedTask & { claim: TaskClaim | null };

export type TaskChange = { task: TaskWithKey; changed: boolean } & ReleasedClaim;
export type TaskClaimChange = TaskChange & { resumedExpiredClaim: boolean };

export type KeyedTaskChange = { task: KeyedTask; changed: boolean } & ReleasedClaim;

export type ColumnChange = { column: Column; changed: boolean };

export type ProjectChange = { project: Project; changed: boolean };

export type LabelChange = { label: Label; changed: boolean };

export type CommentChange = { comment: CommentWithKey; changed: boolean } & HeldTaskClaim;

export type TaskRelationType = RelationCreateInput["relation_type"];
export type TaskRelation = {
  id: string;
  source_task_id: string;
  target_task_id: string;
  relation_type: TaskRelationType;
  created_at: number;
};

export type Column = {
  id: string;
  project_id: string;
  name: string;
  column_order: string;
  category?: ColumnCategory;
};

export type Label = {
  id: string;
  name: string;
  description: string | null;
  color: LabelColor;
};

export type Comment = {
  id: string;
  task_id: string;
  number: number;
  text: string;
  created_at: number;
  updated_at: number;
};

export type CommentWithKey = Comment & { key: string };

export type Activity = {
  id: string;
  created_at: number;
  actor_name: string | null;
  actor_email: string | null;
  actor_kind: ActorKind;
  actor_source: string | null;
  actor_session_id: string | null;
  actor_thread_id: string | null;
  actor_agent: string | null;
  actor_model: string | null;
  actor_effort: string | null;
  actor_client: string | null;
  actor_directory: string | null;
  entity_type: ActivityEntityType;
  entity_id: string;
  action: ActivityAction;
  changes: Record<string, unknown> | null;
};

export type TaskAttribution = Pick<
  Activity,
  | "id"
  | "created_at"
  | "actor_name"
  | "actor_email"
  | "actor_kind"
  | "actor_source"
  | "actor_session_id"
  | "actor_thread_id"
  | "actor_agent"
  | "actor_model"
  | "actor_effort"
  | "actor_client"
  | "actor_directory"
>;

export type TaskBlamedValue<T> = { value: T; attribution: TaskAttribution | null };
export type TaskBlame = {
  task: Pick<TaskWithKey, "id" | "key">;
  fields: {
    title: TaskBlamedValue<string>;
    column: TaskBlamedValue<Pick<Column, "id" | "name">>;
    priority: TaskBlamedValue<TaskPriority | null>;
    due_at: TaskBlamedValue<number | null>;
    labels: TaskBlamedValue<Array<Pick<Label, "id" | "name">>>;
    parent: TaskBlamedValue<Pick<TaskWithKey, "id" | "key"> | null>;
  };
  relations: Array<{
    id: string;
    type: TaskRelationType;
    direction: "outgoing" | "incoming" | null;
    task: Pick<TaskWithKey, "id" | "key">;
    attribution: TaskAttribution | null;
  }>;
  description: Array<{ line: number; text: string; attribution: TaskAttribution | null }>;
};
