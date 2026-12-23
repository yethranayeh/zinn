import type { Actor } from "../schemas/actor.js";
import type { TaskLabelInput } from "../schemas/label.js";
import type {
  TaskCreateInput,
  TaskEditInput,
  TaskListInput,
  TaskNextInput,
  TaskPageInput,
  TaskSearchInput,
  TaskOrderManyInput,
} from "../schemas/task.js";
import type {
  KeyedTask,
  KeyedTaskChange,
  OthersClaim,
  Project,
  ReleasedClaim,
  Task,
  TaskChange,
  TaskWithKey,
} from "../types.js";
import type { TaskSearchMatch } from "./search.js";
import type { OrderPlacement } from "./shared.js";

import { generateKeyBetween } from "fractional-indexing";
import { v7 as uuidv7 } from "uuid";

import { readSnapshot, writeTransaction } from "../db.js";
import * as dbActivity from "../db/activity.js";
import * as dbClaim from "../db/claim.js";
import * as dbColumn from "../db/column.js";
import * as dbProject from "../db/project.js";
import * as dbRelation from "../db/relation.js";
import * as dbSearch from "../db/search.js";
import * as dbTaskLabel from "../db/task-label.js";
import * as dbTask from "../db/task.js";
import { CoreError } from "../errors.js";
import { actorSchema } from "../schemas/actor.js";
import { CLOSED_COLUMN_CATEGORIES } from "../schemas/column.js";
import { taskLabelSchema } from "../schemas/label.js";
import {
  validateTaskInput,
  taskCreateSchema,
  taskEditSchema,
  taskListSchema,
  taskNextSchema,
  taskSearchSchema,
  taskOrderManySchema,
  taskDeleteManySchema,
} from "../schemas/task.js";
import { taskPageSchema } from "../schemas/task.js";
import { rethrowSearchError } from "../search-error.js";
import { decodeTaskCursor, encodeTaskCursor } from "../task-cursor.js";
import { relation } from "./relation.js";
import { getSearchMatches, getSearchMatchExpression } from "./search.js";
import {
  attachChangeClaims,
  attachClaim,
  attachClaims,
  getTaskByKey,
  matchClaimHolder,
  readTaskByKey,
  findTaskByExactKey,
  attachTaskKey,
  resolveLabels,
  recordTaskActivity,
  updateTaskSearchRecord,
  describeRelation,
  getInsertionIndex,
  requireColumnByName,
  missingColumnError,
  findByName,
  resolveDescription,
  requireExpectedValues,
} from "./shared.js";
import { blameTask } from "./task-blame.js";
import { releaseTaskClaim, taskClaim } from "./task-claim.js";

const guardedTaskFields = ["title", "description", "priority", "due_at"] as const;

function filterTasksByLabels<T extends Pick<Task, "id">>(
  tasks: Array<T>,
  labelNames: Array<string> = [],
) {
  if (labelNames.length === 0) {
    return tasks;
  }

  const labels = resolveLabels(labelNames);
  const taskIdsByLabel = labels.map(
    (labelMatch) => new Set(dbTaskLabel.getTaskIdsByLabelId(labelMatch.id)),
  );

  return tasks.filter((taskMatch) => taskIdsByLabel.every((taskIds) => taskIds.has(taskMatch.id)));
}

function getTaskListColumnIds(columnName: string | undefined, project: Project | undefined) {
  if (columnName === undefined) {
    return undefined;
  }

  if (project !== undefined) {
    const columns = dbColumn.getAllByProjectId(project.id);
    return [requireColumnByName(project, columns, columnName).columnMatch.id];
  }

  const projects = dbProject
    .getAll()
    .sort((left, right) => left.key.localeCompare(right.key, "en"));
  const columnsByProject = projects.map(({ id }) => dbColumn.getAllByProjectId(id));
  const matchingColumnIds: Array<string> = [];

  for (const columns of columnsByProject) {
    const columnMatch = findByName(columns, columnName);
    if (columnMatch !== undefined) {
      matchingColumnIds.push(columnMatch.id);
    }
  }

  if (matchingColumnIds.length === 0) {
    throw missingColumnError(columnName, columnsByProject.flat());
  }

  return matchingColumnIds;
}

