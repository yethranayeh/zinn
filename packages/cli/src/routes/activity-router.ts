import type { CommandInput, InputConstraint } from "../input.js";
import type { RouteDef } from "../types.js";
import type {
  Activity,
  ActivityFollower,
  ActivityFollowInput,
  ActivityTextMatch,
} from "@zinn-dev/core";

import {
  activity,
  activityActionSchema,
  activityChangedFieldSchema,
  activityChangedFieldsWithOptionalValue,
  activityChangedFieldsWithoutValue,
  activityChangedSchema,
  activityIdSchema,
  activityListSchema,
  CoreError,
  InputValidationError,
  readSnapshot,
} from "@zinn-dev/core";

import { parseActorFilter } from "../actor.js";
import { durationPattern, formatDurationInput, parseDurationInput } from "../duration-input.js";
import { CliError } from "../errors.js";
import { FOLLOW_POLL_INTERVAL_MS, followUntilStopped, POLLING_FINISHED } from "../follow.js";
import { generateCommandUsage, getOptionInputs, violatesConstraint } from "../input.js";
import { diagnostic, getOutputMode, output, outputStream, quit, parseCommandArgs } from "../lib.js";
import { formatListContinuation } from "../list-continuation.js";
import { listLimitOption, listLimitDescription, parseListLimit } from "../list-limit.js";
import { formatActivityList, presentActivities } from "../presentation/activity-presentation.js";
import { readTerminalProps } from "../presentation/color.js";
import { jsonResult } from "../results.js";
import { parseTimestampInput } from "../timestamp-input.js";
import { joinWithAnd } from "../word-list.js";

const changedFieldList = activityChangedFieldSchema.options.join(", ");
const changedFieldsWithoutValue = joinWithAnd(activityChangedFieldsWithoutValue);
const changedFieldsWithValue = joinWithAnd(
  activityChangedFieldsWithOptionalValue.map((field) =>
    field === "labels" ? "added labels" : field,
  ),
);
const changedValueHelp = `Values apply to ${changedFieldsWithValue}, ignoring case.`;

const changedTextMatchesConstraint = {
  kind: "requires",
  input: "option:with-matches",
  requires: "option:json",
} as const satisfies InputConstraint;
const changedTextQueryConstraint = {
  kind: "requires",
  input: "option:with-matches",
  requires: "option:changed-text",
} as const satisfies InputConstraint;

/** Filter options shared by `activity list` and `activity wait` */
const activityFilterOptions = {
  project: { type: "string", value: { kind: "project-key", name: "project-key" } },
  "project-id": {
    type: "string",
    value: {
      kind: "project-id",
      name: "project-id",
      description: "Full project UUID; canonical or compact, case-insensitive",
    },
  },
  task: { type: "string", value: { kind: "task-key", name: "task-key" } },
  "task-id": {
    type: "string",
    value: {
      kind: "task-id",
      name: "task-id",
      description: "Full task UUID; canonical or compact, case-insensitive",
    },
  },
  "show-deleted": { type: "boolean" },
  session: {
    type: "string",
    value: {
      kind: "text",
      name: "id|@me",
      description:
        "Full case-sensitive session ID (or thread ID if no session is recorded), or @me for the current actor.",
    },
  },
  "exclude-session": {
    type: "string",
    value: {
      kind: "text",
      name: "id|@me",
      description:
        "Leave out the changes that --session selects with the same value: a full case-sensitive session ID (or thread ID if no session is recorded), or @me for the current actor.",
    },
  },
  thread: {
    type: "string",
    value: {
      kind: "text",
      name: "id|@me",
      description: "Full case-sensitive thread ID, or @me for the current actor's thread.",
    },
  },
  client: {
    type: "string",
    value: {
      kind: "text",
      name: "name",
      description: "Match a client name or its colon-separated parts, including case.",
    },
  },
  since: {
    type: "string",
    value: {
      kind: "timestamp",
      name: "time",
      description:
        "Inclusive lower bound. Integer epoch milliseconds or YYYY-MM-DDTHH:mm:ss with Z or a numeric offset. Optional fractional seconds have 1 to 3 digits.",
    },
  },
  until: {
    type: "string",
    value: {
      kind: "timestamp",
      name: "time",
      description:
        "Inclusive upper bound in the same formats as --since. Must be at or after --since.",
    },
  },
  action: {
    type: "string",
    multiple: true,
    value: { kind: "activity-action", name: "action", choices: activityActionSchema.options },
  },
  changed: {
    type: "string",
    multiple: true,
    value: {
      kind: "activity-change",
      name: "field[=value]",
      pattern: String.raw`^(?:(?:${activityChangedFieldsWithOptionalValue.join("|")})(?:=[\s\S]+)?|${activityChangedFieldsWithoutValue.join("|")})$`,
      description: `Fields: ${changedFieldList}. Omit the value to match any change. ${changedValueHelp} priority=none matches an unassigned priority.`,
    },
  },
  "changed-text": {
    type: "string",
    multiple: true,
    value: {
      kind: "text",
      name: "query",
      description:
        "Words that match the start of words in order, ignoring case, accents and punctuation between them.",
    },
  },
  "with-matches": { type: "boolean", description: "Include match excerpts in JSON results" },
} as const;

