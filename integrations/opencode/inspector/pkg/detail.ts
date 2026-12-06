import type { TaskClaim, TaskDetail } from "./types.ts";
import type { ClaimMark, ViewItem, ViewSection, Views } from "./views.ts";

import { claimHolder } from "./rows.ts";

export type DetailForm = "full" | "short";
export type PlannedSection = { section: ViewSection; form: DetailForm };
/** Rows a section takes in a form, 0 when it has nothing to show. A section without a short form is measured full. */
export type MeasureSection = (section: ViewSection, form: DetailForm) => number;

/** Terminal columns a line takes, counting wide characters twice. */
export function textWidth(text: string): number {
  return Bun.stringWidth(text);
}
/** Rows a text takes when each line wraps at `columns`. */
export function wrappedRows(text: string, columns: number): number {
  const width = Math.max(1, columns);
  return text
    .split("\n")
    .reduce((rows, line) => rows + Math.max(1, Math.ceil(textWidth(line) / width)), 0);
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
export function planItems(
  items: readonly ViewItem[],
  widthOf: (item: ViewItem) => number,
  columns: number,
  separatorWidth: number,
): ViewItem[] {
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
