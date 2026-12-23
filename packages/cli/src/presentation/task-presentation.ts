import type { PresentedTask, PresentedTaskDetail } from "../result-schemas.js";
import type { PresentedActivity } from "./activity-presentation.js";
import type { TerminalProps } from "./color.js";
import type { ColumnBoard } from "./column-presentation.js";
import type { RowCell } from "./row-layout.js";
import type {
  Actor,
  ClaimHolderMatch,
  NearbyClaim,
  OthersClaim,
  TaskSearchMatch,
  TaskWithKey,
} from "@zinn-dev/core";

import { label, matchClaimHolder, task } from "@zinn-dev/core";

import { claimSessionItem, views } from "../views.js";
import {
  formatActivityList,
  formatActorLabel,
  formatActorWithSession,
} from "./activity-presentation.js";
import { columnNameCell, columnPlacement, createColumnBoard } from "./column-presentation.js";
import { formatCommentList } from "./comment-presentation.js";
import { replaceControlCharacters } from "./control-characters.js";
import { formatSearchExcerpt } from "./excerpt-presentation.js";
import { labelNameCell } from "./label-presentation.js";
import { formatRelationList } from "./relation-presentation.js";
import { formatCell, formatCellSeparator, formatRows } from "./row-layout.js";
import { formatSection } from "./section.js";
import { formatLocalTime } from "./time.js";

const EMPTY_CELL_MARKER = "-";
const LABEL_NAME_SEPARATOR = ", ";
const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const priorityWords = views.words.priorities;
const claimHolderGlyphs = views.glyphs.claimHolder;
const CLAIM_MARKS = {
  holder: claimHolderGlyphs.thisSession.glyph,
  other: claimHolderGlyphs.otherHolder.glyph,
  unknown: claimHolderGlyphs.unknownOwnership.glyph,
} satisfies Record<ClaimHolderMatch, string>;

/** Without a known caller, nobody can tell whose claim it is */
function matchCaller(
  claim: Parameters<typeof matchClaimHolder>[0],
  caller: Actor | null,
): ClaimHolderMatch {
  return caller === null ? "unknown" : matchClaimHolder(claim, caller);
}

export function taskPriorityCell(
  priority: PresentedTask["priority"],
  showsFullPriority: boolean,
): RowCell {
  const hasNoPriority = priority == null || priority === "";
  if (hasNoPriority) {
    return { text: EMPTY_CELL_MARKER, style: "dim" };
  }

  if (Object.hasOwn(priorityWords, priority)) {
    const { word, initial } = priorityWords[priority as keyof typeof priorityWords];
    return { text: showsFullPriority ? word : initial };
  }

  const priorityInitial = priority[0]!.toUpperCase();
  return { text: showsFullPriority ? `${priorityInitial}${priority.slice(1)}` : priorityInitial };
}

/**
 * `PresentedTask` carries label names and IDs, without colors.
 * Text output looks the colors up from the label definitions instead.
 */
export function getLabelColorsByName() {
  return new Map(label.getAll().map((labelMatch) => [labelMatch.name, labelMatch.color]));
}

export function formatLabelNames(
  labelNames: Array<string>,
  labelColorsByName: ReadonlyMap<string, string>,
) {
  return labelNames
    .map((labelName) => formatCell(labelNameCell(labelName, labelColorsByName.get(labelName)!)))
    .join(LABEL_NAME_SEPARATOR);
}

