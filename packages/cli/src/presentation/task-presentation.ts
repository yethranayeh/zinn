import type { Actor, ClaimHolderMatch, TaskSearchMatch, TaskWithKey } from "@zinn-dev/core";
import type { RowCell } from "./row-layout.js";
import type { PresentedTask, PresentedTaskDetail } from "../result-schemas.js";
import type { ColumnBoard } from "./column-presentation.js";
import type { PresentedActivity } from "./activity-presentation.js";
import type { TerminalProps } from "./color.js";

import { label, matchClaimHolder, task } from "@zinn-dev/core";

import { claimSessionItem, views } from "../views.js";
import { columnNameCell, columnPlacement, createColumnBoard } from "./column-presentation.js";
import { labelNameCell } from "./label-presentation.js";
import { formatCell, formatCellSeparator, formatRows } from "./row-layout.js";
import { formatLocalTime } from "./time.js";
import { formatActivityList, formatActorLabel } from "./activity-presentation.js";
import { formatCommentList } from "./comment-presentation.js";
import { replaceControlCharacters } from "./control-characters.js";
import { formatSearchExcerpt } from "./excerpt-presentation.js";
import { formatRelationList } from "./relation-presentation.js";
import { formatSection } from "./section.js";

const EMPTY_CELL_MARKER = "-";
const LABEL_NAME_SEPARATOR = ", ";
const priorityWords = views.words.priorities;
const claimHolderGlyphs = views.glyphs.claimHolder;
const CLAIM_MARKS = {
  holder: claimHolderGlyphs.thisSession.glyph,
  other: claimHolderGlyphs.otherHolder.glyph,
  unknown: claimHolderGlyphs.unknownOwnership.glyph,
} satisfies Record<ClaimHolderMatch, string>;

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
  taskMatches: TaskWithKey[],
  matchesByTaskId: ReadonlyMap<string, TaskSearchMatch[]> | undefined,
): Array<PresentedTask & { matches?: TaskSearchMatch[] }> {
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

/** Who holds the claim, and when its lease ends or ended when `showsExpiry` is set */
function formatClaim(
  claim: NonNullable<PresentedTask["claim"]>,
  showsExpiry: boolean,
  resumedExpiredClaim = false,
) {
  const holder = formatActorLabel(claim);

  if (!showsExpiry) {
    return `Claimed by ${holder}`;
  }

  const expiresAt = formatLocalTime(claim.expires_at, { includesSeconds: true });
  if (resumedExpiredClaim) {
    return `Resumed expired claim by ${holder} until ${expiresAt}`;
  }

  return claim.state === "live"
    ? `Claimed by ${holder} until ${expiresAt}`
    : `Claim by ${holder} expired at ${expiresAt}`;
}

const SEARCH_SOURCE_LABELS = { key: "Task key", title: "Title", description: "Description" };

function formatTaskSearchExcerpt(match: TaskSearchMatch) {
  const source =
    match.field === "comment" ? `Comment ${match.comment_key}` : SEARCH_SOURCE_LABELS[match.field];
  return `\n  ${formatSearchExcerpt(source, match)}`;
}

export function formatTaskList(
  presentedTasks: Array<PresentedTask & { matches?: TaskSearchMatch[] }>,
  options: {
    showsStatus?: boolean;
    showsFullPriority?: boolean;
    prefix?: string;
    labelColorsByName?: ReadonlyMap<string, string>;
    /** Shows an expired claim too, and when each claim's lease ends */
    showsClaimDetail?: boolean;
    /** Displays the claim holder's recorded session or thread following the claim */
    showsClaimSession?: boolean;
    resumedExpiredClaim?: boolean;
    /** In a terminal, marks a live claim by whether this caller holds it. Called only then. */
    claimCaller?: () => Actor;
  } & TerminalProps = {},
) {
  const labelColorsByName = options.labelColorsByName ?? getLabelColorsByName();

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
      const showsClaim = claim != null && (claim.state === "live" || showsClaimDetail);
      const claimCaller = options.isTerminal === true ? options.claimCaller : undefined;
      const liveClaim = claim?.state === "live" ? claim : null;
      const claimMark =
        liveClaim !== null && claimCaller !== undefined
          ? `${CLAIM_MARKS[matchClaimHolder(liveClaim, claimCaller())]} `
          : "";
      const claimText = showsClaim
        ? `${formatCellSeparator()}${claimMark}${formatClaim(claim, showsClaimDetail, options.resumedExpiredClaim)}`
        : "";
      const claimSessionId = claim?.actor_session_id ?? claim?.actor_thread_id ?? null;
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
    claimCaller?: () => Actor;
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
