import type { PresentedTask, PresentedTaskDetail } from "../result-schemas.js";
import type { PresentedActivity } from "./activity-presentation.js";
import type { TerminalProps } from "./color.js";
import type { ColumnBoard } from "./column-presentation.js";
import type { RowCell } from "./row-layout.js";
import type { Actor, ClaimHolderMatch, TaskSearchMatch, TaskWithKey } from "@zinn-dev/core";

import { label, matchClaimHolder, task } from "@zinn-dev/core";

import { claimSessionItem, views } from "../views.js";
import { formatActivityList, formatActorLabel } from "./activity-presentation.js";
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
const CLAIM_HOLDER_PREFIX_LENGTH = 10;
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

function claimHolderAbbreviations(
  presentedTasks: ReadonlyArray<PresentedTask>,
  showsExpiredClaims: boolean,
) {
  const idsByHolderLabel = new Map<string, Set<string>>();
  const entries = new Map<string, { characters: Array<string>; length: number }>();

  for (const { claim } of presentedTasks) {
    if (claim?.state !== "live" && !(showsExpiredClaims && claim?.state === "expired")) {
      continue;
    }

    const id = claim.actor_session_id ?? claim.actor_thread_id;
    if (id === null) {
      continue;
    }

    const holder = formatActorLabel(claim);
    const ids = idsByHolderLabel.get(holder) ?? new Set<string>();

    ids.add(id);
    idsByHolderLabel.set(holder, ids);

    if (!entries.has(id)) {
      entries.set(id, { characters: [...id], length: CLAIM_HOLDER_PREFIX_LENGTH });
    }
  }

  while (true) {
    const abbreviations = new Map(
      [...entries].map(([id, { characters, length }]) => [
        id,
        length < characters.length ? `${characters.slice(0, length).join("")}…` : id,
      ]),
    );

    const collisions = new Set<string>();

    for (const ids of idsByHolderLabel.values()) {
      const byAbbreviation = new Map<string, string>();

      for (const id of ids) {
        const abbreviation = abbreviations.get(id)!;
        const previous = byAbbreviation.get(abbreviation);

        if (previous === undefined) {
          byAbbreviation.set(abbreviation, id);
        } else {
          collisions.add(previous);
          collisions.add(id);
        }
      }
    }

    if (collisions.size === 0) {
      return abbreviations;
    }

    // Lengthen each colliding truncated ID once even if it has several labels
    for (const id of collisions) {
      const entry = entries.get(id)!;

      if (entry.length < entry.characters.length) {
        entry.length++;
      }
    }
  }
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
    holderAbbreviation?: string;
    showsExpiry: boolean;
    resumedExpiredClaim?: boolean;
    claimReadAt?: number;
    expiredClaimReadAt?: number;
  },
) {
  const holder =
    options.holderAbbreviation === undefined
      ? formatActorLabel(claim)
      : `${formatActorLabel(claim)} ${options.holderAbbreviation}`;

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
  const claimAbbreviations = options.showsClaimSession
    ? undefined
    : claimHolderAbbreviations(presentedTasks, showsExpiredClaims);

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
      const holderAbbreviation =
        (liveClaim !== null || showsExpiredClaims) && claimSessionId !== null
          ? claimAbbreviations?.get(claimSessionId)
          : undefined;
      const claimText = showsClaim
        ? `${formatCellSeparator()}${claimMark}${formatClaim(claim, {
            holderAbbreviation,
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
