import type { TaskClaim } from "./types.ts";

import { claimHolder } from "./rows.ts";

export type BoardEntry = { column: string; claim: TaskClaim | null };
export type ColumnChange = { key: string; from: string; to: string };

/** Keys whose board column changed between two maps, in next map order. */
export function changedColumns(
  prev: ReadonlyMap<string, BoardEntry>,
  next: ReadonlyMap<string, BoardEntry>,
  listed: ReadonlySet<string>,
): Array<ColumnChange> {
  const out: Array<ColumnChange> = [];
  for (const [key, after] of next) {
    if (!listed.has(key)) {
      continue;
    }
    const before = prev.get(key);
    if (before === undefined || before.column === after.column) {
      continue;
    }
    out.push({ key, from: before.column, to: after.column });
  }
  return out;
}

function holderId(claim: TaskClaim): string | null {
  return claim.sessionId ?? claim.threadId;
}

/** Listed keys whose claim is now held by another session, other than the same holder continuing. */
export function claimsTakenAway(
  prev: ReadonlyMap<string, BoardEntry>,
  next: ReadonlyMap<string, BoardEntry>,
  listed: ReadonlySet<string>,
  family: ReadonlySet<string>,
  now: number,
): Array<string> {
  const out: Array<string> = [];
  for (const key of listed) {
    const before = prev.get(key);
    const after = next.get(key);
    if (before === undefined || after === undefined) {
      continue;
    }
    const claim = after.claim;
    if (claimHolder(claim, family, now) !== "theirs") {
      continue;
    }
    const previous = before.claim;
    const sameHolder =
      previous !== null &&
      claim !== null &&
      claimHolder(previous, family, now) === "theirs" &&
      holderId(previous) === holderId(claim);
    if (!sameHolder) {
      out.push(key);
    }
  }
  return out;
}

/** Listed keys whose live, unexpired claim is gone in the next map. */
export function claimsReleased(
  prev: ReadonlyMap<string, BoardEntry>,
  next: ReadonlyMap<string, BoardEntry>,
  listed: ReadonlySet<string>,
  now: number,
): Array<string> {
  const out: Array<string> = [];
  for (const key of listed) {
    const before = prev.get(key);
    const after = next.get(key);
    if (before === undefined || after === undefined) {
      continue;
    }
    const claim = before.claim;
    if (claim === null || claim.state !== "live") {
      continue;
    }
    if (claim.expiresAt !== null && claim.expiresAt <= now) {
      continue;
    }
    if (after.claim !== null) {
      continue;
    }
    out.push(key);
  }
  return out;
}

/** `zinn: ABC-7 -> Review`, at most `max` of them, then `+N more`. */
export function toastText(changes: ReadonlyArray<{ key: string; to: string }>, max = 3): string {
  const shown = changes.slice(0, max).map((change) => `${change.key} -> ${change.to}`);
  const more = changes.length - shown.length;
  return `zinn: ${shown.join(", ")}${more > 0 ? `, +${more} more` : ""}`;
}

/** `zinn: ABC-7 claimed by another session`, at most `max` keys, then `+N more`. */
export function claimToastText(keys: ReadonlyArray<string>, max = 3): string {
  const shown = keys.slice(0, max);
  const more = keys.length - shown.length;
  return `zinn: ${shown.join(", ")}${more > 0 ? ` +${more} more` : ""} claimed by another session`;
}

/** `zinn: ABC-7 claim released`, at most `max` keys, then `+N more`. */
export function releasedToastText(keys: ReadonlyArray<string>, max = 3): string {
  const shown = keys.slice(0, max);
  const more = keys.length - shown.length;
  return `zinn: ${shown.join(", ")}${more > 0 ? ` +${more} more` : ""} claim released`;
}

export type BoardChanges = {
  moved: ReadonlyArray<{ key: string; to: string }>;
  taken: ReadonlyArray<string>;
  released: ReadonlyArray<string>;
};

const TOAST_PREFIX = "zinn: ";

function withoutPrefix(text: string): string {
  return text.startsWith(TOAST_PREFIX) ? text.slice(TOAST_PREFIX.length) : text;
}

function withoutRepeatedKey(
  clause: string,
  movedKey: string | undefined,
  keys: ReadonlyArray<string>,
): string {
  if (movedKey === undefined || keys.length !== 1 || keys[0] !== movedKey) {
    return clause;
  }
  const prefix = `${movedKey} `;
  return clause.startsWith(prefix) ? clause.slice(prefix.length) : clause;
}

/** One toast for all change categories, without repeating a single moved key in its claim clause. */
export function boardChangesText(input: BoardChanges, max = 3): string | undefined {
  const hasMoved = input.moved.length > 0;
  const hasTaken = input.taken.length > 0;
  const hasReleased = input.released.length > 0;
  const categories = Number(hasMoved) + Number(hasTaken) + Number(hasReleased);
  if (categories === 0) {
    return undefined;
  }
  if (categories === 1) {
    if (hasMoved) {
      return toastText(input.moved, max);
    }
    if (hasTaken) {
      return claimToastText(input.taken, max);
    }
    return releasedToastText(input.released, max);
  }

  const clauses: Array<string> = [];
  const movedKey = hasMoved && input.moved.length === 1 ? input.moved[0]?.key : undefined;
  if (hasMoved) {
    clauses.push(withoutPrefix(toastText(input.moved, max)));
  }
  if (hasTaken) {
    clauses.push(
      withoutRepeatedKey(withoutPrefix(claimToastText(input.taken, max)), movedKey, input.taken),
    );
  }
  if (hasReleased) {
    clauses.push(
      withoutRepeatedKey(
        withoutPrefix(releasedToastText(input.released, max)),
        movedKey,
        input.released,
      ),
    );
  }
  return `${TOAST_PREFIX}${clauses.join(", ")}`;
}
