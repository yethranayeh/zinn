import type {
  ActivityChangedField,
  ActivityListInput,
  ActivityTaskIdentitiesInput,
} from "../schemas/activity.js";
import type { Activity } from "../types.js";
import type { ActivityTextMatch } from "./search.js";
import type { z } from "zod";

import { readFileIdentity } from "../database-path.js";
import { getDb, readSnapshot } from "../db.js";
import * as dbActivity from "../db/activity.js";
import * as dbColumn from "../db/column.js";
import * as dbProject from "../db/project.js";
import * as dbTask from "../db/task.js";
import { CoreError } from "../errors.js";
import { standardizeName } from "../lib.js";
import {
  activityIdSchema,
  activityIdSuffixLength,
  activityIdSuffixMark,
  activityFollowSchema,
  activityListSchema,
  activityTaskIdentitiesSchema,
} from "../schemas/activity.js";
import { parseClientChain } from "../schemas/actor.js";
import { parseTaskKey, validateTaskInput } from "../schemas/task.js";
import { timestampSchema } from "../schemas/timestamp.js";
import { getStorage } from "../storage.js";
import {
  getChangedLabelNames,
  getRecordedLabelNames,
  getRecordedNewValue,
  getRecordedNullableText,
  getRecordedTexts,
  isRecord,
} from "./recorded-changes.js";
import { findChangedText } from "./search.js";
import {
  attachActivityTaskKeys,
  attachTaskKey,
  findTaskByExactKey,
  getDeletedTaskSnapshots,
  requireSingleIdMatch,
} from "./shared.js";

export type ActivityTaskIdentity = {
  id: string;
  key: string;
  title: string;
  status: "active" | "archived" | "deleted";
};

/**
 * A follower takes a listing's filters without a limit.
 * `startingAfter` starts it right after that event in commit order instead of at the newest event.
 */
export type ActivityFollowInput = Omit<ActivityListInput, "limit">;

/**
 * Why a follower can read no further:
 * - `file_replaced`: the database path no longer leads to the file this process opened.
 * - `schema_changed`: another connection replaced tables or set another schema version,
 *    as a restore, a migration and a reindex do.
 */
export type ActivityFollowStop = "file_replaced" | "schema_changed";

/** Map of event ID to added/removed text when `includeMatches` is `true` */
type ActivityTextMatches = { matchesByEventId?: Map<string, Array<ActivityTextMatch>> };

export type ActivityFollower = {
  /** The matching events committed since the previous call, oldest first, or why no more can be read */
  poll: () =>
    | ({ events: Array<Activity> } & ActivityTextMatches)
    | { stopped: ActivityFollowStop; databasePath: string };
  /**
   * ID of the newest event read across polls (matching or not), if any.
   * Kept after the follower stops so it still points to that event.
   */
  readLastId: () => string | undefined;
  /**
   * Event ID to resume after, or `undefined` if none applies:
   * - Last read event while it still exists in the DB.
   * - Newest event at or before that event if a restore removed it, so only
   *    post-restore activity follows.
   * - Last read event unchecked after DB file replacement, since
   *    the old file is unreadable.
   */
  readContinueAfter: () => { id: string; isLastRead: boolean } | undefined;
};

type ActivityListProps = z.output<typeof activityListSchema>;

/** Events per batch when searching changed text—each batch loads a fresh in-memory FTS5 table. */
const CHANGED_TEXT_BATCH_SIZE = 1_000;
type ActivityTaskSelector = Pick<ActivityListInput, "taskKey" | "taskId" | "showDeleted">;
type ActivityProjectSelector = Pick<ActivityListInput, "projectKey" | "projectId" | "showDeleted">;

/** The last resolved project members, valid while the connection and its write marker stay the same */
let lastProjectMembers:
  | {
      connection: ReturnType<typeof getDb>;
      selector: string;
      writeMarker: string;
      members: dbActivity.ActivityMembers;
    }
  | undefined;

/** Resolves project members once for repeated reads of the same selection, such as a page and its navigation */
function getProjectMembers(selection: ActivityProjectSelector) {
  const connection = getDb();
  const selector = JSON.stringify([
    selection.projectKey,
    selection.projectId,
    selection.showDeleted === true,
  ]);
  const writeMarker = dbActivity.getWriteMarker();
  const isReusable =
    lastProjectMembers?.connection === connection &&
    lastProjectMembers.selector === selector &&
    lastProjectMembers.writeMarker === writeMarker;

  if (!isReusable) {
    lastProjectMembers = {
      connection,
      selector,
      writeMarker,
      members: resolveProjectMembers(selection),
    };
  }

  return lastProjectMembers!.members;
}