const selectorConstraint = {
  kind: "exclusive",
  members: ["option:project", "option:project-id", "option:task", "option:task-id"],
} as const satisfies InputConstraint;
const deletedHistoryConstraint = {
  kind: "requiresAny",
  input: "option:show-deleted",
  members: ["option:project", "option:task"],
} as const satisfies InputConstraint;
const followLimitConstraint = {
  kind: "exclusive",
  members: ["option:follow", "option:limit"],
} as const satisfies InputConstraint;
const filterNote =
  "Repeated --action flags match any listed action. Repeated --changed filters for one field match any of them. Repeated --changed-text queries match an event where any of them changed. Different fields must match the same event. All other filters must also match";

/** The shortest and longest wait that --timeout accepts */
const MIN_WAIT_MS = 60_000;
const MAX_WAIT_MS = 86_400_000;
/** Ends a default wait within the 10-minute limit of a Claude Code shell call */
const DEFAULT_WAIT_MS = 540_000;

const activityInputs = {
  list: {
    options: {
      ...activityFilterOptions,
      follow: { type: "boolean" },
      limit: listLimitOption,
      "starting-after": { type: "string", value: { kind: "activity-id", name: "id" } },
    },
    forms: [{ id: "default", positionals: [] }],
    constraints: [
      selectorConstraint,
      deletedHistoryConstraint,
      followLimitConstraint,
      changedTextMatchesConstraint,
      changedTextQueryConstraint,
    ],
    notes: [
      "With --follow, the command prints activity committed after it starts, or after the --starting-after event in commit order, oldest first, and runs until stopped.",
      `${filterNote}, before --limit applies.`,
    ],
  },
  wait: {
    options: {
      ...activityFilterOptions,
      "starting-after": { type: "string", value: { kind: "activity-id", name: "id" } },
      timeout: {
        type: "string",
        aliases: ["for"],
        value: {
          kind: "duration",
          name: "duration",
          pattern: durationPattern,
          description: `Whole minutes or hours, such as 30m or 2h, from ${formatDurationInput(MIN_WAIT_MS)} through ${formatDurationInput(MAX_WAIT_MS)}. Default ${formatDurationInput(DEFAULT_WAIT_MS)}.`,
        },
      },
    },
    forms: [{ id: "default", positionals: [] }],
    constraints: [
      selectorConstraint,
      deletedHistoryConstraint,
      changedTextMatchesConstraint,
      changedTextQueryConstraint,
    ],
    notes: [
      "The command waits until matching activity is committed after it starts, or after the --starting-after event in commit order, prints every match available then, oldest first, and exits. After --timeout without a match, it fails with the error code timed_out.",
      `${filterNote}.`,
    ],
  },
  view: {
    options: {},
    forms: [
      {
        id: "default",
        positionals: [{ name: "activity-id", min: 1, max: 1, value: { kind: "activity-id" } }],
      },
    ],
    constraints: [],
  },
} as const satisfies Record<string, CommandInput>;