/** Shapes many tasks with one label read for all of them */
export function presentTasks(
  taskMatches: ReadonlyArray<TaskWithKey>,
  board: ColumnBoard = createColumnBoard(),
): Array<PresentedTask> {
  const labelsByTaskId = task.label.getAllByTaskIds(taskMatches.map((taskMatch) => taskMatch.id));

  return taskMatches.map((taskMatch) => {
    const labels = labelsByTaskId.get(taskMatch.id)!;
    const projectColumns = board(taskMatch.project_id);
    const columnMatch = projectColumns.find(
      (boardColumn) => boardColumn.id === taskMatch.column_id,
    )!;
    const placement = columnPlacement(projectColumns, taskMatch.column_id);

    return {
      id: taskMatch.id,
      key: taskMatch.key,
      project_id: taskMatch.project_id,
      status: taskMatch.archived_at == null ? "Active" : "Archived",
      column: columnMatch.name,
      column_id: taskMatch.column_id,
      is_first: placement.is_first,
      is_last: placement.is_last,
      column_category: columnMatch.category ?? null,
      title: taskMatch.title,
      description: taskMatch.description,
      priority: taskMatch.priority,
      due_at: taskMatch.due_at ?? null,
      labels: labels.map((label) => label.name),
      label_ids: labels.map((label) => label.id),
      created_at: taskMatch.created_at,
      updated_at: taskMatch.updated_at,
      claim: presentClaim(taskMatch.claim),
    };
  });
}

export function presentTask(taskMatch: TaskWithKey, board?: ColumnBoard): PresentedTask {
  return presentTasks([taskMatch], board)[0]!;
}

export function presentTaskSearchResults(
  taskMatches: Array<TaskWithKey>,
  matchesByTaskId: ReadonlyMap<string, Array<TaskSearchMatch>> | undefined,
): Array<PresentedTask & { matches?: Array<TaskSearchMatch> }> {
  const tasks = presentTasks(taskMatches);
  if (matchesByTaskId === undefined) {
    return tasks;
  }
  return tasks.map((task) => ({ ...task, matches: matchesByTaskId.get(task.id)! }));
}

function presentClaim(claim: TaskWithKey["claim"]): PresentedTask["claim"] {
  if (claim == null) {
    return null;
  }

  return {
    state: claim.state,
    actor_kind: claim.actor_kind,
    actor_name: claim.actor_name,
    actor_session_id: claim.actor_session_id,
    actor_thread_id: claim.actor_thread_id,
    claimed_at: claim.claimed_at,
    renewed_at: claim.renewed_at,
    worked_at: claim.worked_at,
    lease_ms: claim.lease_ms,
    expires_at: claim.expires_at,
  };
}

function formatClaimDuration(durationMs: number) {
  const totalMinutes = Math.floor(durationMs / MS_PER_MINUTE);
  if (totalMinutes === 0) {
    return "<1m";
  }

  const hours = Math.floor(totalMinutes / MINUTES_PER_HOUR);
  const minutes = totalMinutes % MINUTES_PER_HOUR;
  const parts: Array<string> = [];

  if (hours > 0) {
    parts.push(`${hours}h`);
  }

  if (minutes > 0) {
    parts.push(`${minutes}m`);
  }

  return parts.join(" ");
}

/** Who holds the claim, and optionally when its lease ends or ended */
function formatClaim(
  claim: NonNullable<PresentedTask["claim"]>,
  options: {
    /** Follows the holder with its short session or thread ID */
    showsHolderSession: boolean;
    showsExpiry: boolean;
    resumedExpiredClaim?: boolean;
    claimReadAt?: number;
    expiredClaimReadAt?: number;
  },
) {
  const holder = options.showsHolderSession
    ? formatActorWithSession(claim)
    : formatActorLabel(claim);

  if (!options.showsExpiry) {
    if (claim.state === "expired" && options.expiredClaimReadAt !== undefined) {
      const elapsed = formatClaimDuration(options.expiredClaimReadAt - claim.expires_at);
      return `Claim by ${holder} (expired ${elapsed} ago)`;
    }

    const countdownText =
      options.claimReadAt === undefined
        ? ""
        : ` (${formatClaimDuration(claim.expires_at - options.claimReadAt)} left)`;

    return `Claimed by ${holder}${countdownText}`;
  }

  const expiresAt = formatLocalTime(claim.expires_at, { includesSeconds: true });
  if (options.resumedExpiredClaim) {
    return `Resumed expired claim by ${holder} until ${expiresAt}`;
  }

  return claim.state === "live"
    ? `Claimed by ${holder} until ${expiresAt}`
    : `Claim by ${holder} expired at ${expiresAt}`;
}

