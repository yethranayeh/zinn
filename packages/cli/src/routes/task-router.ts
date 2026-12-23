import type { CommandInput, InputConstraint } from "../input.js";
import type {
  PresentedTask,
  PresentedTaskDetail,
  PresentedTaskDetailHistory,
} from "../result-schemas.js";
import type { FlagCorrection, RouteDef } from "../types.js";
import type { Actor, TaskChange, TaskListInput, TaskRelationType } from "@zinn-dev/core";
import type { ParseArgsOptionsConfig } from "node:util";

import {
  activity,
  task,
  project,
  readSnapshot,
  getProcessSettings,
  resolveNearbySessions,
  parseTaskKey,
  taskCreateSchema,
  taskEditSchema,
  taskDeleteManySchema,
  taskPrioritySchema,
  taskSortSchema,
  taskStateFilterSchema,
  CLAIM_WORK_LIMIT_MS,
  MIN_CLAIM_LEASE_MS,
  CoreError,
} from "@zinn-dev/core";
import { parseArgs } from "node:util";

import { currentActor, findCurrentActor } from "../actor.js";
import { noteClaimedTasks } from "../claimed-task-hint.js";
import { durationPattern, formatDurationInput, parseDurationInput } from "../duration-input.js";
import { CliError } from "../errors.js";
import { expectedValueFlags } from "../expected-values.js";
import {
  generateCommandUsage,
  taskKeyPositional,
  archiveConstraint,
  getOptionInputs,
  parseArgsOptions,
  violatesConstraint,
} from "../input.js";
import {
  confirmationDescription,
  confirmAction,
  dashValueHelp,
  diagnostic,
  getOutputMode,
  output,
  outputChanges,
  quit,
  parseCommandArgs,
  validateTaskKey,
  validateOrderForms,
  requireStringOption,
} from "../lib.js";
import { formatListContinuation } from "../list-continuation.js";
import { listLimitOption, listLimitDescription, parseListLimit } from "../list-limit.js";
import { presentActivities } from "../presentation/activity-presentation.js";
import { readTerminalProps } from "../presentation/color.js";
import { createColumnBoard } from "../presentation/column-presentation.js";
import { presentComments } from "../presentation/comment-presentation.js";
import { presentRelations } from "../presentation/relation-presentation.js";
import { formatTaskBlame } from "../presentation/task-blame-presentation.js";
import {
  formatNearbyClaims,
  formatTaskDetail,
  formatTaskList,
  getLabelColorsByName,
  presentTask,
  presentTaskSearchResults,
  presentTasks,
} from "../presentation/task-presentation.js";
import {
  checkDefaultProject,
  chooseProjectKey,
  optionalProjectKeyWithAlias,
  projectScopeConstraint,
  requiredProjectDescription,
  projectScopeDescription,
} from "../project.js";
import { jsonResult, taskDetailResults, taskChangeResults } from "../results.js";
import {
  resolveTextEdit,
  textEditHelp,
  textEditOptions,
  textEditConstraints,
} from "../text-edit.js";
import {
  checkFieldsBeforeText,
  checkSingleStdinReader,
  resolveTextInput,
  textFileHelp,
  textFileOption,
  textSourceConstraint,
} from "../text-input.js";
import { parseTimestampInput } from "../timestamp-input.js";
import { commentRouter } from "./comment-router.js";
import { relationRouter } from "./relation-router.js";

// A column is changed with task move, so a guessed --status or --column suggests it with the same task keys.
function suggestTaskMove(
  args: Array<string>,
  options: ParseArgsOptionsConfig = {},
): FlagCorrection {
  const { values, positionals } = parseArgs({
    args,
    options,
    allowPositionals: true,
    strict: false,
  });
  const guessedColumn = values.status ?? values.column;
  const columnWords = typeof guessedColumn === "string" ? [guessedColumn] : [];

  return {
    args: ["task", "move", ...positionals, ...columnWords],
    guidance: "Use task move with the destination column as a positional argument.",
  };
}

// Project view lists the archived count beside the columns, so "Archived" reads like a move target.
const archiveTargetNames = ["archive", "archived"];

function archiveFilter(values: {
  all?: boolean;
  archived?: boolean;
}): NonNullable<TaskListInput["archive"]> {
  if (values.all) {
    return "all";
  }
  return values.archived ? "archived" : "active";
}

const searchMatchesConstraint = {
  kind: "requires",
  input: "option:with-matches",
  requires: "option:json",
} as const satisfies InputConstraint;

const columnFilterHelp =
  "--column matches an exact name in the selected projects, ignoring case. An unknown name reports the available columns.";

const claimedOption = { type: "boolean", description: "Select tasks with a live claim" } as const;
const unclaimedOption = {
  type: "boolean",
  description: "Select tasks without a live claim",
} as const;
const claimedByOption = {
  type: "string",
  value: {
    kind: "text",
    name: "id|@me",
    description:
      "Full case-sensitive holder ID (session, or thread if no session is recorded), or @me for the current actor.",
  },
} as const;
const claimFilterConstraints = [
  { kind: "exclusive", members: ["option:unclaimed", "option:claimed"] },
  { kind: "exclusive", members: ["option:unclaimed", "option:claimed-by"] },
] as const satisfies ReadonlyArray<InputConstraint>;
const claimedFilterHelp = `Use --claimed to select tasks with a live claim and show the remaining lease time.
Use --unclaimed to select tasks with an expired claim or no claim. Expired claims show the holder and time since expiry.
Use --claimed-by <id|@me> to select live claims by full holder ID, or @me for the current actor.
Match IDs exactly, including case. Use the session ID from 'task view', or the thread ID if no session is recorded.`;

/** Moves tasks, and points a move to a missing Archived column at task archive. */
function moveOrPointToArchive(taskKeys: Array<string>, targetColumn: string, fromColumn?: string) {
  try {
    return task.moveMany({ taskKeys, targetColumn, fromColumn }, currentActor());
  } catch (error) {
    const isMissingArchivedTarget =
      error instanceof CoreError &&
      error.kind === "missing" &&
      error.facts.entity === "column" &&
      error.facts.key === targetColumn &&
      archiveTargetNames.includes(targetColumn.toLowerCase());
    if (!isMissingArchivedTarget) {
      throw error;
    }

    throw new CliError(
      `${error.message}. Archive tasks with zinn task archive ${taskKeys.join(" ")}.`,
      "not_found",
      { entity: "column", key: targetColumn, source: "explicit" },
      undefined,
      ["task", "archive"],
      error,
    );
  }
}

