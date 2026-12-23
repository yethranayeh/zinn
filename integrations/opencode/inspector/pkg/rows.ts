import type { Excerpt, TaskClaim } from "./types.ts";

import { isRestingColumn } from "./presentation.ts";

export function flatten(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
export function truncate(text: string, max: number): string {
  const flat = flatten(text);
  if (flat.length <= max) {
    return flat;
  }
  return `${flat.slice(0, Math.max(0, max - 1))}…`;
}
// Sized for the 86-column large dialog: "last: " + before + key + after.
export const EXCERPT_BEFORE = 24;
export const EXCERPT_AFTER = 40;
const KEY_CHAR = /[A-Za-z0-9_-]/;
/**
 * The last key occurrence in a flattened text, clamped on both sides.
 * One per unique mention
 */
export function excerptAround(
  text: string,
  key: string,
  before = EXCERPT_BEFORE,
  after = EXCERPT_AFTER,
): Excerpt | undefined {
  const flat = flatten(text);
  const hay = flat.toLowerCase();
  const needle = key.toLowerCase();
  let at = -1;
  let from = hay.length;

  for (;;) {
    at = hay.lastIndexOf(needle, from - 1);
    if (at === -1) {
      return undefined;
    }
    const left = at === 0 ? "" : (flat[at - 1] ?? "");
    const right = flat[at + key.length] ?? "";
    if (!KEY_CHAR.test(left) && !KEY_CHAR.test(right)) {
      break;
    }
    if (at === 0) {
      return undefined;
    }
    from = at;
  }

  const start = Math.max(0, at - before);
  const end = Math.min(flat.length, at + key.length + after);
  return {
    before: `${start > 0 ? "…" : ""}${flat.slice(start, at)}`,
    match: flat.slice(at, at + key.length),
    after: `${flat.slice(at + key.length, end)}${end < flat.length ? "…" : ""}`,
  };
}
/** An unknown-key row keeps the warning key tone and the normal rail mark. */
export function unknownKeyRow(key: string): DisplayRow {
  return {
    key,
    title: "",
    glyph: "",
    tone: "warning",
    unknown: true,
    created: false,
    mine: false,
    claim: null,
    holder: null,
    priority: null,
    labels: [],
    column: "",
    category: null,
  };
}
/** The mark a row falls back to before its key, once no state, claim or created mark applies. */
export function rowRailGlyph(
  row: Pick<DisplayRow, "glyph" | "column" | "category">,
  dense: boolean,
): string {
  if (!dense && !isRestingColumn(row.column, row.category)) {
    return row.glyph || "│";
  }

  return "│";
}
/** Column category decides the done state. Older CLIs and read-only older databases send none. */
export function isDoneColumn(column: string, category: string | null): boolean {
  if (category === null) {
    return column === "Done";
  }
  return category === "done";
}
export type RowTone = "normal" | "done" | "created" | "blocked" | "warning";
export type Holder = "mine" | "theirs";
export type DisplayRow = {
  key: string;
  title: string;
  glyph: string;
  tone: RowTone;
  unknown: boolean;
  created: boolean;
  mine: boolean;
  claim: TaskClaim | null;
  holder: Holder | null;
  priority: string | null;
  labels: Array<string>;
  column: string;
  category: string | null;
};
/** The session or thread id of a claim in this family, ignoring its state and clock. Null for another holder. */
export function claimOwnerId(
  claim: TaskClaim | null,
  sessions: ReadonlySet<string>,
): string | null {
  if (claim === null) {
    return null;
  }
  if (claim.sessionId !== null && sessions.has(claim.sessionId)) {
    return claim.sessionId;
  }
  if (claim.threadId !== null && sessions.has(claim.threadId)) {
    return claim.threadId;
  }
  return null;
}
/** Whether a claim belongs to this session family, ignoring its state and clock. */
export function claimOwnedBy(claim: TaskClaim | null, sessions: ReadonlySet<string>): boolean {
  return claimOwnerId(claim, sessions) !== null;
}
// A claim expires without a store write, so the clock decides as well as the state.
export function claimHolder(
  claim: TaskClaim | null,
  sessions: ReadonlySet<string>,
  now: number,
): Holder | null {
  if (claim === null || claim.state !== "live") {
    return null;
  }

  if (claim.expiresAt !== null && claim.expiresAt <= now) {
    return null;
  }

  if (claimOwnedBy(claim, sessions)) {
    return "mine";
  }

  return "theirs";
}
function sameClaim(a: TaskClaim | null, b: TaskClaim | null): boolean {
  if (a === b) {
    return true;
  }

  if (a === null || b === null) {
    return false;
  }

  return (
    a.state === b.state &&
    a.sessionId === b.sessionId &&
    a.threadId === b.threadId &&
    a.renewedAt === b.renewedAt &&
    a.leaseMs === b.leaseMs &&
    a.expiresAt === b.expiresAt
  );
}
export function sameDisplayRow(a: DisplayRow, b: DisplayRow): boolean {
  if (a === b) {
    return true;
  }

  return (
    a.key === b.key &&
    a.title === b.title &&
    a.priority === b.priority &&
    a.column === b.column &&
    a.category === b.category &&
    a.glyph === b.glyph &&
    a.tone === b.tone &&
    a.unknown === b.unknown &&
    a.created === b.created &&
    a.mine === b.mine &&
    a.holder === b.holder &&
    sameClaim(a.claim, b.claim) &&
    sameLabels(a.labels, b.labels)
  );
}
export function sameLabels(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a === b) {
    return true;
  }

  if (a.length !== b.length) {
    return false;
  }

  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }

  return true;
}
// Solid keys rows by object identity. Retain unchanged row objects.
export function stableRows(
  cache: Map<string, DisplayRow>,
  candidates: ReadonlyArray<DisplayRow>,
): Array<DisplayRow> {
  const out: Array<DisplayRow> = [];

  for (const candidate of candidates) {
    const previous = cache.get(candidate.key);
    const row =
      previous !== undefined && sameDisplayRow(previous, candidate) ? previous : candidate;
    cache.set(candidate.key, row);
    out.push(row);
  }

  const keep = new Set(candidates.map((candidate) => candidate.key));
  for (const key of cache.keys()) {
    if (!keep.has(key)) {
      cache.delete(key);
    }
  }

  return out;
}
export function rowTone(
  column: string,
  category: string | null,
  unknown: boolean,
  created: boolean,
): RowTone {
  if (unknown) {
    return "warning";
  }
  // Column state outranks the created tone. The `+` mark still shows creation.
  if (isDoneColumn(column, category)) {
    return "done";
  }
  if (column === "Blocked") {
    return "blocked";
  }
  if (created) {
    return "created";
  }
  return "normal";
}