export const activityRouter = {
  list: {
    summary: "List recorded activity across the database, newest first.",
    effects: { domain: "read", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: activityInputs.list,
    results: [
      jsonResult("ActivityList", {
        kind: "booleanOptions",
        values: { follow: false, "with-matches": false },
      }),
      jsonResult("ActivityListWithMatches", {
        kind: "booleanOptions",
        values: { follow: false, "with-matches": true },
      }),
      jsonResult(
        "Activity",
        { kind: "booleanOptions", values: { follow: true, "with-matches": false } },
        "json-lines",
      ),
      jsonResult(
        "ActivityWithMatches",
        { kind: "booleanOptions", values: { follow: true, "with-matches": true } },
        "json-lines",
      ),
    ],
    run: (args) => {
      const { values, tokens } = parseCommandArgs(args, activityInputs.list);
      const optionInputs = getOptionInputs(values);

      if (violatesConstraint(followLimitConstraint, optionInputs)) {
        quit("--limit cannot be used with --follow", undefined, { argument: "--limit" });
      }

      const { selection, filters, isText } = parseActivityFilters(values);
      const limit = parseListLimit(values.limit);

      if (values.follow === true) {
        const follower = readSelectedActivity(values, () =>
          activity.follow({ ...filters, startingAfter: values["starting-after"] }),
        );

        // The first poll runs at once, so activity after --starting-after prints without delay.
        return followUntilStopped(
          async (signal) => {
            const polled = pollFollower(values, follower, selection, isText, () => ({
              outcome: "so following stopped. Run the command again to follow new activity.",
            }));
            await outputStream(polled.events, () => formatActivityList(polled.presented), signal);
          },
          FOLLOW_POLL_INTERVAL_MS,
          0,
        );
      }

      const input = { ...filters, limit, startingAfter: values["starting-after"] };
      const page = readSelectedActivity(values, () =>
        readWithActivityPresentation(activityListSchema, input, () => {
          const page = activity.getAll(input);
          return {
            ...page,
            ...presentEvents(page.events, page.matchesByEventId, selection, isText),
          };
        }),
      );

      output(page.events, () => formatActivityList(page.presented));
      if (page.nextCursor !== undefined) {
        diagnostic(
          `More activity. Continue with: ${formatListContinuation(
            ["activity", "list"],
            [],
            tokens,
            "starting-after",
            page.nextCursor,
          )}`,
        );
      }
    },
    help: `${generateCommandUsage("activity list", activityInputs.list)}

List recorded activity across the database, newest first.
Returns all matching events unless --limit is supplied.

--task <key>       Select an existing active or archived task.
--project <key>    Select an existing project's activity, including deleted tasks.
--project-id <uuid> Select one project identity, including deleted projects.
                   Requires a full UUID.
--show-deleted     Also include deleted identities sharing the selected key.
--task-id <uuid>   Select one task identity, including deleted tasks.
                   Requires a full UUID.
--session <id|@me> Select the changes of one session. Use @me for your own changes.
                   zinn whoami shows who you are. If a change has no session,
                   Zinn compares its thread ID. IDs match exactly, including case.
--exclude-session <id|@me> Leave out the changes of one session. Use @me to leave
                   out your own. Zinn leaves out exactly the changes that
                   --session selects with the same value.
--thread <id|@me>  Select the changes of one thread. Use @me for your current
                   thread. IDs match exactly, including case.
--client <name>    Match a client name or its colon-separated parts, including case.
                   zinn-opencode matches zinn-opencode and zinn-opencode:panel.
                   Versions are ignored. Names are taken from whitespace-separated tokens.
--since <time>     Include events at or after this time.
--until <time>     Include events at or before this time.
--action <action>  Match a recorded action. Repeat to match any listed action.
--changed <field>[=<value>] Match a task field change, with an optional value.
                   Fields: ${changedFieldList}.
                   ${changedValueHelp}
                   Without a value, labels match additions and removals.
                   Use ${changedFieldsWithoutValue} without a value.
                   Use priority=none for an unassigned priority.
--changed-text <query> Match task events that add or remove the query in a title,
                   description or comment. Repeat to match any query.
--with-matches     Include excerpts of the added or removed text. Requires --json
                   and --changed-text.
--follow           Print new activity as it is committed, until stopped.
--limit <n>        ${listLimitDescription}
--starting-after <id> Continue after this activity ID: with older events, or with
                   --follow, with newer events in commit order.

Continuation accepts the same IDs as activity view. The cursor event need not
match the filters. Omit --limit to return every remaining match.
When more matches exist, stderr gives the command to continue, including with --json.

Use one of --project, --project-id, --task or --task-id.
--show-deleted requires --project or --task.
Repeated --action flags match any listed action.
Repeated --changed filters for one field match any of them.
Repeated --changed-text queries match an event where any of them changed.
Different fields must match the same event. All other filters must also match.
Initial task values also match. Column and label names match as recorded.

--changed-text follows git log -S: an event matches when the query occurs a
different number of times in its new text than in its old text. Creating a
task or comment adds its text. Deleting a comment removes its text, and
deleting a task removes its title.
Each word matches the start of a word, ignoring case and accents. Several words
match as one phrase, in order and adjacent, ignoring punctuation between them.
task search instead matches each word anywhere in a task.

Times accept integer epoch milliseconds or YYYY-MM-DDTHH:mm:ss with Z or a
numeric offset such as +01:00. Optional fractional seconds have 1 to 3 digits.
Both bounds are inclusive. --until must be at or after --since.

--follow prints the activity committed after it starts, oldest first, and the
filters apply to it. With --starting-after, it first prints the matches committed
after that event, then keeps following. It ends on Ctrl-C, once its output is
closed, and with an error when the database schema changes, including a restore,
migration or reindex, or when its file is replaced or removed.
--follow cannot be used with --limit.

Use activity view <activity-id> for complete recorded changes.
With --json, return an array of full activity records. --with-matches adds an
excerpt for each title, description or comment where a query was added or
removed, with the query as given.
With --follow --json, print each full activity record as one JSON object per line.

Examples:
  zinn activity list --limit 10
  zinn activity list --project APP
  zinn activity list --session @me --limit 10
  zinn activity list --task APP-2 --exclude-session @me
  zinn activity list --client zinn-opencode:panel
  zinn activity list --since 2026-10-25T00:00:00Z --until 2026-10-25T12:00:00Z
  zinn activity list --action comment_create --action comment_edit
  zinn activity list --action edit --changed description
  zinn activity list --changed column=Review
  zinn activity list --changed priority=high --changed labels=bug
  zinn activity list --changed-text 'release name'
  zinn activity list --task APP-2 --changed-text draft --json --with-matches
  zinn activity list --task APP-2
  zinn activity list --task APP-2 --show-deleted
  zinn activity list --follow --changed column=Review
  zinn activity list --follow --starting-after 019abcdf-1234-7abc-8def-0123456789ab`,
  },
  wait: {
    summary: "Wait until matching activity is committed, print it and exit.",
    effects: { domain: "read", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: activityInputs.wait,
    results: [
      jsonResult(
        "Activity",
        { kind: "booleanOption", name: "with-matches", value: false },
        "json-lines",
      ),
      jsonResult(
        "ActivityWithMatches",
        { kind: "booleanOption", name: "with-matches", value: true },
        "json-lines",
      ),
    ],
    run: (args) => {
      const { values, tokens } = parseCommandArgs(args, activityInputs.wait);
      const { selection, filters, isText } = parseActivityFilters(values);
      const waitMs =
        parseDurationInput(
          values.timeout,
          "--timeout",
          "--timeout sets how long to wait. Use whole minutes or hours, such as 30m or 2h. Use --action to match an event, for example --action comment_create.",
        ) ?? DEFAULT_WAIT_MS;
      const isWaitInRange = waitMs >= MIN_WAIT_MS && waitMs <= MAX_WAIT_MS;
      if (!isWaitInRange) {
        quit(
          `Use a wait from ${formatDurationInput(MIN_WAIT_MS)} through ${formatDurationInput(MAX_WAIT_MS)}`,
          undefined,
          { argument: "--timeout" },
        );
      }

      const deadline = Date.now() + waitMs;
      const follower = readSelectedActivity(values, () =>
        activity.follow({ ...filters, startingAfter: values["starting-after"] }),
      );
      const formatContinuation = (cursorId: string) =>
        formatListContinuation(["activity", "wait"], [], tokens, "starting-after", cursorId);
      const formatContinueHelp = () => {
        const continueAfter = follower.readContinueAfter();
        if (continueAfter === undefined) {
          return undefined;
        }

        if (continueAfter.isLastRead) {
          return `Continue waiting with: ${formatContinuation(continueAfter.id)}`;
        }

        return `The last event the wait read is no longer in the database.\nContinue after the newest event before it with: ${formatContinuation(continueAfter.id)}`;
      };

      return followUntilStopped(
        async (signal) => {
          const polled = pollFollower(values, follower, selection, isText, () => ({
            outcome: "so the wait stopped.",
            help: formatContinueHelp(),
          }));
          if (polled.events.length > 0) {
            await outputStream(polled.events, () => formatActivityList(polled.presented), signal);
            diagnostic(
              `Wait for the next match with: ${formatContinuation(polled.events.at(-1)!.id)}`,
            );
            return POLLING_FINISHED;
          }

          if (Date.now() >= deadline) {
            throw new CliError(
              `No matching activity was committed within ${formatDurationInput(waitMs)}`,
              "timed_out",
              undefined,
              formatContinueHelp(),
            );
          }
        },
        FOLLOW_POLL_INTERVAL_MS,
        0,
      );
    },
    help: `${generateCommandUsage("activity wait", activityInputs.wait)}

Wait until activity that matches the filters is committed, print it and exit.
Prints every match available at that moment, oldest first.

The filters are those of activity list, with the same meaning. See
zinn activity list --help. --until filters events by time. --timeout sets how long
to wait. --session @me and --thread @me wait for your own changes.
To watch a task while you work on it, add --exclude-session @me. Then your own
comments, edits and heartbeats do not end the wait. Changes by a subagent that
shares your session do not end it either. To wait for a subagent's report, use
--thread with its thread ID, or --session @me with --action comment_create.
--starting-after <id> Wait for activity committed after this event, in commit
                   order. Matches committed after it print at once. Accepts the
                   same IDs as activity view. The event need not match the
                   filters. Without it, the wait starts when the command starts.
--timeout <duration> Give up after this long. Whole minutes or hours, such as 30m or
                   2h, from ${formatDurationInput(MIN_WAIT_MS)} through ${formatDurationInput(MAX_WAIT_MS)}. Default ${formatDurationInput(DEFAULT_WAIT_MS)}.

After a match, stderr gives the command that waits for the next one, with
--starting-after set to the last event printed.
When --timeout runs out, the command fails with the error code timed_out. When the
database schema changes, including a restore, migration or reindex, or when its
file is replaced or removed, it fails with the error code conflict.
Either error's help gives the command that continues, with --starting-after set to the
newest event the wait had read. After a restore that removed that event, it is
the newest event created before it.
These commands continue without missing activity.
The wait also ends on Ctrl-C.

With --json, print each full activity record as one JSON object per line.

A wait loop runs a wait like the first example, acts on what it prints, then
runs the command stderr gives, like the second example.

Examples:
  zinn activity wait --task APP-2 --action comment_create
  zinn activity wait --task APP-2 --action comment_create --starting-after 019abcdf-1234-7abc-8def-0123456789ab
  zinn activity wait --task APP-2 --exclude-session @me
  zinn activity wait --changed column=Review --timeout 30m --json`,
  },
  view: {
    summary: "Show one recorded event with full activity/entity IDs, actor and complete changes.",
    effects: { domain: "read", storage: "normal-open", external: [] },
    confirmation: { kind: "none" },
    input: activityInputs.view,
    results: [jsonResult("Activity")],
    run: (args) => {
      const { positionals } = parseCommandArgs(args, activityInputs.view);

      const id = positionals[0]!;
      const { viewed, presented } = readWithActivityPresentation(activityIdSchema, id, () => {
        const event = activity.getById(id);
        return getOutputMode() === "json"
          ? { viewed: activity.attachTaskKeys([event])[0]!, presented: [] }
          : { viewed: event, presented: presentActivities([event], { showsFullIds: true }) };
      });
      output(viewed, () =>
        formatActivityList(presented, { showsDetails: true, ...readTerminalProps() }),
      );
    },
    help: `${generateCommandUsage("activity view", activityInputs.view)}

Show one recorded event with full activity/entity IDs, actor and complete changes.
Recorded text and line breaks are preserved.

Accepts, ignoring case:
  the full activity ID, hyphenated or as 32 hexadecimal digits
  the form zinn activity list shows, such as …456789ab, with or without the …
  a left prefix of at least eight hexadecimal digits
Eight hexadecimal digits without the … match an ID that starts or ends with them.
An ID that matches several events fails and lists their full IDs.
With --json, return one full activity record.

Examples:
  zinn activity view …456789ab
  zinn activity view 019abcdf-1234-7abc-8def-0123456789ab`,
  },
} satisfies RouteDef;

/** Validate input before opening the snapshot shared by activity reads and their lookups. */
function readWithActivityPresentation<Result>(
  schema: typeof activityListSchema | typeof activityIdSchema,
  input: unknown,
  read: () => Result,
): Result {
  const validation = schema.safeParse(input);
  if (!validation.success) {
    throw new InputValidationError(validation.error.issues);
  }

  return readSnapshot(read);
}

/** Reads the selected activity, reporting core's refusals with the flag that caused them */
function readSelectedActivity<Result>(
  values: { project?: string; task?: string; "show-deleted"?: boolean },
  read: () => Result,
): Result {
  try {
    return read();
  } catch (error) {
    const isInvalidUpperBound =
      error instanceof CoreError && error.kind === "input" && error.facts.field?.[0] === "until";

    if (isInvalidUpperBound) {
      throw new CliError(error.message, "invalid_input", {
        argument: "--until",
        field: error.facts.field,
      });
    }

    const isMissingCurrentSelection =
      (values.task !== undefined || values.project !== undefined) &&
      values["show-deleted"] !== true &&
      error instanceof CoreError &&
      error.kind === "missing" &&
      error.facts.entity === (values.project === undefined ? "task" : "project");

    if (isMissingCurrentSelection) {
      const selector = error.facts.entity === "project" ? "--project" : "--task";
      throw new CliError(
        error.message,
        "not_found",
        {
          entity: error.facts.entity,
          key: error.facts.key,
          source: "explicit",
          argument: selector,
        },
        `Use ${selector} ${values.project ?? values.task} --show-deleted to include deleted history.`,
      );
    }

    throw error;
  }
}

/** The values of the filters activity list and activity wait share */
type ActivityFilterValues = {
  project?: string;
  "project-id"?: string;
  task?: string;
  "task-id"?: string;
  "show-deleted"?: boolean;
  session?: string;
  "exclude-session"?: string;
  thread?: string;
  client?: string;
  since?: string;
  until?: string;
  action?: Array<string>;
  changed?: Array<string>;
  "changed-text"?: Array<string>;
  "with-matches"?: boolean;
};
type ActivitySelection = Pick<
  ActivityFollowInput,
  "projectKey" | "projectId" | "taskKey" | "taskId" | "showDeleted"
>;

/** Checks the shared filters and turns them into core input */
function parseActivityFilters(values: ActivityFilterValues) {
  const optionInputs = getOptionInputs(values);
  const isText = getOutputMode() === "text";

  if (violatesConstraint(selectorConstraint, optionInputs)) {
    const conflictingSelector = selectorConstraint.members.filter(
      (member) => optionInputs[member] !== undefined,
    )[1]!;

    quit("Use one of --project, --project-id, --task or --task-id", undefined, {
      argument: conflictingSelector.replace("option:", "--"),
    });
  }

  if (violatesConstraint(deletedHistoryConstraint, optionInputs)) {
    quit("--show-deleted requires --project or --task", undefined, {
      argument: "--show-deleted",
    });
  }

  if (
    violatesConstraint(changedTextMatchesConstraint, {
      ...optionInputs,
      "option:json": !isText,
    })
  ) {
    quit("Add --json to use --with-matches.", undefined, { argument: "--with-matches" });
  }

  if (violatesConstraint(changedTextQueryConstraint, optionInputs)) {
    quit("Add --changed-text to use --with-matches.", undefined, {
      argument: "--with-matches",
    });
  }

  const selection: ActivitySelection = {
    projectKey: values.project,
    projectId: values["project-id"],
    taskKey: values.task,
    taskId: values["task-id"],
    showDeleted: values["show-deleted"],
  };
  const filters: ActivityFollowInput = {
    ...selection,
    sessionId: parseActorFilter(values.session, "--session"),
    excludeSessionId: parseActorFilter(values["exclude-session"], "--exclude-session"),
    threadId: parseThreadFilter(values.thread),
    client: values.client,
    actions: values.action?.map((action) => {
      const parsed = activityActionSchema.safeParse(action);
      if (!parsed.success) {
        quit(
          `Unknown action "${action}". Use ${activityActionSchema.options.join(", ")}`,
          undefined,
          {
            argument: "--action",
          },
        );
      }

      return parsed.data;
    }),
    changed: values.changed?.map(parseChangedFilter),
    changedText: values["changed-text"],
    includeMatches: isText || values["with-matches"] === true,
    since: parseTimestampInput(values.since, "--since"),
    until: parseTimestampInput(values.until, "--until"),
  };

  return { selection, filters, isText };
}

/** Reads the ID given to --thread, with `@me` as the caller's thread */
function parseThreadFilter(value: string | undefined) {
  const selected = parseActorFilter(value, "--thread");
  if (selected === undefined || typeof selected === "string") {
    return selected;
  }

  if (selected.threadId == null) {
    quit(
      "You have no current thread, so --thread @me has nothing to select. Use --session @me to select your own changes.",
      undefined,
      { argument: "--thread", field: ["threadId"] },
    );
  }

  return selected.threadId;
}

/** The events as text output presents them, or as JSON records */
function presentEvents(
  events: Array<Activity>,
  matchesByEventId: ReadonlyMap<string, Array<ActivityTextMatch>> | undefined,
  selection: ActivitySelection,
  isText: boolean,
) {
  if (isText) {
    return {
      events,
      presented: presentActivities(events, { ...selection, matchesByEventId }),
    };
  }

  const keyed = activity.attachTaskKeys(events);
  return {
    events:
      matchesByEventId === undefined
        ? keyed
        : keyed.map((event) => ({ ...event, matches: matchesByEventId.get(event.id)! })),
    presented: [],
  };
}

/** Message and error help printed after a command's stop reason */
type FollowStopText = { outcome: string; help?: string };

/** Polls a follower once, ending the command with an error when it can read no further */
function pollFollower(
  values: ActivityFilterValues,
  follower: ActivityFollower,
  selection: ActivitySelection,
  isText: boolean,
  describeStop: () => FollowStopText,
) {
  const polled = readSelectedActivity(values, () =>
    readSnapshot(() => {
      const polled = follower.poll();
      return "stopped" in polled
        ? polled
        : presentEvents(polled.events, polled.matchesByEventId, selection, isText);
    }),
  );

  if ("stopped" in polled) {
    const reason =
      polled.stopped === "file_replaced"
        ? `The database file at ${polled.databasePath} was replaced or removed`
        : `The database schema at ${polled.databasePath} changed`;

    const { outcome, help } = describeStop();
    throw new CliError(
      `${reason}, ${outcome}`,
      "conflict",
      { entity: "database", databasePath: polled.databasePath },
      help,
    );
  }

  return polled;
}

function parseChangedFilter(input: string) {
  const separator = input.indexOf("=");
  const field = separator === -1 ? input : input.slice(0, separator);
  const value = input.slice(separator + 1);
  const filter = activityChangedSchema.safeParse(
    separator === -1
      ? { field }
      : {
          field,
          value: field === "priority" && value.toLowerCase() === "none" ? null : value,
        },
  );

  if (!filter.success) {
    quit(filter.error.issues[0]!.message, undefined, { argument: "--changed" });
  }

  return filter.data;
}