/** The holder of someone else's claim. Only a person's claim goes without "another session" */
function formatOtherHolder(claim: OthersClaim) {
  const holder = replaceControlCharacters(formatActorWithSession(claim), {
    keepsLineBreaks: false,
  });
  return claim.actor_kind === "human" ? holder : `another session: ${holder}`;
}

const CLAIMED_TASK_WRITES = {
  release: (taskKey, holder) => `You released the claim on ${taskKey} held by ${holder}`,
  commentCreate: (taskKey, holder) => `You commented on ${taskKey}, claimed by ${holder}`,
  commentEdit: (taskKey, holder) => `You edited a comment on ${taskKey}, claimed by ${holder}`,
  commentDelete: (taskKey, holder) => `You deleted a comment on ${taskKey}, claimed by ${holder}`,
  blockerAdd: (taskKey, holder) => `You added a blocker to ${taskKey}, claimed by ${holder}`,
  duplicateMark: (taskKey, holder) =>
    `You marked ${taskKey} as a duplicate. It is claimed by ${holder}`,
} satisfies Record<string, (taskKey: string, holder: string) => string>;
export type ClaimedTaskWrite = keyof typeof CLAIMED_TASK_WRITES;

/** One line about the caller's write to a task that someone else claimed */
export function formatClaimedTaskWrite(
  write: ClaimedTaskWrite,
  claim: OthersClaim,
  readAt: number,
) {
  const timeLeft = formatClaimDuration(claim.expires_at - readAt);
  return `${CLAIMED_TASK_WRITES[write](claim.key, formatOtherHolder(claim))} (${timeLeft} left)`;
}

/** One line about one or more claims made from the caller's folder */
export function formatNearbyClaims(claims: Array<NearbyClaim>, readAt: number) {
  if (claims.length > 1) {
    return `Also claimed in this folder: ${claims.length} tasks. List live claims with: zinn task list --all-projects --claimed`;
  }

  const claim = claims[0]!;
  return `Also claimed in this folder: ${claim.key}, by ${formatOtherHolder(claim)}, ${formatClaimDuration(readAt - claim.claimed_at)} ago`;
}

const SEARCH_SOURCE_LABELS = { key: "Task key", title: "Title", description: "Description" };

function formatTaskSearchExcerpt(match: TaskSearchMatch) {
  const source =
    match.field === "comment" ? `Comment ${match.comment_key}` : SEARCH_SOURCE_LABELS[match.field];
  return `\n  ${formatSearchExcerpt(source, match)}`;
}