/** Finds the projects, columns and tasks whose events form the selected project history */
function resolveProjectMembers({
  projectKey,
  projectId,
  showDeleted,
}: ActivityProjectSelector): dbActivity.ActivityMembers {
  const projectIds = new Set<string>();
  if (projectId !== undefined) {
    projectIds.add(projectId);
  } else if (projectKey !== undefined) {
    const currentProject = dbProject.getByKey(projectKey);

    if (currentProject == null && showDeleted !== true) {
      throw new CoreError(`Project "${projectKey}" does not exist`, "missing", {
        entity: "project",
        key: projectKey,
      });
    }

    if (currentProject != null) {
      projectIds.add(currentProject.id);
    }

    if (showDeleted === true) {
      for (const id of dbActivity.getProjectIdsByRecordedKey(projectKey)) {
        projectIds.add(id);
      }
    }
  }

  const columnIds = new Set<string>();
  const taskIds = new Set<string>();

  for (const id of projectIds) {
    for (const entry of dbColumn.getAllByProjectId(id)) {
      columnIds.add(entry.id);
    }

    for (const entry of dbTask.getAllByProjectId(id, "all")) {
      taskIds.add(entry.id);
    }
  }

  const projectEvents = dbActivity.getAll({
    members: { projectIds: [...projectIds], columnIds: [], taskIds: [] },
  });
  for (const event of projectEvents) {
    for (const [field, ids] of [
      ["columns", columnIds],
      ["tasks", taskIds],
    ] as const) {
      const snapshots = event.changes?.[field];
      if (Array.isArray(snapshots)) {
        for (const snapshot of snapshots) {
          if (typeof snapshot?.id === "string") {
            ids.add(snapshot.id);
          }
        }
      }
    }
  }

  for (const id of dbActivity.getColumnIdsCreatedInProjects([...projectIds])) {
    columnIds.add(id);
  }

  // Column UUIDs establish ownership even when a task was deleted before its project.
  for (const id of dbActivity.getTaskIdsRecordedInColumns([...columnIds])) {
    taskIds.add(id);
  }

  return { projectIds: [...projectIds], columnIds: [...columnIds], taskIds: [...taskIds] };
}

/** Task keys in the stored form, such as APP-1 for app-1 */
function toStoredTaskKeys(taskKeys: Array<string>) {
  return taskKeys.map((key) => {
    const { projectKey, taskNumber } = parseTaskKey(key)!;
    return `${projectKey}-${taskNumber}`;
  });
}

function resolveTaskHistory({ taskKey, taskId, showDeleted }: ActivityTaskSelector) {
  const identities = new Map<string, ActivityTaskIdentity>();
  const projectDeletionIds: Array<string> = [];
  let currentTask = taskKey === undefined ? null : findTaskByExactKey(taskKey);
  if (taskId !== undefined) {
    const taskById = dbTask.getById(taskId);
    currentTask = taskById == null ? null : attachTaskKey(taskById);
  }

  const selectsCurrentTask = taskKey !== undefined && showDeleted !== true;
  if (selectsCurrentTask && currentTask == null) {
    throw new CoreError(`Task "${taskKey}" does not exist`, "missing", {
      entity: "task",
      key: taskKey,
    });
  }

  if (currentTask != null) {
    identities.set(currentTask.id, {
      id: currentTask.id,
      key: currentTask.key,
      title: currentTask.title,
      status: currentTask.archived_at == null ? "active" : "archived",
    });
  }

  if (selectsCurrentTask) {
    return { identities: [...identities.values()], projectDeletionIds };
  }

  const snapshots = getDeletedTaskSnapshots(
    taskId === undefined ? { taskKeys: [taskKey!] } : { taskIds: [taskId] },
  );
  for (const { event, identity } of snapshots) {
    if (!identities.has(identity.id)) {
      identities.set(identity.id, identity);
    }
    if (event.entity_type === "project") {
      projectDeletionIds.push(event.id);
    }
  }

  return { identities: [...identities.values()], projectDeletionIds };
}

type RecordedValues = Partial<Record<ActivityChangedField, Array<string | number | null>>>;