function filterTasksByColumn<T extends Pick<Task, "column_id">>(
  tasks: Array<T>,
  columnName: string | undefined,
  project: Project | undefined,
) {
  if (columnName === undefined) {
    return tasks;
  }

  const columnIds = new Set(getTaskListColumnIds(columnName, project));
  return tasks.filter((taskMatch) => columnIds.has(taskMatch.column_id));
}

function requireProject(projectKey: string) {
  const taskProject = dbProject.getByKey(projectKey);

  if (taskProject == null) {
    throw new CoreError(`Project with key "${projectKey}" does not exist`, "missing", {
      entity: "project",
      key: projectKey,
    });
  }

  return taskProject;
}

function resolveTaskListSelection(props: TaskListInput) {
  const taskProject = props.projectKey === undefined ? undefined : requireProject(props.projectKey);

  const labelIds =
    props.labelNames === undefined || props.labelNames.length === 0
      ? []
      : resolveLabels(props.labelNames).map((labelMatch) => labelMatch.id);
  const query: Omit<dbTask.TaskListQuery, "limit"> = {
    projectId: taskProject?.id,
    archive: props.archive,
    state: props.state,
    labelIds,
    columnIds: getTaskListColumnIds(props.columnName, taskProject),
    dueSince: props.dueSince,
    dueUntil: props.dueUntil,
    sort: props.sort,
  };

  return query;
}

function resolveClaimSelection(
  props: Pick<TaskListInput, "claimed" | "unclaimed" | "claimedBy">,
): dbClaim.ClaimSelection {
  const { claimedBy } = props;
  if (claimedBy === undefined) {
    return {
      claimReadAt: props.claimed || props.unclaimed ? Date.now() : undefined,
      unclaimed: props.unclaimed,
    };
  }

  const claimReadAt = Date.now();
  const candidates = dbClaim.getLiveClaimHolderCandidates(claimReadAt, claimedBy);
  const matches =
    typeof claimedBy === "string"
      ? candidates
      : candidates.filter((claim) => matchClaimHolder(claim, claimedBy) === "holder");

  return { claimReadAt, holderTaskIds: matches.map((claim) => claim.task_id) };
}

function filterTasksByDeadline<T extends Pick<Task, "due_at">>(
  tasks: Array<T>,
  bounds: { dueSince?: number; dueUntil?: number },
) {
  if (bounds.dueSince === undefined && bounds.dueUntil === undefined) {
    return tasks;
  }

  return tasks.filter((taskMatch) => {
    const deadline = taskMatch.due_at;
    return (
      deadline !== null &&
      (bounds.dueSince === undefined || deadline >= bounds.dueSince) &&
      (bounds.dueUntil === undefined || deadline <= bounds.dueUntil)
    );
  });
}

type NewTaskRelation = NonNullable<TaskCreateInput["relations"]>[number];

/** Deduplicates identical requests and rejects different types for one resolved target. */
function uniqueRelationRequests(requests: Array<NewTaskRelation>) {
  const uniqueRequests = new Map<string, NewTaskRelation>();

  for (const request of requests) {
    const target = getTaskByKey(request.targetTaskKey);
    const previous = uniqueRequests.get(target.id);

    if (previous !== undefined && previous.relation_type !== request.relation_type) {
      throw new CoreError(`Conflicting relation types for task "${target.key}"`, "input", {
        entity: "relation",
        key: target.key,
        field: ["relations"],
      });
    }
    uniqueRequests.set(target.id, request);
  }

  return [...uniqueRequests.values()];
}

type TaskOrderProps =
  | {
      taskKey: string;
      // TODO: maybe consider replacing with neutral words too?
      direction: "top" | "up" | "down" | "bottom";
      targetTaskKey?: never;
    }
  | {
      taskKey: string;
      direction: "before" | "after";
      targetTaskKey: string;
    };

const neutralTaskDirections = {
  top: "first",
  up: "previous",
  down: "next",
  bottom: "last",
} as const;

