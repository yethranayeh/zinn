import type { Relation, TaskClaim, TaskComment, TaskDetail } from "./types.ts";
import type { ClaimMark, ViewItem, ViewSection, Views } from "./views-parse.ts";

import { claimHolder } from "./rows.ts";
import { priorityWord, relationWord } from "./views-parse.ts";

/** Terminal columns a line takes, counting wide characters twice. */
export function textWidth(text: string): number {
  return typeof Bun === "undefined" ? [...text].length : Bun.stringWidth(text);
}
/** Rows a text takes when each line wraps at `columns`. */
export function wrappedRows(text: string, columns: number): number {
  const width = Math.max(1, columns);
  return text
    .split("\n")
    .reduce((rows, line) => rows + Math.max(1, Math.ceil(textWidth(line) / width)), 0);
}

// OpenCode's non-centered dialog starts a quarter of the terminal height down.
const DIALOG_TOP_DIVISOR = 4;

/** The rows left for a task detail's scrollable body below the host dialog's top offset and chrome. */
export function detailSectionRows(terminalRows: number, chromeRows: number): number {
  const topOffset = Math.ceil(terminalRows / DIALOG_TOP_DIVISOR);
  return Math.max(0, terminalRows - topOffset - chromeRows);
}

/** The items that fit on one line of `columns`, dropping the highest rank first and the later item among equals. */
export function planItems<T extends ViewItem>(
  items: ReadonlyArray<T>,
  widthOf: (item: T) => number,
  columns: number,
  separatorWidth: number,
): Array<T> {
  let kept = items.filter((item) => widthOf(item) > 0);
  const width = () =>
    kept.reduce((sum, item) => sum + widthOf(item), 0) +
    Math.max(0, kept.length - 1) * separatorWidth;
  while (width() > columns) {
    const droppable = kept.filter((item) => item.rank > 0);
    if (droppable.length === 0) {
      break;
    }
    const highest = Math.max(...droppable.map((item) => item.rank));
    const last = droppable.filter((item) => item.rank === highest).at(-1)!;
    kept = kept.filter((item) => item !== last);
  }
  return kept;
}

