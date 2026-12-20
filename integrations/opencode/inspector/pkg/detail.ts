import type { Relation, TaskClaim, TaskComment, TaskDetail } from "./types.ts";
import type { ClaimMark, ViewItem, ViewSection, Views } from "./views-parse.ts";

import { claimHolder, truncate } from "./rows.ts";
import { priorityWord, relationWord } from "./views-parse.ts";

export type DetailForm = "full" | "short";
export type PlannedSection = { section: ViewSection; form: DetailForm };
/** Rows a section takes in a form, 0 when it has nothing to show. A section without a short form is measured full. */
export type MeasureSection = (section: ViewSection, form: DetailForm) => number;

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

/** The rows left for a task detail's sections below the host dialog's top offset and chrome. */
export function detailSectionRows(
  terminalRows: number,
  chromeRows: number,
  extraRows: number,
): number {
  const topOffset = Math.ceil(terminalRows / DIALOG_TOP_DIVISOR);
  return Math.max(0, terminalRows - topOffset - chromeRows - extraRows);
}

/**
 * The sections to draw, in the description's order. While they take more than `rows`, the
 * highest rank gives way first: a section with a short form switches to it, then the section drops.
 * Rank 0 always stays. Rows left over go back lowest rank first, to shortened or dropped sections.
 * Sections shown only on request stay out unless their id is requested.
 */
export function planSections(
  sections: readonly ViewSection[],
  measure: MeasureSection,
  rows: number,
  requested: ReadonlySet<string> = new Set(),
): PlannedSection[] {
  let plan: PlannedSection[] = sections
    .filter((section) => !section.onRequest || requested.has(section.id))
    .filter((section) => measure(section, "full") > 0)
    .map((section) => ({ section, form: "full" }));
  const total = () => plan.reduce((sum, entry) => sum + measure(entry.section, entry.form), 0);
  const ranks = [...new Set(plan.map((entry) => entry.section.rank))]
    .filter((rank) => rank > 0)
    .sort((a, b) => b - a);

  const shown = plan.slice();
  const dropped: PlannedSection[] = [];
  for (const rank of ranks) {
    const atRank = plan.filter((entry) => entry.section.rank === rank).reverse();
    for (const entry of atRank) {
      if (total() <= rows) {
        break;
      }
      if (entry.section.short !== undefined && entry.form === "full") {
        entry.form = "short";
      }
    }
    for (const entry of atRank) {
      if (total() <= rows) {
        break;
      }
      plan = plan.filter((kept) => kept !== entry);
      dropped.push(entry);
    }
  }

  // Spare rows go back to the lowest rank first: a shortened section grows, a dropped one returns.
  const byRank = (a: PlannedSection, b: PlannedSection) =>
    a.section.rank - b.section.rank || shown.indexOf(a) - shown.indexOf(b);
  const candidates = shown
    .filter((entry) => dropped.includes(entry) || entry.form === "short")
    .sort(byRank);
  for (const entry of candidates) {
    const isDropped = !plan.includes(entry);
    const used = isDropped ? 0 : measure(entry.section, entry.form);
    const forms: DetailForm[] =
      isDropped && entry.section.short !== undefined ? ["full", "short"] : ["full"];
    const fitting = forms.find((form) => total() - used + measure(entry.section, form) <= rows);
    if (fitting !== undefined) {
      entry.form = fitting;
      plan = shown.filter((candidate) => candidate === entry || plan.includes(candidate));
    }
  }
  return plan;
}

/** The items that fit on one line of `columns`, dropping the highest rank first and the later item among equals. */
export function planItems<T extends ViewItem>(
  items: readonly T[],
  widthOf: (item: T) => number,
  columns: number,
  separatorWidth: number,
): T[] {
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
export function metaCells(detail: TaskDetail, views: Views, claim: string | undefined): MetaCell[] {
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
  const cells: MetaCell[] = [];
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

/** One comment as task view draws it: key, local time, text, joined with " · ". */
export function commentLine(comment: TaskComment): string {
  const at =
    comment.createdAt === null ? "" : `${formatLocalTime(comment.createdAt)}${META_SEPARATOR}`;
  return `${comment.key}${META_SEPARATOR}${at}${comment.text}`;
}

/** The comment count and latest comment's start, shortened to `max` characters. */
export function commentSummary(detail: TaskDetail, max: number): string {
  const count = detail.comments.length;
  const latest = detail.comments.at(-1);
  const total = `${count} ${count === 1 ? "comment" : "comments"}`;
  if (latest === undefined) {
    return total;
  }
  const prefix = `${total}${META_SEPARATOR}${latest.key}: `;
  return `${prefix}${truncate(latest.text, Math.max(1, max - prefix.length))}`;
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
export function listedSections(views: Views): ViewSection[] {
  return views.sections.filter((section) => !section.onRequest);
}

/** The dialog rows for one task, in the description's order. Composes the builders above. */
export type DetailRow =
  | { kind: "meta"; cells: MetaCell[]; claimSession?: ClaimSessionLine }
  | { kind: "description"; heading?: string; text: string }
  | { kind: "relations"; heading?: string; rows: Array<{ word: string; relation: Relation }> }
  | { kind: "comments"; heading?: string; lines: string[] }
  | { kind: "times"; text: string };

export function detailRows(
  detail: TaskDetail,
  views: Views,
  claim: string | undefined,
): DetailRow[] {
  const rows: DetailRow[] = [];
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
            ? { kind: "meta", cells }
            : { kind: "meta", cells, claimSession },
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
  items: readonly ViewItem[],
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
