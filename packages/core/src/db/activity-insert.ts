import type { Activity, ActivityAction, ActivityEntityType, Bind } from "../types.js";
import type { Actor } from "../schemas/actor.js";
import type { Database } from "../sqlite/database.js";

import { v7 as uuidv7 } from "uuid";

import { DB_TABLE } from "../constant.js";

/** Raw SQLite activity row with `changes` stored as JSON text */
export type StoredActivity = Omit<Activity, "changes"> & { changes: string | null };

/** Entity-specific change payload before actor fields are attached */
export type ActivityRecord = {
  entityType: ActivityEntityType;
  entityId: string;
  action: ActivityAction;
  changes: Activity["changes"];
  createdAt: number;
};

/** Stored event fields capturing who made the change and what changed. */
export function activityRow(actor: Actor, record: ActivityRecord): Omit<Activity, "id"> {
  return {
    created_at: record.createdAt,
    actor_name: actor.name,
    actor_email: actor.email,
    actor_kind: actor.kind,
    actor_source: actor.source ?? null,
    actor_session_id: actor.sessionId ?? null,
    actor_thread_id: actor.threadId ?? null,
    actor_agent: actor.agent ?? null,
    actor_model: actor.model ?? null,
    actor_effort: actor.effort ?? null,
    actor_client: actor.client ?? null,
    actor_directory: actor.directory ?? null,
    entity_type: record.entityType,
    entity_id: record.entityId,
    action: record.action,
    changes: record.changes,
  };
}

/**
 * Stores an event through the given connection.
 * A schema upgrade records its event while the database is still opening, so this module never reads the open database.
 */
export function insertActivity(db: Database, props: Omit<Activity, "id">): Activity {
  const id = uuidv7();

  db.query<never, Bind<StoredActivity>>(
    `INSERT INTO
    ${DB_TABLE.activity} (
      id, created_at, actor_name, actor_email, actor_kind,
      actor_source, actor_session_id, actor_thread_id, actor_agent, actor_model, actor_effort, actor_client, actor_directory,
      entity_type, entity_id, action, changes
    ) VALUES (
      $id, $created_at, $actor_name, $actor_email, $actor_kind,
      $actor_source, $actor_session_id, $actor_thread_id, $actor_agent, $actor_model, $actor_effort, $actor_client, $actor_directory,
      $entity_type, $entity_id, $action, $changes
    );`,
  ).run({
    $id: id,
    $created_at: props.created_at,
    $actor_name: props.actor_name,
    $actor_email: props.actor_email,
    $actor_kind: props.actor_kind,
    $actor_source: props.actor_source,
    $actor_session_id: props.actor_session_id,
    $actor_thread_id: props.actor_thread_id,
    $actor_agent: props.actor_agent,
    $actor_model: props.actor_model,
    $actor_effort: props.actor_effort,
    $actor_client: props.actor_client,
    $actor_directory: props.actor_directory,
    $entity_type: props.entity_type,
    $entity_id: props.entity_id,
    $action: props.action,
    $changes: props.changes == null ? null : JSON.stringify(props.changes),
  });

  return { id, ...props };
}