export function formatTaskList(
  presentedTasks: Array<PresentedTask & { matches?: Array<TaskSearchMatch> }>,
  options: {
    showsStatus?: boolean;
    showsFullPriority?: boolean;
    prefix?: string;
    labelColorsByName?: ReadonlyMap<string, string>;
    /** Shows an expired claim too, and when each claim's lease ends */
    showsClaimDetail?: boolean;
    /** Displays the claim holder's recorded session or thread following the claim */
    showsClaimSession?: boolean;
    /** Read time for the remaining lease in compact claim-filtered rows */
    claimReadAt?: number;
    /** Read time for elapsed expiry in compact unclaimed rows */
    expiredClaimReadAt?: number;
    resumedExpiredClaim?: boolean;
    /** In a terminal, marks a live claim by whether this caller holds it. Called only then. */
    claimCaller?: () => Actor | null;
  } & TerminalProps = {},
) {
  const labelColorsByName = options.labelColorsByName ?? getLabelColorsByName();
  const showsExpiredClaims = options.expiredClaimReadAt !== undefined && !options.showsClaimDetail;

  return formatRows(
    presentedTasks.map((presentedTask) => {
      const statusCells: Array<RowCell> = options.showsStatus
        ? [{ text: presentedTask.status }]
        : [];
      const hasLabels = presentedTask.labels.length > 0;
      // The last cell is never padded, so the color codes in its separator and label names do not affect column widths.
      const labelNames = formatLabelNames(presentedTask.labels, labelColorsByName);
      const labels = hasLabels ? `${formatCellSeparator()}${labelNames}` : "";
      const deadline =
        presentedTask.due_at == null
          ? ""
          : `${formatCellSeparator()}Due ${formatLocalTime(presentedTask.due_at, { includesSeconds: true })}`;
      const showsClaimDetail = options.showsClaimDetail ?? false;
      const claim = presentedTask.claim;
      const showsClaim =
        claim != null && (claim.state === "live" || showsClaimDetail || showsExpiredClaims);
      const claimCaller = options.isTerminal === true ? options.claimCaller : undefined;
      const liveClaim = claim?.state === "live" ? claim : null;
      const claimMark =
        liveClaim !== null && claimCaller !== undefined
          ? `${CLAIM_MARKS[matchCaller(liveClaim, claimCaller())]} `
          : "";
      const claimSessionId = claim?.actor_session_id ?? claim?.actor_thread_id ?? null;
      const showsHolderSession =
        options.showsClaimSession !== true && (liveClaim !== null || showsExpiredClaims);
      const claimText = showsClaim
        ? `${formatCellSeparator()}${claimMark}${formatClaim(claim, {
            showsHolderSession,
            showsExpiry: showsClaimDetail,
            resumedExpiredClaim: options.resumedExpiredClaim,
            claimReadAt: options.claimReadAt,
            expiredClaimReadAt: options.expiredClaimReadAt,
          })}`
        : "";
      const claimSessionText =
        showsClaim && options.showsClaimSession === true && claimSessionId !== null
          ? `${formatCellSeparator()}${claimSessionItem.label}: ${claimSessionId}`
          : "";
      const excerpts = presentedTask.matches?.map(formatTaskSearchExcerpt).join("") ?? "";

      return [
        { text: `${options.prefix ?? ""}${presentedTask.key}` },
        ...statusCells,
        columnNameCell(presentedTask.column, presentedTask.column_category),
        taskPriorityCell(presentedTask.priority, options.showsFullPriority ?? false),
        {
          text: `${presentedTask.title}${deadline}${claimText}${claimSessionText}${labels}${excerpts}`,
        },
      ];
    }),
  );
}

function formatTaskTimestamps(
  task: Pick<PresentedTaskDetail, "created_at" | "updated_at">,
  items: ReadonlyArray<{ role: "createdAt" | "updatedAt"; label: string }>,
) {
  const timestamps = { createdAt: task.created_at, updatedAt: task.updated_at };
  return formatRows([
    items.map(({ role, label }) => ({
      text: `${label}: ${formatLocalTime(timestamps[role])}`,
      style: "dim",
    })),
  ]);
}

/**
 * The task row followed by its description, relation, comment
 *  and history sections, each shown when it has content.
 * In a terminal, section headings sit in a rule that fills the line.
 */
export function formatTaskDetail(
  presentedTask: PresentedTaskDetail,
  options: {
    history?: Array<PresentedActivity>;
    labelColorsByName?: ReadonlyMap<string, string>;
    claimCaller?: () => Actor | null;
  } & TerminalProps = {},
) {
  const sections = views.taskDetail.sections.flatMap((section) => {
    let content: string | null;

    switch (section.id) {
      case "task":
        return [
          formatTaskList([presentedTask], {
            showsStatus: presentedTask.status === "Archived",
            showsFullPriority: true,
            showsClaimDetail: true,
            showsClaimSession: true,
            labelColorsByName: options.labelColorsByName,
            isTerminal: options.isTerminal,
            claimCaller: options.claimCaller,
          }),
        ];
      case "description":
        content =
          presentedTask.description == null
            ? null
            : replaceControlCharacters(presentedTask.description);
        break;
      case "relations":
        content = formatRelationList(presentedTask.relations) || null;
        break;
      case "comments":
        content = formatCommentList(presentedTask.comments) || null;
        break;
      case "history":
        content = formatActivityList(options.history ?? []) || null;
        break;
      case "times":
        return [formatTaskTimestamps(presentedTask, section.items)];
    }

    return content == null ? [] : [formatSection(section.heading, content, options)];
  });
  return sections.join("\n\n");
}