function getRecordedColumnNames(value: unknown): Array<string> {
  if (!isRecord(value) || typeof value.name !== "string") {
    return [];
  }

  return [value.name];
}

function getRecordedDeadline(value: unknown): Array<number | null> {
  const parsed = timestampSchema.nullable().safeParse(value);
  return parsed.success ? [parsed.data] : [];
}

/**
 * The values a task event records as the new value of each filterable field.
 * Changes are parsed from stored JSON, so unrecognized shapes yield no values.
 */
function getRecordedValues(event: Activity): RecordedValues {
  if (event.entity_type !== "task") {
    return {};
  }

  const changes = event.changes;
  switch (event.action) {
    case "create":
      return {
        column: getRecordedColumnNames(changes?.column),
        priority: getRecordedNullableText(changes?.priority),
        labels: getRecordedLabelNames(changes?.labels),
        title: typeof changes?.title === "string" ? [changes.title] : [],
        description: getRecordedNullableText(changes?.description),
        due_at: getRecordedDeadline(changes?.due_at),
      };
    case "move":
      return { column: getRecordedColumnNames(getRecordedNewValue(changes?.column)) };
    case "edit": {
      const newTitle = getRecordedNewValue(changes?.title);
      return {
        priority: getRecordedNullableText(getRecordedNewValue(changes?.priority)),
        labels: getChangedLabelNames(changes?.labels, "added"),
        title: typeof newTitle === "string" ? [newTitle] : [],
        description: getRecordedNullableText(getRecordedNewValue(changes?.description)),
        due_at: getRecordedDeadline(getRecordedNewValue(changes?.due_at)),
      };
    }
    default:
      return {};
  }
}

/**
 * The query, candidate fetch and event filter that a listing input selects.
 * Throws when it selects a project or task that does not exist.
 */
function prepareSelection(props: ActivityListProps) {
  const query: dbActivity.ActivityQuery = {
    sessionId: props.sessionId,
    excludeSessionId: props.excludeSessionId,
    threadId: props.threadId,
    since: props.since,
    until: props.until,
    actions: props.actions,
    before: props.startingAfter === undefined ? undefined : activity.getById(props.startingAfter),
  };
  let fetchCandidates = (input: dbActivity.ActivityQuery) => dbActivity.getAll(input);

  if (props.projectKey !== undefined || props.projectId !== undefined) {
    query.members = getProjectMembers(props);
  } else if (props.taskKey !== undefined || props.taskId !== undefined) {
    const { identities, projectDeletionIds } = resolveTaskHistory(props);
    const taskIds =
      props.taskId === undefined ? identities.map((identity) => identity.id) : [props.taskId];

    fetchCandidates = (input) => dbActivity.getAllForTasks(taskIds, projectDeletionIds, input);
  }

  const changedValues = new Map<ActivityChangedField, Set<string | null | undefined>>();
  for (const { field, value } of props.changed ?? []) {
    const values = changedValues.get(field) ?? new Set<string | null | undefined>();
    values.add(value == null ? value : standardizeName(value));
    changedValues.set(field, values);
  }

  const changedFields = [...changedValues];

  const matchesClient = (event: Activity) => {
    if (props.client === undefined) {
      return true;
    }

    return parseClientChain(event.actor_client).some(
      ({ name }) => name === props.client || name.startsWith(`${props.client}:`),
    );
  };

  const matchesChanges = (event: Activity) => {
    const recordedValues = getRecordedValues(event);

    return changedFields.every(([field, values]) => {
      const newValues = recordedValues[field] ?? [];
      const hasRemovedLabels =
        field === "labels" &&
        event.entity_type === "task" &&
        event.action === "edit" &&
        getChangedLabelNames(event.changes?.labels, "removed").length > 0;
      const matchesAnyChange = values.has(undefined) && (newValues.length > 0 || hasRemovedLabels);

      return (
        matchesAnyChange ||
        newValues.some(
          (value) =>
            typeof value !== "number" && values.has(value === null ? null : standardizeName(value)),
        )
      );
    });
  };

  // An identical query given twice yields its excerpts once.
  const queries = [...new Set(props.changedText ?? [])];

  /** Matching candidates and the added/removed text for each */
  const selectMatches = (candidates: Array<Activity>) => {
    const events = candidates.filter((event) => matchesClient(event) && matchesChanges(event));
    if (queries.length === 0) {
      return { events, textMatches: new Map<string, Array<ActivityTextMatch>>() };
    }

    const textMatches = findChangedText(
      new Map(events.map((event) => [event.id, getRecordedTexts(event)])),
      queries,
    );
    return { events: events.filter((event) => textMatches.has(event.id)), textMatches };
  };

  const attachTextMatches = (
    events: Array<Activity>,
    textMatches: ReadonlyMap<string, Array<ActivityTextMatch>>,
  ): ActivityTextMatches => {
    if (props.includeMatches !== true) {
      return {};
    }

    return {
      matchesByEventId: new Map(events.map((event) => [event.id, textMatches.get(event.id) ?? []])),
    };
  };

  return { query, fetchCandidates, selectMatches, attachTextMatches };
}