function orderTask(props: TaskOrderProps, actor: Actor): KeyedTaskChange {
  const { taskKey, direction } = props;
  const taskMatch = getTaskByKey(taskKey);

  if (taskMatch.archived_at != null) {
    throw new CoreError(`Archived task "${taskKey}" cannot be reordered`, "conflict", {
      entity: "task",
      key: taskMatch.key,
      reason: "archived",
    });
  }

  const allTasks = dbTask.getAllByColumnId(taskMatch.column_id);
  const taskIndex = allTasks.findIndex((candidate) => candidate.id === taskMatch.id);
  const otherTasks = allTasks.filter((candidate) => candidate.id !== taskMatch.id);
  let placement: OrderPlacement;

  switch (direction) {
    case "top":
    case "up":
    case "down":
    case "bottom":
      placement = { direction: neutralTaskDirections[direction] };
      break;
    case "before":
    case "after": {
      const targetTask = getTaskByKey(props.targetTaskKey);

      if (targetTask.id === taskMatch.id) {
        return { task: taskMatch, changed: false };
      }

      if (targetTask.project_id !== taskMatch.project_id) {
        throw new CoreError(
          `Tasks "${taskKey}" and "${props.targetTaskKey}" must be in the same project`,
          "conflict",
          { entity: "task", key: taskMatch.key, reason: "different_project" },
        );
      }

      if (targetTask.column_id !== taskMatch.column_id) {
        throw new CoreError(
          `Tasks "${taskKey}" and "${props.targetTaskKey}" must be in the same column`,
          "conflict",
          { entity: "task", key: taskMatch.key, reason: "different_column" },
        );
      }

      if (targetTask.archived_at != null) {
        throw new CoreError(
          `Archived task "${props.targetTaskKey}" cannot be an ordering target`,
          "conflict",
          { entity: "task", key: targetTask.key, reason: "archived" },
        );
      }

      const targetIndex = allTasks.findIndex((candidate) => candidate.id === targetTask.id);
      placement = { direction, targetIndex };
      break;
    }
  }

  const insertionIndex = getInsertionIndex(allTasks.length, taskIndex, placement);

  if (insertionIndex === taskIndex) {
    return { task: taskMatch, changed: false };
  }

  const futurePrevTask = otherTasks[insertionIndex - 1] ?? null;
  const futureNextTask = otherTasks[insertionIndex] ?? null;
  const now = Date.now();

  recordTaskActivity(actor, {
    taskId: taskMatch.id,
    action: "order",
    changes: null,
    createdAt: now,
  });

  return {
    task: {
      ...dbTask.update({
        id: taskMatch.id,
        task_order: generateKeyBetween(
          futurePrevTask?.task_order ?? null,
          futureNextTask?.task_order ?? null,
        ),
        updated_at: now,
      })!,
      key: taskMatch.key,
    },
    changed: true,
  };
}

type TaskMoveProps = { taskKey: string; targetColumn: string; fromColumn?: string };

function moveTask(props: TaskMoveProps, actor: Actor): KeyedTaskChange {
  const taskMatch = getTaskByKey(props.taskKey);

  if (taskMatch.archived_at != null) {
    throw new CoreError(`Archived task "${props.taskKey}" cannot be moved`, "conflict", {
      entity: "task",
      key: taskMatch.key,
      reason: "archived",
    });
  }

  const projectMatch = dbProject.getById(taskMatch.project_id)!;
  const projectColumns = dbColumn.getAllByProjectId(taskMatch.project_id);
  const { columnMatch } = requireColumnByName(projectMatch, projectColumns, props.targetColumn);
  const currentColumn = projectColumns.find((column) => column.id === taskMatch.column_id)!;

  if (props.fromColumn !== undefined) {
    const { columnMatch: expectedColumn } = requireColumnByName(
      projectMatch,
      projectColumns,
      props.fromColumn,
    );
    const hasLeftExpectedColumn = expectedColumn.id !== currentColumn.id;

    if (hasLeftExpectedColumn) {
      throw new CoreError(
        `${taskMatch.key} is in ${currentColumn.name}, not ${expectedColumn.name}`,
        "conflict",
        {
          entity: "task",
          key: taskMatch.key,
          reason: "column_changed",
          expectedColumn: expectedColumn.name,
          actualColumn: currentColumn.name,
        },
      );
    }
  }

  if (columnMatch.id === taskMatch.column_id) {
    return { task: taskMatch, changed: false };
  }

  const lastTask = dbTask.getLastByColumnId(columnMatch.id);
  const order = generateKeyBetween(lastTask?.task_order ?? null, null);
  const now = Date.now();
  const isClosingMove = CLOSED_COLUMN_CATEGORIES.some(
    (category) => category === columnMatch.category,
  );
  const isReviewMove = columnMatch.category === "review";

  let releasedClaim: OthersClaim | undefined;

  if (isClosingMove) {
    releasedClaim = releaseTaskClaim(taskMatch, actor, "closed", now);
  } else if (isReviewMove) {
    releasedClaim = releaseTaskClaim(taskMatch, actor, "review", now);
  }

  recordTaskActivity(actor, {
    taskId: taskMatch.id,
    action: "move",
    changes: {
      column: [
        { id: currentColumn.id, name: currentColumn.name },
        { id: columnMatch.id, name: columnMatch.name },
      ],
    },
    createdAt: now,
  });

  const movedTask = dbTask.update({
    id: taskMatch.id,
    column_id: columnMatch.id,
    task_order: order,
    updated_at: now,
  })!;

  return {
    task: { ...movedTask, key: taskMatch.key },
    changed: true,
    ...(releasedClaim && { releasedClaim }),
  };
}