/** Local time as YYYY-MM-DD HH:mm. */
export function formatLocalTime(at: number): string {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export const META_SEPARATOR = " · ";
export const LABEL_SEPARATOR = ", ";

export type MetaCell = { role: string; rank: number; text: string };

/** The task section's meta cells in the description's order: title and empty values left out. */
export function metaCells(
  detail: TaskDetail,
  views: Views,
  claim: string | undefined,
): Array<MetaCell> {
  const section = views.sections.find((entry) => entry.id === "task");
  if (section === undefined) {
    return [];
  }
  const texts: Record<string, string | undefined> = {
    key: detail.key,
    status: detail.status === "Archived" ? detail.status : undefined,
    column: detail.column || undefined,
    priority: detail.priority === null ? undefined : priorityWord(views, detail.priority),
    due: detail.dueAt === null ? undefined : `Due ${formatLocalTime(detail.dueAt)}`,
    claim,
    labels: detail.labels.length === 0 ? undefined : detail.labels.join(LABEL_SEPARATOR),
  };
  const cells: Array<MetaCell> = [];
  for (const item of section.items) {
    if (item.role === "title") {
      continue;
    }
    const text = texts[item.role];
    if (text === undefined || text === "") {
      continue;
    }
    cells.push({ role: item.role, rank: item.rank, text });
  }
  return cells;
}

/** The relation word for each relation, in the task's order. */
export function relationRows(
  detail: TaskDetail,
  views: Views,
): Array<{ word: string; relation: Relation }> {
  return detail.relations.map((relation) => ({
    word: relationWord(views, relation.type, relation.direction),
    relation,
  }));
}

/** The created/updated times a section shows, joined with " · ", or "" when none. */
export function timesText(detail: TaskDetail, section: ViewSection): string {
  const values: Record<string, number | null> = {
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
  return section.items
    .flatMap((item) => {
      const at = values[item.role];
      return at === undefined || at === null
        ? []
        : [`${item.label ?? item.role}: ${formatLocalTime(at)}`];
    })
    .join(META_SEPARATOR);
}

/** A comment's local time, or none when it has no recorded time. */
export function commentTime(comment: TaskComment): string | undefined {
  return comment.createdAt === null ? undefined : formatLocalTime(comment.createdAt);
}

/** A comment's key and local time, without its text. */
export function commentHeader(comment: TaskComment): string {
  const time = commentTime(comment);
  return time === undefined ? comment.key : `${comment.key}${META_SEPARATOR}${time}`;
}

/** One comment as task view draws it: key, local time, text, joined with " · ". */
export function commentLine(comment: TaskComment): string {
  const at =
    comment.createdAt === null ? "" : `${formatLocalTime(comment.createdAt)}${META_SEPARATOR}`;
  return `${comment.key}${META_SEPARATOR}${at}${comment.text}`;
}

/** The rows a comment takes at `columns`: its header and its text. */
export function commentRows(comment: TaskComment, columns: number): number {
  return wrappedRows(commentHeader(comment), columns) + wrappedRows(comment.text, columns);
}

/** A comment's left rail across its rows: top corner, middle joins, bottom corner. */
export function commentRail(rows: number): string {
  return Array.from({ length: Math.max(1, rows) }, (_, index) => {
    if (index === 0) {
      return "┏";
    }
    if (index === rows - 1) {
      return "┗";
    }
    return "│";
  }).join("\n");
}

/** Whether a section has anything to show. */
export function sectionHasContent(detail: TaskDetail, section: ViewSection): boolean {
  switch (section.id) {
    case "task":
      return true;
    case "description":
      return detail.description.trim() !== "";
    case "relations":
      return detail.relations.length > 0;
    case "comments":
      return detail.comments.length > 0;
    case "times":
      return timesText(detail, section) !== "";
    default:
      return false;
  }
}

/** The sections a detail lists, in the description's order, on-request sections left out. */
export function listedSections(views: Views): Array<ViewSection> {
  return views.sections.filter((section) => !section.onRequest);
}

/** The dialog rows for one task, in the description's order. Composes the builders above. */
export type DetailRow =
  | {
      kind: "meta";
      cells: Array<MetaCell>;
      columnCategory: string | null;
      claimSession?: ClaimSessionLine;
    }
  | { kind: "description"; heading?: string; text: string }
  | { kind: "relations"; heading?: string; rows: Array<{ word: string; relation: Relation }> }
  | { kind: "comments"; heading?: string; lines: Array<string> }
  | { kind: "times"; text: string };

export function detailRows(
  detail: TaskDetail,
  views: Views,
  claim: string | undefined,
): Array<DetailRow> {
  const rows: Array<DetailRow> = [];
  for (const section of listedSections(views)) {
    if (!sectionHasContent(detail, section)) {
      continue;
    }
    switch (section.id) {
      case "task": {
        const claimSession = claimSessionLine(section.items, detail.claim);
        const cells = metaCells(detail, views, claim);
        rows.push(
          claimSession === undefined
            ? { kind: "meta", cells, columnCategory: detail.columnCategory }
            : { kind: "meta", cells, columnCategory: detail.columnCategory, claimSession },
        );
        break;
      }
      case "description":
        rows.push({ kind: "description", heading: section.heading, text: detail.description });
        break;
      case "relations":
        rows.push({
          kind: "relations",
          heading: section.heading,
          rows: relationRows(detail, views),
        });
        break;
      case "comments":
        rows.push({
          kind: "comments",
          heading: section.heading,
          lines: detail.comments.map(commentLine),
        });
        break;
      case "times":
        rows.push({ kind: "times", text: timesText(detail, section) });
        break;
    }
  }
  return rows;
}

// OpenCode session IDs start with this prefix. Other hosts record UUIDs or their own IDs.
const OPENCODE_SESSION_PREFIX = "ses_";

/**
 * The OpenCode session to open from a claim: its session, else its thread, when that is an OpenCode ID.
 * None when the claim is held in the open session or its family, which may be unknown.
 */
export function claimSessionTarget(
  claim: TaskClaim | null,
  family: ReadonlySet<string> | undefined,
  openSessionID: string | undefined,
): string | undefined {
  if (claim === null) {
    return undefined;
  }
  const candidates = [claim.sessionId, claim.threadId];
  const target = candidates.find(
    (id): id is string => id !== null && id.startsWith(OPENCODE_SESSION_PREFIX),
  );
  if (target === undefined) {
    return undefined;
  }
  const isHeldInFamily = candidates.some((id) => id !== null && family?.has(id) === true);
  const isOpen = target === openSessionID;
  if (isHeldInFamily || isOpen) {
    return undefined;
  }
  return target;
}

export type ClaimSessionLine = { label?: string; value: string };

/** The claim's recorded session or thread with the CLI's claimSession item label, when it publishes one. */
export function claimSessionLine(
  items: ReadonlyArray<ViewItem>,
  claim: TaskClaim | null,
): ClaimSessionLine | undefined {
  const item = items.find((entry) => entry.role === "claimSession");
  if (item === undefined) {
    return undefined;
  }
  const value = claim?.sessionId ?? claim?.threadId;
  if (value === null || value === undefined) {
    return undefined;
  }
  return item.label === undefined ? { value } : { label: item.label, value };
}

function holderLabel(holder: TaskDetail["claimHolder"]): string | undefined {
  if (holder === null) {
    return undefined;
  }
  return holder.kind === null ? holder.name : `${holder.name} (${holder.kind})`;
}
function marked(mark: ClaimMark | undefined, text: string): string {
  return mark === undefined ? text : `${mark.glyph} ${text}`;
}

/**
 * The claim as task detail shows it. A live claim carries the description's mark: this session,
 * another holder, or unknown ownership when there is no session to compare with. An expired claim
 * keeps the CLI's expiry wording.
 */
export function claimText(
  views: Views,
  claim: TaskClaim | null,
  holder: TaskDetail["claimHolder"],
  sessions: ReadonlySet<string> | undefined,
  now: number,
): string | undefined {
  if (claim === null) {
    return undefined;
  }
  const name = holderLabel(holder);
  const expiresAt = claim.expiresAt === null ? undefined : formatLocalTime(claim.expiresAt);
  const expired = claim.state !== "live" || (claim.expiresAt !== null && claim.expiresAt <= now);
  if (expired) {
    const who = name === undefined ? "" : ` by ${name}`;
    return expiresAt === undefined ? `Claim${who} expired` : `Claim${who} expired at ${expiresAt}`;
  }
  const until = expiresAt === undefined ? "" : ` until ${expiresAt}`;
  const marks = views.claimHolder;
  if (sessions === undefined || sessions.size === 0) {
    const mark = marks.unknownOwnership;
    const text = name === undefined ? (mark?.words ?? "Claimed") : `Claimed by ${name}`;
    return marked(mark, `${text}${until}`);
  }
  if (claimHolder(claim, sessions, now) === "mine") {
    const mark = marks.thisSession;
    return marked(mark, `Claimed by ${mark?.words ?? "this session"}${until}`);
  }
  const mark = marks.otherHolder;
  return marked(mark, `Claimed by ${name ?? mark?.words ?? "another holder"}${until}`);
}