export const activity = {
  getAll: (
    input: ActivityListInput = {},
  ): { events: Array<Activity>; hasMore: boolean; nextCursor?: string } & ActivityTextMatches => {
    const props = validateTaskInput(activityListSchema, input);
    return readSnapshot(() => {
      const { query, fetchCandidates, selectMatches, attachTextMatches } = prepareSelection(props);

      if (props.limit === undefined) {
        const { events, textMatches } = selectMatches(fetchCandidates(query));
        return { events, hasMore: false, ...attachTextMatches(events, textMatches) };
      }

      const matchingEvents: Array<Activity> = [];
      const textMatches = new Map<string, Array<ActivityTextMatch>>();
      const matchesNeeded = props.limit + 1;
      query.limit =
        props.changedText === undefined
          ? matchesNeeded
          : Math.max(matchesNeeded, CHANGED_TEXT_BATCH_SIZE);

      while (matchingEvents.length < matchesNeeded) {
        const candidates = fetchCandidates(query);
        const selected = selectMatches(candidates);

        for (const event of selected.events) {
          matchingEvents.push(event);
          const eventMatches = selected.textMatches.get(event.id);
          if (eventMatches !== undefined) {
            textMatches.set(event.id, eventMatches);
          }
          if (matchingEvents.length === matchesNeeded) {
            break;
          }
        }

        if (candidates.length < query.limit) {
          break;
        }
        query.before = candidates.at(-1)!;
      }

      const events = matchingEvents.slice(0, props.limit);
      const matches = attachTextMatches(events, textMatches);
      if (matchingEvents.length <= props.limit) {
        return { events, hasMore: false, ...matches };
      }

      // Events never change position, so the last event's ID continues the list
      return { events, hasMore: true, nextCursor: events.at(-1)!.id, ...matches };
    });
  },
  /**
   * Follows the activity that other connections commit from this point onward, or after the
   *  `startingAfter` event, in commit order. Only reads.
   * Each poll reads inside one short transaction, so no read transaction stays open between polls
   *  and SQLite can keep resetting the WAL file.
   * @see https://www.sqlite.org/wal.html#avoiding_excessively_large_wal_files
   */
  follow: (input: ActivityFollowInput = {}): ActivityFollower => {
    const { startingAfter, ...props } = validateTaskInput(activityFollowSchema, input);
    const { databasePath } = getStorage();
    const databaseFile = readFileIdentity(databasePath);
    const { schemaMarker, ...initial } = readSnapshot(() => {
      prepareSelection(props);
      const position =
        startingAfter === undefined
          ? dbActivity.readLastPosition()
          : dbActivity.readPosition(activity.getById(startingAfter).id);

      return {
        // Unknown when starting after an event, so the first poll reads what followed it.
        dataVersion: startingAfter === undefined ? dbActivity.readDataVersion() : undefined,
        position,
        lastRead: dbActivity.getEventAtPosition(position),
        schemaMarker: dbActivity.readSchemaMarker(),
      };
    });
    let { dataVersion, position, lastRead } = initial;

    return {
      poll: () => {
        if (readFileIdentity(databasePath) !== databaseFile) {
          return { stopped: "file_replaced", databasePath };
        }

        return readSnapshot(() => {
          const currentVersion = dbActivity.readDataVersion();
          if (currentVersion === dataVersion) {
            return { events: [] };
          }
          dataVersion = currentVersion;

          if (dbActivity.readSchemaMarker() !== schemaMarker) {
            return { stopped: "schema_changed", databasePath };
          }

          const { query, fetchCandidates, selectMatches, attachTextMatches } =
            prepareSelection(props);
          query.afterPosition = position;
          position = dbActivity.readLastPosition();
          lastRead = dbActivity.getEventAtPosition(position);

          const { events, textMatches } = selectMatches(fetchCandidates(query));
          return { events, ...attachTextMatches(events, textMatches) };
        });
      },
      readLastId: () => lastRead?.id,
      readContinueAfter: () => {
        if (lastRead === undefined) {
          return undefined;
        }
        const { id, created_at } = lastRead;
        if (readFileIdentity(databasePath) !== databaseFile) {
          return { id, isLastRead: true };
        }
        return readSnapshot(() => {
          if (dbActivity.hasEvent(id)) {
            return { id, isLastRead: true };
          }
          const newestBefore = dbActivity.getNewestIdCreatedBy(created_at);
          return newestBefore === undefined ? undefined : { id: newestBefore, isLastRead: false };
        });
      },
    };
  },
  /**
   * Finds one event by its full ID, a left prefix, or the suffix mark followed by its last digits.
   * A bare reference as long as that suffix could be either, so it matches both ways.
   */
  getById: (id: string) => {
    const reference = validateTaskInput(activityIdSchema, id);
    const isSuffix = reference.startsWith(activityIdSuffixMark);
    const readsBothWays = !isSuffix && reference.length === activityIdSuffixLength;
    const matches = readSnapshot(() => {
      const prefixMatches = isSuffix ? [] : dbActivity.getByIdPrefix(reference);
      const suffixMatches =
        isSuffix || readsBothWays
          ? dbActivity.getByIdSuffix(
              isSuffix ? reference.slice(activityIdSuffixMark.length) : reference,
            )
          : [];
      const byId = new Map([...prefixMatches, ...suffixMatches].map((event) => [event.id, event]));
      return [...byId.values()].sort((left, right) => (left.id < right.id ? -1 : 1));
    });
    return requireSingleIdMatch("activity", id, matches);
  },
  getIds: dbActivity.getIds,
  /** The events with the key of the task each one is about, as hooks receive them */
  attachTaskKeys: (events: Array<Activity>) => readSnapshot(() => attachActivityTaskKeys(events)),
  getTaskIdentities: (input: string | ActivityTaskSelector) => {
    const props = validateTaskInput(
      activityListSchema,
      typeof input === "string" ? { taskKey: input } : input,
    );

    return readSnapshot(() => resolveTaskHistory(props).identities);
  },
  /** Existing tasks, active and archived, matching any given ID or key. Reads no history. */
  getCurrentTaskIdentities: (input: ActivityTaskIdentitiesInput): Array<ActivityTaskIdentity> => {
    const props = validateTaskInput(activityTaskIdentitiesSchema, input);
    const taskIds = props.taskIds ?? [];
    const keys = toStoredTaskKeys(props.taskKeys ?? []);
    if (taskIds.length === 0 && keys.length === 0) {
      return [];
    }

    return readSnapshot(() => {
      const rows = [
        ...(taskIds.length === 0 ? [] : dbTask.getAllByIds(taskIds)),
        ...(keys.length === 0 ? [] : dbTask.getAllByKeys(keys)),
      ];
      const identities = new Map<string, ActivityTaskIdentity>();

      for (const { project_key, ...row } of rows) {
        const item = attachTaskKey(row, project_key);
        identities.set(item.id, {
          id: item.id,
          key: item.key,
          title: item.title,
          status: item.archived_at == null ? "active" : "archived",
        });
      }

      return [...identities.values()];
    });
  },
  /** Deleted tasks matching any given ID or key, each with its newest recorded snapshot. */
  getDeletedTaskIdentities: (input: ActivityTaskIdentitiesInput): Array<ActivityTaskIdentity> => {
    const props = validateTaskInput(activityTaskIdentitiesSchema, input);
    const taskIds = props.taskIds ?? [];
    const taskKeys = toStoredTaskKeys(props.taskKeys ?? []);
    if (taskIds.length === 0 && taskKeys.length === 0) {
      return [];
    }

    const identities = new Map<string, ActivityTaskIdentity>();
    for (const { identity } of getDeletedTaskSnapshots({ taskIds, taskKeys })) {
      if (!identities.has(identity.id)) {
        identities.set(identity.id, identity);
      }
    }

    return [...identities.values()];
  },
};