function archiveTask(taskKey: string, actor: Actor): KeyedTaskChange {
  const taskMatch = getTaskByKey(taskKey);

  if (taskMatch.archived_at != null) {
    return { task: taskMatch, changed: false };
  }

  const now = Date.now();
  const releasedClaim = releaseTaskClaim(taskMatch, actor, "archive", now);
  recordTaskActivity(actor, {
    taskId: taskMatch.id,
    action: "archive",
    changes: null,
    createdAt: now,
  });

  const archivedTask = dbTask.update({ id: taskMatch.id, updated_at: now, archived_at: now })!;

  return {
    task: { ...archivedTask, key: taskMatch.key },
    changed: true,
    ...(releasedClaim && { releasedClaim }),
  };
}

/** The task of a single move or archive, with the claim it released */
function attachReleasedClaim({
  task: taskMatch,
  releasedClaim,
}: KeyedTaskChange): TaskWithKey & ReleasedClaim {
  return { ...attachClaim(taskMatch), ...(releasedClaim && { releasedClaim }) };
}

function unarchiveTask(taskKey: string, actor: Actor): KeyedTaskChange {
  const taskMatch = getTaskByKey(taskKey);

  if (taskMatch.archived_at == null) {
    return { task: taskMatch, changed: false };
  }

  const lastTask = dbTask.getLastByColumnId(taskMatch.column_id);
  const order = generateKeyBetween(lastTask?.task_order ?? null, null);
  const now = Date.now();

  recordTaskActivity(actor, {
    taskId: taskMatch.id,
    action: "unarchive",
    changes: null,
    createdAt: now,
  });

  const unarchivedTask = dbTask.update({
    id: taskMatch.id,
    task_order: order,
    updated_at: now,
    archived_at: null,
  })!;

  return { task: { ...unarchivedTask, key: taskMatch.key }, changed: true };
}

/** Deletes a task, recording a `relation_delete` row on each related task first */
function deleteTask(taskKey: string, actor: Actor): KeyedTask {
  const taskMatch = getTaskByKey(taskKey);
  const now = Date.now();

  for (const relationMatch of dbRelation.getAllByTaskId(taskMatch.id)) {
    const otherTaskId =
      relationMatch.source_task_id === taskMatch.id
        ? relationMatch.target_task_id
        : relationMatch.source_task_id;

    recordTaskActivity(actor, {
      taskId: otherTaskId,
      action: "relation_delete",
      changes: describeRelation(relationMatch),
      createdAt: now,
    });
  }

  recordTaskActivity(actor, {
    taskId: taskMatch.id,
    action: "delete",
    changes: { key: taskMatch.key, title: taskMatch.title },
    createdAt: now,
  });

  dbSearch.removeTask(taskMatch.id);
  dbTask.deleteById(taskMatch.id);
  return taskMatch;
}