const priorityOption = {
  type: "string",
  value: {
    kind: "enum",
    name: "priority",
    choices: [...taskPrioritySchema.options, "none"],
    caseInsensitive: true,
    description:
      "Omission leaves priority unassigned on creation and unchanged on edit. none clears priority; JSON uses null.",
  },
} as const;

const dueOption = {
  type: "string",
  value: {
    kind: "timestamp",
    name: "timestamp",
    description:
      "Integer epoch milliseconds or YYYY-MM-DDTHH:mm:ss[.SSS] with Z or a numeric offset. Fractions have 1 to 3 digits. none clears the deadline, ignoring case. Omission leaves it unset on creation and unchanged on edit.",
  },
} as const;

const taskExpectations = expectedValueFlags({
  title: { field: "title", option: { type: "string", value: { kind: "text", name: "text" } } },
  description: { field: "description", text: true },
  priority: {
    field: "priority",
    option: {
      type: "string",
      value: { ...priorityOption.value, description: "none expects no priority." },
    },
    parse: parsePriority,
  },
  due: {
    field: "due_at",
    option: {
      type: "string",
      value: {
        ...dueOption.value,
        description: "Same formats as --due. none expects no deadline, ignoring case.",
      },
    },
    parse: parseDue,
  },
});

const deadlineFilterOptions = {
  "due-since": {
    type: "string",
    value: {
      kind: "timestamp",
      name: "timestamp",
      description:
        "Inclusive lower deadline bound. Integer epoch milliseconds or a timestamp with seconds and Z or a numeric offset. Fractions have 1 to 3 digits. Undated tasks do not match.",
    },
  },
  "due-until": {
    type: "string",
    value: {
      kind: "timestamp",
      name: "timestamp",
      description:
        "Inclusive upper deadline bound in the same formats as --due-since. Must be at or after --due-since. Undated tasks do not match.",
    },
  },
} as const;

const deadlineHelp =
  "--due accepts integer epoch milliseconds or YYYY-MM-DDTHH:mm:ss[.SSS] with Z or a numeric offset such as +01:00. Fractional seconds have 1 to 3 digits. Use --due none to clear it. Omission leaves it unset on creation and unchanged on edit.";
const deadlineFilterHelp =
  "--due-since and --due-until select deadlines inclusively, using integer epoch milliseconds or timestamps with seconds and Z or a numeric offset. Fractional seconds have 1 to 3 digits. Either bound may appear alone. --due-until must be at or after --due-since. Undated tasks do not match. All filters apply before --limit.";

const taskEditConstraint = {
  kind: "atLeastOne",
  members: [
    "option:title",
    "option:description",
    "option:description-file",
    "option:priority",
    "option:due",
    "option:add-label",
    "option:remove-label",
  ],
} as const satisfies InputConstraint;

const taskDescriptionOption = {
  type: "string",
  value: { kind: "text", name: "text" },
  aliases: ["body"],
} as const;

const taskInputs = {
  create: {
    options: {
      title: { type: "string", required: true, value: { kind: "text", name: "text" } },
      description: taskDescriptionOption,
      "description-file": textFileOption,
      priority: priorityOption,
      due: dueOption,
      label: { type: "string", multiple: true, value: { kind: "label-name", name: "name" } },
      column: { type: "string", value: { kind: "column-name", name: "name" } },
      parent: { type: "string", value: { kind: "task-key", name: "task-key" } },
      "depends-on": {
        type: "string",
        multiple: true,
        value: { kind: "task-key", name: "task-key" },
      },
      "duplicate-of": { type: "string", value: { kind: "task-key", name: "task-key" } },
      related: { type: "string", multiple: true, value: { kind: "task-key", name: "task-key" } },
    },
    forms: [
      {
        id: "default",
        positionals: [optionalProjectKeyWithAlias],
      },
    ],
    constraints: [textSourceConstraint("--description")],
    notes: [requiredProjectDescription],
  },
  list: {
    options: {
      ...deadlineFilterOptions,
      limit: listLimitOption,
      sort: {
        type: "string",
        value: { kind: "enum", name: "key", choices: taskSortSchema.options },
      },
      state: {
        type: "string",
        value: { kind: "enum", name: "state", choices: taskStateFilterSchema.options },
      },
      archived: { type: "boolean" },
      all: { type: "boolean" },
      claimed: claimedOption,
      unclaimed: unclaimedOption,
      "claimed-by": claimedByOption,
      "all-projects": { type: "boolean" },
      label: { type: "string", multiple: true, value: { kind: "label-name", name: "name" } },
      column: { type: "string", value: { kind: "column-name", name: "name" } },
      "starting-after": {
        type: "string",
        value: {
          kind: "task-cursor",
          name: "cursor",
          description:
            "Cursor from the continuation command that task list prints on stderr when more tasks remain",
        },
      },
    },
    forms: [
      {
        id: "default",
        positionals: [optionalProjectKeyWithAlias],
      },
    ],
    constraints: [archiveConstraint, projectScopeConstraint, ...claimFilterConstraints],
    notes: [
      projectScopeDescription,
      "A --starting-after cursor works only with the --sort it was made for. Filters may change between pages.",
    ],
  },
  search: {
    options: {
      ...deadlineFilterOptions,
      archived: { type: "boolean" },
      all: { type: "boolean" },
      claimed: claimedOption,
      unclaimed: unclaimedOption,
      "claimed-by": claimedByOption,
      "all-projects": { type: "boolean" },
      limit: listLimitOption,
      label: { type: "string", multiple: true, value: { kind: "label-name", name: "name" } },
      column: { type: "string", value: { kind: "column-name", name: "name" } },
      "with-matches": { type: "boolean", description: "Include match excerpts in JSON results" },
    },
    forms: [
      {
        id: "default",
        positionals: [
          { name: "query", min: 1, max: 1, value: { kind: "text" } },
          optionalProjectKeyWithAlias,
        ],
      },
    ],
    constraints: [
      archiveConstraint,
      projectScopeConstraint,
      ...claimFilterConstraints,
      searchMatchesConstraint,
    ],
    notes: [
      projectScopeDescription,
      "A query that is a task key ignores defaultProject unless a project was typed. --all-projects still excludes a typed project.",
    ],
  },
  next: {
    options: {
      "all-projects": { type: "boolean" },
      column: { type: "string", value: { kind: "column-name", name: "name" } },
    },
    forms: [
      {
        id: "default",
        positionals: [optionalProjectKeyWithAlias],
      },
    ],
    constraints: [projectScopeConstraint],
    notes: [projectScopeDescription],
  },
  view: {
    options: { history: { type: "boolean" } },
    forms: [
      {
        id: "default",
        positionals: [taskKeyPositional],
      },
    ],
    constraints: [],
  },
  blame: {
    options: {},
    forms: [{ id: "default", positionals: [taskKeyPositional] }],
    constraints: [],
  },
  edit: {
    options: {
      title: { type: "string", value: { kind: "text", name: "text" } },
      description: taskDescriptionOption,
      "description-file": textFileOption,
      ...textEditOptions,
      priority: priorityOption,
      due: dueOption,
      "add-label": { type: "string", multiple: true, value: { kind: "label-name", name: "name" } },
      "remove-label": {
        type: "string",
        multiple: true,
        value: { kind: "label-name", name: "name" },
      },
      ...taskExpectations.options,
    },
    forms: [
      {
        id: "default",
        positionals: [taskKeyPositional],
      },
    ],
    constraints: [
      textSourceConstraint("--description"),
      ...textEditConstraints("--description"),
      taskEditConstraint,
      ...taskExpectations.constraints,
    ],
    notes: [textEditHelp("--description"), taskExpectations.help],
  },
  move: {
    options: {
      from: { type: "string", value: { kind: "column-name", name: "column" } },
    },
    forms: [
      {
        id: "default",
        positionals: [
          { ...taskKeyPositional, max: null },
          { name: "target-column", min: 1, max: 1, value: { kind: "column-name" } },
        ],
      },
    ],
    constraints: [],
  },
  order: {
    options: {},
    forms: [
      {
        id: "absolute",
        positionals: [
          { ...taskKeyPositional, max: null },
          {
            name: "direction",
            min: 1,
            max: 1,
            value: { kind: "enum", choices: ["top", "bottom"] },
          },
        ],
      },
      {
        id: "step",
        positionals: [
          taskKeyPositional,
          { name: "direction", min: 1, max: 1, value: { kind: "enum", choices: ["up", "down"] } },
        ],
      },
      {
        id: "relative",
        positionals: [
          { ...taskKeyPositional, max: null },
          {
            name: "direction",
            min: 1,
            max: 1,
            value: { kind: "enum", choices: ["before", "after"] },
          },
          { ...taskKeyPositional, name: "target-task-key" },
        ],
      },
    ],
    constraints: [],
  },
  archive: {
    options: {},
    forms: [
      {
        id: "default",
        positionals: [{ ...taskKeyPositional, max: null }],
      },
    ],
    constraints: [],
  },
  claim: {
    options: {
      lease: {
        type: "string",
        required: true,
        value: {
          kind: "duration",
          name: "duration",
          pattern: durationPattern,
          description: `Whole minutes or hours, such as 30m or 2h, from ${formatDurationInput(MIN_CLAIM_LEASE_MS)} through ${formatDurationInput(CLAIM_WORK_LIMIT_MS)}.`,
        },
      },
      force: { type: "boolean" },
    },
    forms: [{ id: "default", positionals: [taskKeyPositional] }],
    constraints: [],
  },
  heartbeat: {
    options: {},
    forms: [{ id: "default", positionals: [taskKeyPositional] }],
    constraints: [],
  },
  delete: {
    options: { yes: { type: "boolean" } },
    forms: [
      {
        id: "default",
        positionals: [{ ...taskKeyPositional, max: null }],
      },
    ],
    constraints: [],
  },
  label_add: {
    options: {},
    forms: [
      {
        id: "default",
        positionals: [
          taskKeyPositional,
          { name: "label-name", min: 1, max: null, value: { kind: "label-name" } },
        ],
      },
    ],
    constraints: [],
  },
} as const satisfies Record<string, CommandInput>;

export const taskRouter = {
  create: {
    summary:
      "Create a task at the bottom of a column. Without --column, it starts in the project's first column.",
    effects: { domain: "create", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.create,
    results: [jsonResult("Task")],
    run: async (args) => {
      const { values, positionals } = parseCommandArgs(args, taskInputs.create);

      const projectChoice = chooseProjectKey(positionals[0], { required: true })!;
      const title = requireStringOption(
        taskInputs.create.options.title,
        values.title,
        "title",
        "A task needs at least a title: use --title",
      );
      const priority = parsePriority(values.priority);
      const fields = {
        title,
        priority,
        due_at: parseDue(values.due),
        labelNames: values.label,
        columnName: values.column,
        relations: parseNewTaskRelations(values),
      };
      checkFieldsBeforeText(taskCreateSchema, fields);
      const description = await resolveTextInput(
        values.description,
        values["description-file"],
        "--description",
      );
      checkDefaultProject(projectChoice);

      const projectKey = projectChoice.key;
      const projectMatch = project.getByKey(projectKey);
      if (projectMatch == null) {
        throw new CliError(
          `Project with key "${project.standardizeKey(projectKey)}" does not exist`,
          "not_found",
          { entity: "project", key: project.standardizeKey(projectKey), source: "explicit" },
        );
      }
      const createdTask = task.create(
        { ...fields, project_id: projectMatch.id, description: description ?? null },
        currentActor(),
      );
      output(presentTask(createdTask), (entry) => formatTaskList([entry], claimMarkProps()));
    },
    help: `${generateCommandUsage("task create", taskInputs.create)}

Create a task at the bottom of a column. Without --column, it starts in the project's first column.

${requiredProjectDescription}

Priority values: ${priorityOption.value.choices.join(", ")}; defaults to none.
${deadlineHelp}
Repeat --label to attach multiple existing labels.
${textFileHelp("--description")}

${dashValueHelp("--description")}

The new task is a subtask of --parent, depends on --depends-on,
is a duplicate of --duplicate-of, and is related to --related.
Repeat --depends-on and --related to name several tasks.
Each target may have one relation type. Identical repeated requests count once.
Different relation types for the same target abort creation.
Unknown columns, labels or related tasks abort creation.

Examples:
  zinn task create MDR --title 'Refine the numbers' --description 'Meet the quarterly quota' --label urgent
  zinn task create MDR --title 'Review the numbers' --column Doing
  zinn task create MDR --title 'Sort the files' --parent MDR-1 --depends-on MDR-2`,
  },
  list: {
    summary: "List active tasks by default.",
    effects: { domain: "read", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.list,
    results: [jsonResult("TaskList")],
    run: (args) => {
      const { values, positionals, tokens } = parseCommandArgs(args, taskInputs.list);

      if (violatesConstraint(archiveConstraint, getOptionInputs(values))) {
        quit('Use either "--archived" or "--all", not both', undefined, { argument: "--archived" });
      }
      checkClaimFilterOptions(values);

      const projectChoice = chooseProjectKey(positionals[0], {
        allProjects: values["all-projects"],
      });
      const projectKey = projectChoice?.key;
      const archive = archiveFilter(values);

      const limit = parseListLimit(values.limit);
      const sort = taskSortSchema.optional().safeParse(values.sort);
      if (!sort.success) {
        quit(`Unknown sort "${values.sort}". Use ${taskSortSchema.options.join(", ")}`, undefined, {
          argument: "--sort",
        });
      }

      const state = taskStateFilterSchema.optional().safeParse(values.state);
      if (!state.success) {
        quit(
          `Unknown state "${values.state}". Use ${taskStateFilterSchema.options.join(", ")}`,
          undefined,
          { argument: "--state" },
        );
      }

      const deadlineFilters = parseDeadlineFilters(values);
      const claimedBy = parseClaimedBy(values["claimed-by"]);
      const { presentedTasks, nextCursor, claimReadAt, labelColorsByName } = readSnapshot(() => {
        if (projectChoice !== undefined) {
          checkDefaultProject(projectChoice);
        }

        const page = task.getPage({
          ...deadlineFilters,
          limit,
          sort: sort.data,
          projectKey,
          archive,
          claimed: values.claimed,
          unclaimed: values.unclaimed,
          claimedBy,
          state: state.data,
          labelNames: values.label,
          columnName: values.column,
          startingAfter: values["starting-after"],
        });

        return {
          presentedTasks: presentTasks(page.tasks),
          nextCursor: page.nextCursor,
          claimReadAt: page.claimReadAt,
          labelColorsByName: getOutputMode() === "text" ? getLabelColorsByName() : undefined,
        };
      });

      output(presentedTasks, (entries) =>
        formatTaskList(entries, {
          showsStatus: values.all,
          labelColorsByName,
          claimReadAt: values.claimed ? claimReadAt : undefined,
          expiredClaimReadAt: values.unclaimed ? claimReadAt : undefined,
          ...claimMarkProps(),
        }),
      );

      if (nextCursor !== undefined) {
        const selectionTokens = tokens.filter(
          (token) =>
            token.kind !== "option" ||
            (token.name !== "all-projects" &&
              token.name !== optionalProjectKeyWithAlias.optionAlias),
        );

        const projectScope = projectKey === undefined ? ["--all-projects"] : [projectKey];
        diagnostic(
          `More tasks. Continue with: ${formatListContinuation(
            ["task", "list"],
            projectScope,
            selectionTokens,
            "starting-after",
            nextCursor,
          )}`,
        );
      }
    },
    help: `${generateCommandUsage("task list", taskInputs.list)}

List active tasks by default.
${projectScopeDescription}
--state open lists tasks outside done and cancelled columns, and --state closed lists tasks in them.
Use --archived to list archived tasks or --all to list both.
${claimedFilterHelp}
Repeat --label to require every specified label, ignoring case.
${columnFilterHelp}
All supplied filters must match.
--sort activity lists the most recently active tasks first, including comments and relations.
Equal activity times keep board order. Without --sort, board order is preserved.
--sort due lists earliest deadlines first, with undated tasks last. Equal deadlines keep board order. Task positions stay unchanged.
${deadlineFilterHelp}
--limit <n>: ${listLimitDescription}
When additional matches remain after --limit, stderr gives a shell-quoted command to continue, including with --json.
--starting-after <cursor>: Continue after the position a cursor records. Copy the cursor from that command.
A cursor works only with the --sort it was made for. Changes to other tasks between commands can still cause repeats or skips.

Use 'task view' to see a task's full details, including its description and an expired claim.

Example: zinn task list MDR --label cli`,
  },
  search: {
    summary: "Search task titles, descriptions, and comments with excerpts from matching sources.",
    effects: { domain: "read", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.search,
    results: [
      jsonResult("TaskList", { kind: "booleanOption", name: "with-matches", value: false }),
      jsonResult("TaskSearchResults", { kind: "booleanOption", name: "with-matches", value: true }),
    ],
    run: (args) => {
      const { values, positionals } = parseCommandArgs(args, taskInputs.search);

      const query = positionals[0]!;

      if (violatesConstraint(archiveConstraint, getOptionInputs(values))) {
        quit('Use either "--archived" or "--all", not both', undefined, { argument: "--archived" });
      }
      checkClaimFilterOptions(values);
      const isText = getOutputMode() === "text";
      if (
        violatesConstraint(searchMatchesConstraint, {
          ...getOptionInputs(values),
          "option:json": !isText,
        })
      ) {
        quit("Add --json to use --with-matches.", undefined, { argument: "--with-matches" });
      }

      const archive = archiveFilter(values);

      const isTaskKeyQuery = parseTaskKey(query.trim()) !== null;
      const projectChoice = chooseProjectKey(positionals[1], {
        allProjects: values["all-projects"],
        useDefault: !isTaskKeyQuery,
      });
      const limit = parseListLimit(values.limit);
      const deadlineFilters = parseDeadlineFilters(values);
      const claimedBy = parseClaimedBy(values["claimed-by"]);
      const { presentedTasks, hiddenArchivedCount, claimReadAt, labelColorsByName } = readSnapshot(
        () => {
          if (projectChoice !== undefined) {
            checkDefaultProject(projectChoice);
          }

          const result = task.search({
            ...deadlineFilters,
            query,
            projectKey: projectChoice?.key,
            archive,
            claimed: values.claimed,
            unclaimed: values.unclaimed,
            claimedBy,
            limit,
            labelNames: values.label,
            columnName: values.column,
            includeMatches: isText || values["with-matches"] === true,
          });

          return {
            presentedTasks: presentTaskSearchResults(result.tasks, result.matchesByTaskId),
            hiddenArchivedCount: result.hiddenArchivedCount,
            claimReadAt: result.claimReadAt,
            labelColorsByName: isText ? getLabelColorsByName() : undefined,
          };
        },
      );

      output(presentedTasks, (entries) =>
        formatTaskList(entries, {
          showsStatus: values.all,
          labelColorsByName,
          claimReadAt: values.claimed ? claimReadAt : undefined,
          expiredClaimReadAt: values.unclaimed ? claimReadAt : undefined,
          ...claimMarkProps(),
        }),
      );

      if (hiddenArchivedCount > 0) {
        const count = hiddenArchivedCount;
        const noun = count === 1 ? "match" : "matches";

        diagnostic(`${count} archived ${noun} hidden, use --all to include them`);
      }
    },
    help: `${generateCommandUsage("task search", taskInputs.search)}

Search task titles, descriptions, and comments. Comment excerpts include the comment key for 'task comment view'.
${projectScopeDescription}
Each word matches the start of a word, ignoring case and accents: e.g. "auth" finds "Authentication".
Every word must match. Quote a query with several words.
U+E000 is reserved for separating comments in the search index.

A task-key query overrides the configured default project; a typed project key still filters it.

By default, only active tasks are searched. Use --archived to search archived tasks or --all to search both.
${claimedFilterHelp}
--limit <n>: ${listLimitDescription}
Repeat --label to require every specified label, ignoring case.
${columnFilterHelp}
${deadlineFilterHelp}

Use --json --with-matches to include excerpts and highlight ranges. --limit counts tasks.

Example: zinn task search 'refinement quota' MDR --limit 5`,
  },
  next: {
    summary: "Show the next task that is ready to work on.",
    effects: { domain: "read", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.next,
    results: [jsonResult("NextTask")],
    run: (args) => {
      const { values, positionals } = parseCommandArgs(args, taskInputs.next);

      const projectChoice = chooseProjectKey(positionals[0], {
        allProjects: values["all-projects"],
      });
      const { presentedTask, labelColorsByName } = readSnapshot(() => {
        if (projectChoice !== undefined) {
          checkDefaultProject(projectChoice);
        }

        const nextTask = task.next({ projectKey: projectChoice?.key, columnName: values.column });
        return {
          presentedTask: nextTask === null ? null : presentTask(nextTask),
          labelColorsByName:
            nextTask !== null && getOutputMode() === "text" ? getLabelColorsByName() : undefined,
        };
      });

      output(presentedTask, (entry) =>
        entry === null
          ? "No task is ready."
          : formatTaskList([entry], { labelColorsByName, ...claimMarkProps() }),
      );
    },
    help: `${generateCommandUsage("task next", taskInputs.next)}

Show the next task that is ready to work on.
A task is ready when it is active, in a todo or backlog column, has no live claim, and every task it depends on is archived or in a done or cancelled column.
Only dependency relations hold a task back. A task with a live claim is skipped, including your own.
Ready tasks in todo columns come before those in backlog columns, whatever their priority.
Within each, tasks are ordered by priority (urgent first, unset last), then the earliest deadline with undated tasks last, then the oldest task.
${projectScopeDescription}
${columnFilterHelp}
With --column, tasks in any matching column can qualify unless it is done or cancelled.
When no task is ready, the command exits 0. With --json, it prints null.
To take the task, move it with task move --from, which fails if another caller moved it first. Then show that you are working on it with task claim.
task next <project> --column <working column> returns in-progress work with no live claim.

Use 'task view' to see the task's description, relations and comments.

Examples:
  zinn task next MDR
  zinn task next MDR --column Review
  zinn task next MDR --column Doing`,
  },
  view: {
    summary:
      "Show a task with its description, relations, comments, and creation and update times.",
    effects: { domain: "read", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.view,
    results: taskDetailResults,
    run: (args) => {
      const { values, positionals } = parseCommandArgs(args, taskInputs.view);
      const taskKey = positionals[0]!;
      validateTaskKey(taskKey);

      const { viewedTask, history, labelColorsByName } = readSnapshot(() => {
        const taskMatch = task.getByKey(taskKey);
        const board = createColumnBoard();
        const detail: PresentedTaskDetail = {
          ...presentTask(taskMatch, board),
          relations: presentRelations(taskMatch, board),
          comments: presentComments(taskMatch.key),
        };
        const events =
          values.history === true
            ? task
                .activity(taskMatch.key)
                .sort(
                  (left, right) =>
                    right.created_at - left.created_at || right.id.localeCompare(left.id),
                )
            : [];
        const isText = getOutputMode() === "text";
        const viewedTask =
          values.history === true && !isText
            ? ({
                ...detail,
                activity: activity.attachTaskKeys(events),
              } satisfies PresentedTaskDetailHistory)
            : detail;

        return {
          viewedTask,
          history: isText ? presentActivities(events, { keysFromEventsOnly: true }) : [],
          labelColorsByName: isText ? getLabelColorsByName() : undefined,
        };
      });

      output(viewedTask, (t) =>
        formatTaskDetail(t, {
          history,
          labelColorsByName,
          ...claimMarkProps(),
        }),
      );
    },
    help: `${generateCommandUsage("task view", taskInputs.view)}

Show a task with its description, relations, comments, and creation and update times.
A section is shown when the task has that content. The description prints in full, keeping its line breaks.
Task update time advances for edits, label attachment changes, moves, reorders, archiving and unarchiving.
With --json, created_at and updated_at are stored epoch milliseconds.
Displays a claim along with its holder, any recorded session or thread,
and its lease expiration (even after it expires).

Use --history to include this task's recorded activity, newest first, including reorders and comment changes.
Use activity view <activity-id> for full recorded changes. Text times are local with a UTC offset.
With --history --json, the activity field contains full activity records, or [] when none are recorded.
Without --history, JSON omits activity.

Examples:
  zinn task view MDR-1
  zinn task view MDR-1 --history`,
  },
  blame: {
    summary: "Show the recorded authors of a task's current fields and description lines.",
    effects: { domain: "read", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.blame,
    results: [jsonResult("TaskBlame")],
    run: (args) => {
      const { positionals } = parseCommandArgs(args, taskInputs.blame);
      const { blame, textOptions } = readSnapshot(() => {
        const blame = task.blame(positionals[0]!);
        if (getOutputMode() === "json") {
          return { blame };
        }

        const taskMatch = task.getByKey(blame.task.key);
        const board = createColumnBoard();

        return {
          blame,
          textOptions: {
            relations: presentRelations(taskMatch, board),
            columnCategory:
              board(taskMatch.project_id).find(
                (boardColumn) => boardColumn.id === taskMatch.column_id,
              )?.category ?? null,
            isArchived: taskMatch.archived_at != null,
            labelColorsByName:
              blame.fields.labels.value.length === 0 ? new Map() : getLabelColorsByName(),
          },
        };
      });
      output(blame, (entry) => formatTaskBlame(entry, { ...textOptions!, ...readTerminalProps() }));
    },
    help: `${generateCommandUsage("task blame", taskInputs.blame)}

Show the recorded authors of a task's current fields, label membership, parent, relations and description lines.
Active and archived tasks are readable. A reused key selects its current task only.
Unchanged description lines keep their attribution through exact-line comparisons, including whitespace.
A terminal newline does not add a line or change its attribution. Missing history is unrecorded.
Recorded identities are kept as stored. Use activity view <activity-id> to inspect a recorded event.
With --json, fields contain value and nullable attribution, relations contain their attribution,
and description contains numbered text lines with nullable attribution.

Example: zinn task blame MDR-1`,
  },
  edit: {
    summary: "Edit a task's title, description, priority, deadline, or label attachments.",
    effects: { domain: "update", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.edit,
    results: [jsonResult("TaskChange")],
    run: async (args) => {
      const { values, positionals } = parseCommandArgs(args, taskInputs.edit);

      const taskKey = positionals[0]!;
      const fields = {
        taskKey,
        title: values.title,
        priority: parsePriority(values.priority),
        due_at: parseDue(values.due),
        addLabelNames: values["add-label"],
        removeLabelNames: values["remove-label"],
      };
      const expected = taskExpectations.parseValues(values);

      checkFieldsBeforeText(taskEditSchema, { ...fields, expected });
      checkSingleStdinReader(values, ["--description", ...taskExpectations.textFlags]);

      const description = await resolveTextEdit(values, "--description");

      // Without a text source nothing was read, so this usage error still comes before any input.
      if (violatesConstraint(taskEditConstraint, getOptionInputs(values))) {
        quit(
          "Provide at least one edit flag: --title, --description, --description-file, --priority, --due, --add-label, or --remove-label",
          undefined,
          { field: [] },
        );
      }

      const expectedText = await taskExpectations.resolveText(values);
      const editedTask = task.edit(
        { ...fields, description, expected: { ...expected, ...expectedText } },
        currentActor(),
      );
      const board = createColumnBoard();

      outputChanges(
        [editedTask],
        (change) => presentTask(change.task, board),
        (entries) => formatTaskList(entries, claimMarkProps()),
        (entry) => `${entry.key} was unchanged`,
      );
    },
    help: `${generateCommandUsage("task edit", taskInputs.edit)}

Edit a task's title, description, priority, deadline, or label attachments.
${deadlineHelp}
Use --priority none to clear priority.
Priority values: ${priorityOption.value.choices.join(", ")}.
Provide at least one edit flag. Use --description '' to clear the description.
${textFileHelp("--description")}

${textEditHelp("--description")}

${taskExpectations.help}

Repeat --add-label or --remove-label for multiple existing labels, ignoring case.
The same label cannot be both added and removed.
Archived tasks can be edited.
With --json, changed is false when all supplied values already match.

${dashValueHelp("--description")}

Examples:
  zinn task edit MDR-1 --title 'Meet the quarterly refinement quota'
  zinn task edit MDR-1 --description 'Bring waffles.' --append
  zinn task edit MDR-1 --title 'Refine the Cold Harbor file' --expect-title 'Refine the files'`,
    guessedFlags: {
      "--status": (args) => suggestTaskMove(args, parseArgsOptions(taskInputs.edit.options)),
      "--column": (args) => suggestTaskMove(args, parseArgsOptions(taskInputs.edit.options)),
    },
  },
  move: {
    summary: "Move tasks to another column in their projects.",
    effects: { domain: "update", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.move,
    results: taskChangeResults,
    run: (args) => {
      const { values, positionals } = parseCommandArgs(args, taskInputs.move);

      const taskKeys = positionals.slice(0, -1);
      const targetColumn = positionals.at(-1)!;
      const moves = moveOrPointToArchive(taskKeys, targetColumn, values.from);
      const board = createColumnBoard();
      outputChanges(
        moves,
        (change) => presentTask(change.task, board),
        (entries) => formatTaskList(entries, claimMarkProps()),
        (movedTask) => `${movedTask.key} was already in the ${movedTask.column} column`,
      );
      noteClaimedTasks(
        "release",
        moves.map((change) => change.releasedClaim),
      );
    },
    help: `${generateCommandUsage("task move", taskInputs.move)}

Move tasks to another column in their projects.
Moved tasks go to the bottom of the destination column in the order given.
Each task's column is looked up in its own project.

Moving to the current column leaves the task unchanged.
Archived tasks must be unarchived before they can be moved.
With --from, the move fails with a conflict error unless every task is still in that column.
If any task cannot be moved, none change.
Moving a task to a review, done or cancelled column releases its claim.
If someone else was still holding the task, Zinn prints a note with their name on stderr.
To turn the note off, set hints.claimedTasks to false in settings.

Examples:
  zinn task move MDR-1 MDR-2 Doing
  zinn task move MDR-1 Doing --from TODO`,
    guessedFlags: { "--status": suggestTaskMove, "--column": suggestTaskMove },
  },
  order: {
    summary: "Change task positions within their current column.",
    effects: { domain: "update", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.order,
    results: taskChangeResults,
    run: (args) => {
      const { positionals } = parseCommandArgs(args, taskInputs.order);
      const form = validateOrderForms(positionals, taskInputs.order.forms);
      const taskKeys = positionals.slice(0, form.directionIndex);
      let orders: ReturnType<typeof task.orderMany>;

      if (form.id === "relative") {
        orders = task.orderMany(
          {
            taskKeys,
            direction: form.direction,
            targetTaskKey: positionals[form.directionIndex + 1]!,
          },
          currentActor(),
        );
      } else {
        orders = task.orderMany({ taskKeys, direction: form.direction }, currentActor());
      }
      const board = createColumnBoard();
      outputChanges(
        orders,
        (change) => presentTask(change.task, board),
        (entries) => formatTaskList(entries, claimMarkProps()),
        (entry) => `${entry.key} was already in that position`,
      );
    },
    help: `${generateCommandUsage("task order", taskInputs.order)}

Change task positions within their current column.
Order the first task as requested, then each next task after the one before it.
Use top or bottom for either end, or before or after for placement relative to another task.
Up and down take one task and move it one position.
Several tasks must be distinct active tasks in the same project and column. Their target cannot be among them.
Ordering to the current position, or before or after itself, leaves the task unchanged.
With --json, one task prints an object and several an array. Changed is false for an unchanged step.

Example: zinn task order MDR-2 before MDR-1`,
  },
  archive: {
    summary: "Archive tasks so they no longer appear in active task lists.",
    effects: { domain: "update", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.archive,
    results: taskChangeResults,
    run: (args: Array<string>) => {
      const taskKeys = parseTaskKeys(args);
      const archives = task.archiveMany(taskKeys, currentActor());
      const board = createColumnBoard();
      outputChanges(
        archives,
        (change) => presentTask(change.task, board),
        (entries) => formatTaskList(entries, { showsStatus: true, ...claimMarkProps() }),
        (archivedTask) => `${archivedTask.key} was already archived`,
      );
      noteClaimedTasks(
        "release",
        archives.map((change) => change.releasedClaim),
      );
    },
    help: `${generateCommandUsage("task archive", taskInputs.archive)}

Archive tasks so they no longer appear in active task lists.
Archiving an archived task does not do anything.
On bulk changes, if any task cannot be archived, the bulk operation is aborted.
Archiving a task releases its claim.
If someone else was still holding the task, Zinn prints a note with their name on stderr.
To turn the note off, set hints.claimedTasks to false in settings.

With --json, one task prints an object and several print an array.
Each task's changed field is 'false' when it was already in the requested state.

Example: zinn task archive MDR-1 MDR-2`,
  },
  unarchive: {
    summary: "Unarchive tasks at the bottom of their previous columns, in the order given.",
    effects: { domain: "update", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.archive,
    results: taskChangeResults,
    run: (args: Array<string>) => {
      const taskKeys = parseTaskKeys(args);
      const unarchives = task.unarchiveMany(taskKeys, currentActor());
      const board = createColumnBoard();
      outputChanges(
        unarchives,
        (change) => presentTask(change.task, board),
        (entries) => formatTaskList(entries, { showsStatus: true, ...claimMarkProps() }),
        (unarchivedTask) => `${unarchivedTask.key} was already active`,
      );
    },
    help: `${generateCommandUsage("task unarchive", taskInputs.archive)}

Unarchive tasks at the bottom of their previous columns, in the order given.
Unarchiving an active task does not do anything.
On bulk changes, if any task cannot be unarchived, the bulk operation is aborted.

With --json, one task prints an object and several print an array.
Each task's changed field is 'false' when it was already in the requested state.

Example: zinn task unarchive MDR-1 MDR-2`,
  },
  claim: {
    summary: "Claim a task for a lease, so other agents and people can see who works on it.",
    effects: { domain: "update", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.claim,
    results: [jsonResult("TaskChange")],
    run: (args) => {
      const { values, positionals } = parseCommandArgs(args, taskInputs.claim);

      const lease = requireStringOption(
        taskInputs.claim.options.lease,
        values.lease,
        "lease",
        "A claim needs a lease: use --lease, such as --lease 30m",
      );
      const leaseMs = parseDurationInput(lease, "--lease")!;
      const isLeaseInRange = leaseMs >= MIN_CLAIM_LEASE_MS && leaseMs <= CLAIM_WORK_LIMIT_MS;
      if (!isLeaseInRange) {
        quit(
          `Use a lease from ${formatDurationInput(MIN_CLAIM_LEASE_MS)} through ${formatDurationInput(CLAIM_WORK_LIMIT_MS)}`,
          undefined,
          { argument: "--lease" },
        );
      }

      const actor = currentActor();
      const claimed = task.claim(
        {
          taskKey: positionals[0]!,
          leaseMs,
          force: values.force,
        },
        actor,
      );
      outputClaimChange(claimed, (entry) => `${entry.key} was unchanged`);
      noteNearbyClaims(actor);
    },
    help: `${generateCommandUsage("task claim", taskInputs.claim)}

Claim a task for a lease, so other agents and people can see who works on it.
--lease takes whole minutes or hours, such as 30m or 2h, from ${formatDurationInput(MIN_CLAIM_LEASE_MS)} through ${formatDurationInput(CLAIM_WORK_LIMIT_MS)}.
Any change the holder makes to the task, including a comment, renews the claim. So does task heartbeat.
A claim expires when its lease runs out, or ${formatDurationInput(CLAIM_WORK_LIMIT_MS)} after the holder last changed the task.
After that limit, only a change to the task renews it.
Claiming a task you hold renews your live claim or resumes your expired claim with the new lease.
Claiming someone else's expired claim replaces it. A live claim by someone else is a conflict, unless --force takes it over.
Agents are told apart by their session or thread, so an agent needs one its host sets, or ZINN_SESSION_ID.
Archived tasks cannot be claimed. Archiving a task or moving it to a review, done or cancelled column releases its claim.
If someone else is working on another task from the same folder, Zinn prints a note on stderr.
To turn the note off, set hints.nearbySessions to [] in settings.

Examples:
  zinn task claim MDR-1 --lease 30m
  zinn task claim MDR-1 --lease 2h --force`,
  },
  heartbeat: {
    summary: "Renew your claim on a task with its current lease.",
    effects: { domain: "update", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.heartbeat,
    results: [jsonResult("TaskChange")],
    run: (args) => {
      const taskKey = parseClaimedTaskKey(args);
      outputClaimChange(
        task.heartbeat(taskKey, currentActor()),
        (entry) => `${entry.key} was unchanged`,
      );
    },
    help: `${generateCommandUsage("task heartbeat", taskInputs.heartbeat)}

Renew your claim on a task with its current lease.
It fails when the task has no claim or someone else holds it.
It also fails ${formatDurationInput(CLAIM_WORK_LIMIT_MS)} after you last changed the task. After that, only a change to the task renews the claim.
A heartbeat resumes your expired claim unless someone else has claimed the task since.

Example: zinn task heartbeat MDR-1`,
  },
  release: {
    summary: "Release your claim on a task.",
    effects: { domain: "update", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: taskInputs.heartbeat,
    results: [jsonResult("TaskChange")],
    run: (args) => {
      const taskKey = parseClaimedTaskKey(args);
      outputClaimChange(
        task.release(taskKey, currentActor()),
        (entry) => `${entry.key} had no claim`,
      );
    },
    help: `${generateCommandUsage("task release", taskInputs.heartbeat)}

Release your claim on a task, even after it expires.
Someone else's claim is a conflict, even after it expires. Use task claim to replace an expired claim held by someone else.
Releasing a task without a claim does not do anything.
With --json, changed is false when the task had no claim.

Example: zinn task release MDR-1`,
  },
  delete: {
    summary: "Permanently delete tasks after confirmation.",
    effects: { domain: "delete", storage: "normal-open", external: [] },
    confirmation: { kind: "prompt", description: confirmationDescription },
    input: taskInputs.delete,
    results: [
      jsonResult("Task", { kind: "positionalCount", name: "task-key", min: 1, max: 1 }),
      jsonResult("TaskList", { kind: "positionalCount", name: "task-key", min: 2, max: null }),
    ],
    run: async (args: Array<string>) => {
      const { values, positionals } = parseCommandArgs(args, taskInputs.delete);

      const taskKeys = taskDeleteManySchema.parse(positionals);
      const taskMatches = taskKeys.map((taskKey) => task.getByKey(taskKey));
      const board = createColumnBoard();
      const presented = presentTasks(taskMatches, board);
      const canDelete = await confirmAction(
        `Are you sure you want to delete ${taskMatches.map((match) => match.key).join(", ")}?`,
        values.yes === true,
      );

      if (canDelete) {
        task.deleteMany(taskKeys, currentActor());
      }

      output(presented.length === 1 ? presented[0]! : presented, (entries) =>
        formatTaskList(Array.isArray(entries) ? entries : [entries], {
          prefix: canDelete ? "Deleted " : "Deletion cancelled for ",
          ...claimMarkProps(),
        }),
      );
    },
    help: `${generateCommandUsage("task delete", taskInputs.delete)}

Permanently delete one or more tasks, including archived tasks, after one confirmation.
Give task keys from any project, separated by space. If any of the tasks cannot be deleted, none are deleted.
Every key must exist and be distinct, ignoring case, before confirmation.
Use --yes to skip the confirmation prompt, for example in scripts or with --json.
With --json, one task prints an object and several an array.

Example: zinn task delete MDR-1 MDR-2`,
  },
  relation: relationRouter,
  comment: commentRouter,
  label: {
    add: {
      summary: "Add existing labels to a task. Label names are matched case-insensitively.",
      effects: { domain: "update", storage: "normal-open", external: [] },
      confirmation: { kind: "none" },
      input: taskInputs.label_add,
      results: [jsonResult("TaskChange")],
      run: (args) => {
        const props = parseTaskLabelArgs(args);
        const board = createColumnBoard();
        outputChanges(
          [task.label.add(props, currentActor())],
          (change) => presentTask(change.task, board),
          (entries) => formatTaskList(entries, claimMarkProps()),
          (entry) => `${entry.key} already had those labels`,
        );
      },
      help: `${generateCommandUsage("task label add", taskInputs.label_add)}

Add existing labels to a task. Label names are matched case-insensitively.
Already attached labels are unchanged.
With --json, changed is false when all the labels were already attached.`,
    },
    remove: {
      summary: "Remove existing labels from a task. Label names are matched case-insensitively.",
      effects: { domain: "update", storage: "normal-open", external: [] },
      confirmation: { kind: "none" },
      input: taskInputs.label_add,
      results: [jsonResult("TaskChange")],
      run: (args) => {
        const props = parseTaskLabelArgs(args);
        const board = createColumnBoard();
        outputChanges(
          [task.label.remove(props, currentActor())],
          (change) => presentTask(change.task, board),
          (entries) => formatTaskList(entries, claimMarkProps()),
          (entry) => `${entry.key} had none of those labels`,
        );
      },
      help: `${generateCommandUsage("task label remove", taskInputs.label_add)}

Remove existing labels from a task. Label names are matched case-insensitively.
Labels that are not attached are unchanged.
With --json, changed is false when none of the labels were attached.`,
    },
  },
} satisfies RouteDef;

function parseTaskKeys(args: Array<string>) {
  const { positionals } = parseCommandArgs(args, taskInputs.archive);

  return positionals;
}

function parseClaimedTaskKey(args: Array<string>) {
  const { positionals } = parseCommandArgs(args, taskInputs.heartbeat);

  return positionals[0]!;
}

/** Task row terminal props, with the caller checked when marking live claims */
function claimMarkProps() {
  return { ...readTerminalProps(), claimCaller: findCurrentActor };
}

/** Prints a claim command's task with its claim and when the lease ends */
function outputClaimChange(
  change: TaskChange & { resumedExpiredClaim?: boolean },
  describeUnchanged: (entry: PresentedTask) => string,
) {
  const board = createColumnBoard();
  outputChanges(
    [change],
    (claimChange) => presentTask(claimChange.task, board),
    (entries) =>
      formatTaskList(entries, {
        showsClaimDetail: true,
        resumedExpiredClaim: change.resumedExpiredClaim,
        ...claimMarkProps(),
      }),
    describeUnchanged,
  );
}

/** Points out live claims that others made from the caller's folder, unless settings turn it off */
function noteNearbyClaims(actor: Actor) {
  if (!resolveNearbySessions(getProcessSettings()).includes("folder")) {
    return;
  }

  const claims = task.nearbyClaims(actor);
  if (claims.length > 0) {
    diagnostic(formatNearbyClaims(claims, Date.now()));
  }
}

function parseTaskLabelArgs(args: Array<string>) {
  const { positionals } = parseCommandArgs(args, taskInputs.label_add);

  return { taskKey: positionals[0]!, labelNames: positionals.slice(1) };
}

type NewTaskRelationFlags = {
  parent?: string;
  "depends-on"?: Array<string>;
  "duplicate-of"?: string;
  related?: Array<string>;
};

// The new task is the source of each relation, so a flag names the type from its point of view.
function parseNewTaskRelations(flags: NewTaskRelationFlags) {
  const targetsByType: Array<[TaskRelationType, Array<string>]> = [
    ["subtask", flags.parent === undefined ? [] : [flags.parent]],
    ["dependency", flags["depends-on"] ?? []],
    ["duplicate", flags["duplicate-of"] === undefined ? [] : [flags["duplicate-of"]]],
    ["related", flags.related ?? []],
  ];

  return targetsByType.flatMap(([relation_type, targetTaskKeys]) =>
    targetTaskKeys.map((targetTaskKey) => ({ relation_type, targetTaskKey })),
  );
}

function parseDue(value: string | undefined, flag = "--due") {
  return value?.toLowerCase() === "none" ? null : parseTimestampInput(value, flag);
}

function checkClaimFilterOptions(values: Record<string, unknown>) {
  const inputs = getOptionInputs(values);
  if (claimFilterConstraints.some((constraint) => violatesConstraint(constraint, inputs))) {
    quit("--unclaimed cannot be combined with --claimed or --claimed-by", undefined, {
      argument: "--unclaimed",
    });
  }
}

function parseClaimedBy(value: string | undefined) {
  if (value !== "@me") {
    return value;
  }

  const actor = currentActor();
  const hasIdentity = actor.sessionId != null || actor.threadId != null;
  if (actor.kind === "agent" && !hasIdentity) {
    quit(
      "An agent needs a session or thread to use --claimed-by @me. Set ZINN_SESSION_ID to the agent's session.",
      undefined,
      { argument: "--claimed-by", field: ["sessionId"] },
    );
  }

  return actor;
}

function parseDeadlineFilters(values: { "due-since"?: string; "due-until"?: string }) {
  const dueSince = parseTimestampInput(values["due-since"], "--due-since");
  const dueUntil = parseTimestampInput(values["due-until"], "--due-until");
  const hasReversedBounds = dueSince !== undefined && dueUntil !== undefined && dueSince > dueUntil;
  if (hasReversedBounds) {
    quit("--due-until must be at or after --due-since", undefined, { argument: "--due-until" });
  }

  return { dueSince, dueUntil };
}

function parsePriority(value: string | undefined, flag = "--priority") {
  const normalizedPriority = value?.toLowerCase();
  if (normalizedPriority === undefined) {
    return undefined;
  }

  if (normalizedPriority === "none") {
    return null;
  }

  const priority = taskPrioritySchema.safeParse(normalizedPriority);
  if (!priority.success) {
    quit("Priority must be low, medium, high, urgent, or none", undefined, {
      argument: flag,
    });
  }

  return priority.data;
}