export const task = {
  create: (input: TaskCreateInput, actor: Actor) => {
    const task = validateTaskInput(taskCreateSchema, input);
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() => {
      const labels = resolveLabels(task.labelNames ?? []);
      const project = dbProject.getById(task.project_id);
      const counter = dbProject.incrementTaskCounterById(task.project_id);

      if (project == null) {
        throw new CoreError(
          `Project's next task number could not be retrieved  (ID:${task.project_id})`,
          "missing",
          { entity: "project", key: task.project_id },
        );
      }

      if (counter == null) {
        throw new Error(
          `Project's next task number could not be retrieved  (ID:${task.project_id})`,
        );
      }

      const projectColumns = dbColumn.getAllByProjectId(task.project_id);
      const defaultColumnMissing = task.columnName === undefined && projectColumns.length === 0;
      if (defaultColumnMissing) {
        throw new CoreError(`Project "${project.key}" does not have any columns`, "conflict", {
          entity: "project",
          key: project.key,
          reason: "no_columns",
        });
      }

      const initialColumn =
        task.columnName === undefined
          ? projectColumns[0]!
          : requireColumnByName(project, projectColumns, task.columnName).columnMatch;

      const lastTask = dbTask.getLastByColumnId(initialColumn.id);
      const order = generateKeyBetween(lastTask?.task_order ?? null, null);

      const now = Date.now();
      const createdTask = dbTask.create({
        id: uuidv7(),
        project_id: task.project_id,
        column_id: initialColumn.id,
        number: counter.task_count,
        title: task.title,
        description: task.description,
        task_order: order,
        priority: task.priority ?? null,
        due_at: task.due_at ?? null,
        created_at: now,
        updated_at: now,
      })!;

      for (const label of labels) {
        dbTaskLabel.create(createdTask.id, label.id);
      }
      updateTaskSearchRecord(createdTask.id);

      recordTaskActivity(validActor, {
        taskId: createdTask.id,
        action: "create",
        changes: {
          title: createdTask.title,
          description: createdTask.description,
          priority: createdTask.priority,
          due_at: createdTask.due_at,
          column: { id: initialColumn.id, name: initialColumn.name },
          labels: labels.map((label) => label.name),
        },
        createdAt: now,
      });

      const createdTaskWithKey = attachTaskKey(createdTask, project.key);

      for (const request of uniqueRelationRequests(task.relations ?? [])) {
        relation.create({ sourceTaskKey: createdTaskWithKey.key, ...request }, validActor);
      }

      return attachClaim(createdTaskWithKey);
    });
  },
  getAll: (input: TaskListInput = {}) => {
    const props = validateTaskInput(taskListSchema, input);
    return readSnapshot(() => {
      const query = resolveTaskListSelection(props);
      const claimSelection = resolveClaimSelection(props);
      const taskMatches = dbTask.getList({ ...query, limit: props.limit, ...claimSelection });

      return attachClaims(
        taskMatches.map(({ project_key, ...row }) => attachTaskKey(row, project_key)),
        claimSelection.claimReadAt,
      );
    });
  },
  getPage: (
    input: TaskPageInput = {},
  ): { tasks: Array<TaskWithKey>; hasMore: boolean; nextCursor?: string; claimReadAt?: number } => {
    const props = validateTaskInput(taskPageSchema, input);
    const after =
      props.startingAfter === undefined
        ? undefined
        : decodeTaskCursor(props.startingAfter, props.sort);

    return readSnapshot(() => {
      const query = resolveTaskListSelection(props);
      const claimSelection = resolveClaimSelection(props);
      const { claimReadAt } = claimSelection;
      const fetchLimit = props.limit === undefined ? undefined : props.limit + 1;
      const rows = dbTask.getPage({ ...query, limit: fetchLimit, after, ...claimSelection });
      const hasMore = props.limit !== undefined && rows.length > props.limit;
      const selectedRows = hasMore ? rows.slice(0, props.limit) : rows;
      const tasks = attachClaims(
        selectedRows.map(({ task: { project_key, ...row } }) => attachTaskKey(row, project_key)),
        claimReadAt,
      );
      const result = { tasks, hasMore, ...(claimReadAt === undefined ? {} : { claimReadAt }) };

      if (!hasMore) {
        return result;
      }

      return {
        ...result,
        nextCursor: encodeTaskCursor(props.sort, selectedRows.at(-1)!.position),
      };
    });
  },
  /**
   * Returns the first ready task, or `null` when none is ready.
   * A task is ready when it is active, in a todo or backlog column (or the column `columnName`
   *  names, unless it is done or cancelled), has no live claim, whoever holds it, and every task
   *  it depends on is archived or in a done or cancelled column. Todo comes before backlog, then
   *  priority, deadline and creation.
   */
  next: (input: TaskNextInput = {}): TaskWithKey | null => {
    const props = validateTaskInput(taskNextSchema, input);

    return readSnapshot(() => {
      const taskProject =
        props.projectKey === undefined ? undefined : requireProject(props.projectKey);
      const taskMatch = dbTask.getNext({
        projectId: taskProject?.id,
        columnIds: getTaskListColumnIds(props.columnName, taskProject),
        now: Date.now(),
      });

      if (taskMatch == null) {
        return null;
      }

      const { project_key, ...row } = taskMatch;
      return attachClaim(attachTaskKey(row, project_key));
    });
  },
  getByKey: (taskKey: string): TaskWithKey => readTaskByKey(taskKey, attachClaim),
  blame: blameTask,
  search: (
    input: TaskSearchInput,
  ): {
    tasks: Array<TaskWithKey>;
    hiddenArchivedCount: number;
    claimReadAt?: number;
    matchesByTaskId?: Map<string, Array<TaskSearchMatch>>;
  } => {
    const props = validateTaskInput(taskSearchSchema, input);
    return readSnapshot(() => {
      const archive = props.archive ?? "active";
      const taskProject =
        props.projectKey === undefined ? undefined : requireProject(props.projectKey);
      const projectId = taskProject?.id;
      const claimSelection = resolveClaimSelection(props);
      const { claimReadAt, unclaimed, holderTaskIds } = claimSelection;

      const keyMatch = findTaskByExactKey(props.query);
      const isKeyMatchInScope =
        keyMatch != null &&
        (projectId == null || keyMatch.project_id === projectId) &&
        (holderTaskIds === undefined || holderTaskIds.includes(keyMatch.id)) &&
        (claimReadAt === undefined ||
          (attachClaim(keyMatch, claimReadAt).claim?.state === "live") === !unclaimed);
      const pinnedTasks = isKeyMatchInScope ? [keyMatch] : [];
      const searchExpression = getSearchMatchExpression(props.query);

      let searchRows;
      try {
        searchRows = dbSearch.searchTasks({
          match: searchExpression,
          projectId,
          ...claimSelection,
        });
      } catch (error) {
        rethrowSearchError(error);
      }

      const textMatches = searchRows
        .filter((row) => !pinnedTasks.some((pinned) => pinned.id === row.id))
        .map(({ project_key, search_rowid, ...row }) => attachTaskKey(row, project_key));

      const matches = filterTasksByDeadline(
        filterTasksByColumn(
          filterTasksByLabels([...pinnedTasks, ...textMatches], props.labelNames),
          props.columnName,
          taskProject,
        ),
        props,
      );

      const hiddenArchivedCount =
        archive === "active"
          ? matches.filter((taskMatch) => taskMatch.archived_at != null).length
          : 0;

      const tasks = attachClaims(
        matches
          .filter((taskMatch) => dbTask.matchesArchiveFilter(taskMatch, archive))
          .slice(0, props.limit),
        claimReadAt,
      );
      const result = {
        tasks,
        hiddenArchivedCount,
        ...(claimReadAt === undefined ? {} : { claimReadAt }),
      };
      if (!props.includeMatches) {
        return result;
      }

      const rowIdsByTaskId = new Map(searchRows.map((row) => [row.id, row.search_rowid]));
      const matchesByTaskId = getSearchMatches(
        tasks,
        searchExpression,
        rowIdsByTaskId,
        pinnedTasks[0]?.id,
      );
      return { ...result, matchesByTaskId };
    });
  },
  label: {
    getAll: (taskKey: string) =>
      readTaskByKey(taskKey, (task) => dbTaskLabel.getAllByTaskId(task.id)),
    /** Reads the labels of many tasks at once, keyed by task ID. An unknown ID has no labels. */
    getAllByTaskIds: (taskIds: ReadonlyArray<string>) => dbTaskLabel.getAllByTaskIds(taskIds),
    add: (input: TaskLabelInput, actor: Actor): TaskChange => {
      const props = validateTaskInput(taskLabelSchema, input);
      return task.edit({ taskKey: props.taskKey, addLabelNames: props.labelNames }, actor);
    },
    remove: (input: TaskLabelInput, actor: Actor): TaskChange => {
      const props = validateTaskInput(taskLabelSchema, input);
      return task.edit({ taskKey: props.taskKey, removeLabelNames: props.labelNames }, actor);
    },
  },
  /**
   * Edit task content and label attachments, including on archived tasks.
   * With `expected`, the edit fails with reason `value_changed` unless every given field still holds that value.
   */
  edit: (input: TaskEditInput, actor: Actor): TaskChange => {
    const props = validateTaskInput(taskEditSchema, input);
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() => {
      const existing = getTaskByKey(props.taskKey);
      requireExpectedValues("task", existing.key, guardedTaskFields, props.expected, existing);

      const additions = resolveLabels(props.addLabelNames ?? []);
      const removals = resolveLabels(props.removeLabelNames ?? []);
      const existingLabelIds = new Set(
        dbTaskLabel.getAllByTaskId(existing.id).map((label) => label.id),
      );
      const labelsToAdd = additions.filter((label) => !existingLabelIds.has(label.id));
      const labelsToRemove = removals.filter((label) => existingLabelIds.has(label.id));
      const areLabelsUnchanged = labelsToAdd.length === 0 && labelsToRemove.length === 0;
      const isTitleUnchanged = props.title === undefined || props.title === existing.title;
      const description =
        props.description === undefined
          ? undefined
          : resolveDescription(
              props.description,
              existing.description,
              `${existing.key}'s description`,
            );
      const isDescriptionUnchanged =
        description === undefined || description === existing.description;

      const isPriorityUnchanged =
        props.priority === undefined || props.priority === existing.priority;
      const isDeadlineUnchanged = props.due_at === undefined || props.due_at === existing.due_at;

      const isTaskUnchanged =
        isTitleUnchanged &&
        isDescriptionUnchanged &&
        isPriorityUnchanged &&
        isDeadlineUnchanged &&
        areLabelsUnchanged;
      if (isTaskUnchanged) {
        return { task: attachClaim(existing), changed: false };
      }

      for (const label of labelsToAdd) {
        dbTaskLabel.create(existing.id, label.id);
      }

      for (const label of labelsToRemove) {
        dbTaskLabel.deleteByIds(existing.id, label.id);
      }

      const changes: Record<string, unknown> = {};
      if (!isTitleUnchanged) {
        changes.title = [existing.title, props.title];
      }

      if (!isDescriptionUnchanged) {
        changes.description = [existing.description, description];
      }

      if (!isPriorityUnchanged) {
        changes.priority = [existing.priority, props.priority];
      }

      if (!isDeadlineUnchanged) {
        changes.due_at = [existing.due_at, props.due_at];
      }

      if (!areLabelsUnchanged) {
        changes.labels = {
          added: labelsToAdd.map((label) => label.name),
          removed: labelsToRemove.map((label) => label.name),
        };
      }

      const now = Date.now();
      recordTaskActivity(validActor, {
        taskId: existing.id,
        action: "edit",
        changes,
        createdAt: now,
      });

      const editedTask = dbTask.update({
        id: existing.id,
        title: props.title,
        description,
        priority: props.priority,
        due_at: props.due_at,
        updated_at: now,
      })!;

      updateTaskSearchRecord(existing.id);

      return { task: attachClaim({ ...editedTask, key: existing.key }), changed: true };
    });
  },
  /**
   * Moves a task to another column in its project.
   *
   * Moving a task to a different column lists it last in that column,
   *  matching placement at the bottom of a visual kanban column.
   * Giving a task's current column as the target will not do anything.
   * Archived tasks must be unarchived before they can be moved.
   * With `fromColumn`, the move fails with reason `column_changed` unless the task is still in that column.
   */
  move: (props: TaskMoveProps, actor: Actor) => {
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() => attachReleasedClaim(moveTask(props, validActor)));
  },
  moveMany: (
    props: { taskKeys: Array<string>; targetColumn: string; fromColumn?: string },
    actor: Actor,
  ): Array<TaskChange> => {
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() =>
      attachChangeClaims(
        props.taskKeys.map((taskKey) =>
          moveTask(
            { taskKey, targetColumn: props.targetColumn, fromColumn: props.fromColumn },
            validActor,
          ),
        ),
      ),
    );
  },
  order: (props: TaskOrderProps, actor: Actor): TaskChange => {
    const validActor = validateTaskInput(actorSchema, actor);
    return writeTransaction(() => attachChangeClaims([orderTask(props, validActor)])[0]!);
  },
  orderMany: (input: TaskOrderManyInput, actor: Actor): Array<TaskChange> => {
    const props = validateTaskInput(taskOrderManySchema, input);
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() => {
      const isBatch = props.taskKeys.length > 1;
      const isStepDirection = props.direction === "up" || props.direction === "down";

      if (isBatch && isStepDirection) {
        throw new CoreError("Up and down require exactly one task key", "input", {
          field: ["direction"],
        });
      }

      const tasks = props.taskKeys.map(getTaskByKey);
      const first = tasks[0]!;
      const seen = new Set<string>();

      for (const match of tasks) {
        if (seen.has(match.id)) {
          throw new CoreError(`Task "${match.key}" is listed more than once`, "input", {
            entity: "task",
            key: match.key,
            field: ["taskKeys"],
          });
        }

        seen.add(match.id);
        if (match.project_id !== first.project_id) {
          throw new CoreError("Ordered tasks must be in the same project", "conflict", {
            entity: "task",
            key: match.key,
            reason: "different_project",
          });
        }

        if (match.column_id !== first.column_id) {
          throw new CoreError("Ordered tasks must be in the same column", "conflict", {
            entity: "task",
            key: match.key,
            reason: "different_column",
          });
        }
      }

      const targetsListedTask =
        isBatch &&
        "targetTaskKey" in props &&
        tasks.some((match) => match.key === props.targetTaskKey.toUpperCase());

      if (targetsListedTask) {
        throw new CoreError("The ordering target cannot be one of the listed tasks", "input", {
          entity: "task",
          key: props.targetTaskKey,
          field: ["targetTaskKey"],
        });
      }

      return attachChangeClaims(
        props.taskKeys.map((taskKey, index) => {
          const placement: TaskOrderProps =
            index === 0
              ? { ...props, taskKey }
              : { taskKey, direction: "after", targetTaskKey: props.taskKeys[index - 1]! };
          return orderTask(placement, validActor);
        }),
      );
    });
  },
  /**
   * Deletes a task. Its activity rows remain.
   * Tasks on the other side of its relations get a relation_delete row,
   *  since the cascade removes those relations too.
   */
  delete: (taskKey: string, actor: Actor): TaskWithKey => {
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() => attachClaim(deleteTask(taskKey, validActor)));
  },
  deleteMany: (taskKeys: Array<string>, actor: Actor): Array<TaskWithKey> => {
    const validTaskKeys = validateTaskInput(taskDeleteManySchema, taskKeys);
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() =>
      attachClaims(validTaskKeys.map((taskKey) => deleteTask(taskKey, validActor))),
    );
  },
  archive: (taskKey: string, actor: Actor) => {
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() => attachReleasedClaim(archiveTask(taskKey, validActor)));
  },
  archiveMany: (taskKeys: Array<string>, actor: Actor): Array<TaskChange> => {
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() =>
      attachChangeClaims(taskKeys.map((taskKey) => archiveTask(taskKey, validActor))),
    );
  },
  unarchive: (taskKey: string, actor: Actor) => {
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() => attachClaim(unarchiveTask(taskKey, validActor).task));
  },
  unarchiveMany: (taskKeys: Array<string>, actor: Actor): Array<TaskChange> => {
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() =>
      attachChangeClaims(taskKeys.map((taskKey) => unarchiveTask(taskKey, validActor))),
    );
  },
  activity: (taskKey: string) =>
    readTaskByKey(taskKey, (task) => dbActivity.getAllByEntity("task", task.id)),
  claim: taskClaim.claim,
  heartbeat: taskClaim.heartbeat,
  release: taskClaim.release,
  nearbyClaims: taskClaim.nearbyClaims,
};
