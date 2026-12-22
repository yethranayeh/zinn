import type { ClaimRow } from "./renew.ts";
import type { TaskClaim } from "./types.ts";

import { formatLocalTime } from "./detail.ts";
import { claimExpiresAt } from "./renew.ts";
import { claimOwnerId } from "./rows.ts";

/** A claim is warned about this long before it runs out. */
export const WARN_LEAD_MAX_MS = 5 * 60_000;
/** The shortest warning lead, so every short lease gets at least one 30-second mark-clock tick. */
export const WARN_LEAD_MIN_MS = 30_000;
/** A lease shorter than 50 minutes is warned at this share of it before it runs out. */
export const WARN_LEASE_SHARE = 0.1;
export const LEFT_HELD_STORE_KEY = "left-held";
export const CLEARED_HOLDER = "the cleared conversation";
export const EARLIER_HOLDER = "an earlier session";

/**
 * How long before expiry a claim of this lease is warned about: a tenth of the lease, at least one
 * mark-clock tick and at most five minutes. Unknown or invalid leases get the longest lead.
 */
export function warnLeadMs(leaseMs: number | null): number {
  if (leaseMs === null || leaseMs <= 0) {
    return WARN_LEAD_MAX_MS;
  }
  return Math.min(WARN_LEAD_MAX_MS, Math.max(WARN_LEAD_MIN_MS, leaseMs * WARN_LEASE_SHARE));
}

/** A claim runs out soon (`expiring`) or has run out (`expired`). `at` is the moment it falls due. */
export type ClaimAlert = {
  kind: "expiring" | "expired";
  key: string;
  expiresAt: number;
  at: number;
};

/** One alert, once: named by its kind, key and expiry, so a renewed claim can be warned about again. */
export function claimAlertId(alert: Pick<ClaimAlert, "kind" | "key" | "expiresAt">): string {
  return `${alert.kind}:${alert.key}:${alert.expiresAt}`;
}

/**
 * Notices due at `now` for this session family's claims: a warning ahead of each live claim and a notice for
 * one that has run out. An expiry before `since` is not news, and an alert already in `done` is left out.
 */
export function claimAlerts(
  tasks: ReadonlyMap<string, ClaimRow>,
  family: ReadonlySet<string>,
  now: number,
  since: number,
  done: ReadonlySet<string>,
  localRenewals?: ReadonlyMap<string, number>,
): Array<ClaimAlert> {
  const out: Array<ClaimAlert> = [];
  for (const [key, task] of tasks) {
    const claim = task.claim;
    if (claim === null || claimOwnerId(claim, family) === null) {
      continue;
    }
    const expiresAt = claimExpiresAt(claim, localRenewals?.get(key));
    if (expiresAt === null) {
      continue;
    }
    const ranOut = claim.state === "expired" || expiresAt <= now;
    if (ranOut) {
      if (expiresAt >= since && expiresAt <= now) {
        const alert: ClaimAlert = { kind: "expired", key, expiresAt, at: expiresAt };
        if (!done.has(claimAlertId(alert))) {
          out.push(alert);
        }
      }
      continue;
    }
    const warningAt = expiresAt - warnLeadMs(claim.leaseMs);
    if (warningAt <= now) {
      const alert: ClaimAlert = { kind: "expiring", key, expiresAt, at: warningAt };
      if (!done.has(claimAlertId(alert))) {
        out.push(alert);
      }
    }
  }
  return out.sort(
    (a, b) => a.at - b.at || a.key.localeCompare(b.key) || a.kind.localeCompare(b.kind),
  );
}

/** `zinn: this session's claim on ABC-7 expires at 14:30`, or `expired at 14:30`. */
export function claimAlertText(alert: Pick<ClaimAlert, "kind" | "key" | "expiresAt">): string {
  const verb = alert.kind === "expiring" ? "expires" : "expired";
  return `zinn: this session's claim on ${alert.key} ${verb} at ${formatLocalTime(alert.expiresAt)}`;
}

/** What an ended or cleared conversation left held, keyed by session id in the plugin store. */
export type LeftHeldClaim = { expiresAt: number; holder: string };
export type LeftHeldRecord = {
  sessionId: string;
  database: string;
  keys: Record<string, LeftHeldClaim>;
};
export type LeftHeldStore = Record<string, LeftHeldRecord>;

/**
 * `zinn: ${holder} still holds ABC-7 (until 14:30)`, naming at most `max` held keys in key order,
 * then `+N more`.
 */
export function heldNoticeText(
  held: Readonly<Record<string, { expiresAt: number }>>,
  holder: string,
  max = 3,
): string {
  const keys = Object.keys(held).sort((a, b) => a.localeCompare(b));
  const shown = keys
    .slice(0, max)
    .map((key) => `${key} (until ${formatLocalTime(held[key]!.expiresAt)})`);
  const more = keys.length - shown.length;
  return `zinn: ${holder} still holds ${shown.join(", ")}${more > 0 ? ` +${more} more` : ""}`;
}

/** Live, unexpired claims this session family holds, with the matching holder id recorded for each key. */
export function liveHeldClaims(
  tasks: ReadonlyMap<string, ClaimRow>,
  family: ReadonlySet<string>,
  now: number,
  localRenewals?: ReadonlyMap<string, number>,
): Record<string, LeftHeldClaim> {
  const out: Record<string, LeftHeldClaim> = {};
  const keys = [...tasks.keys()].sort((a, b) => a.localeCompare(b));
  for (const key of keys) {
    const claim = tasks.get(key)?.claim ?? null;
    if (claim === null || claim.state !== "live") {
      continue;
    }
    const holder = claimOwnerId(claim, family);
    if (holder === null) {
      continue;
    }
    const expiresAt = claimExpiresAt(claim, localRenewals?.get(key));
    if (expiresAt === null || expiresAt <= now) {
      continue;
    }
    out[key] = { expiresAt, holder };
  }
  return out;
}

function isLeftHeldClaim(value: unknown): value is LeftHeldClaim {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const claim = value as Record<string, unknown>;
  return (
    typeof claim["expiresAt"] === "number" &&
    Number.isFinite(claim["expiresAt"]) &&
    typeof claim["holder"] === "string" &&
    claim["holder"] !== ""
  );
}

/** A stored record of left-held claims, or null for a value of another shape. */
export function leftHeldRecordOf(value: unknown): LeftHeldRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const keys = record["keys"];
  if (
    typeof record["sessionId"] !== "string" ||
    typeof record["database"] !== "string" ||
    typeof keys !== "object" ||
    keys === null ||
    Array.isArray(keys)
  ) {
    return null;
  }
  const checked: Record<string, LeftHeldClaim> = {};
  for (const [key, claim] of Object.entries(keys as Record<string, unknown>)) {
    if (!isLeftHeldClaim(claim)) {
      return null;
    }
    checked[key] = { expiresAt: claim.expiresAt, holder: claim.holder };
  }
  return { sessionId: record["sessionId"], database: record["database"], keys: checked };
}

/**
 * Keys from `record` whose claim is still live at `now`, unexpired, and held by the recorded holder
 * in the current board map. Another holder, a released claim, or a lapse is left out.
 */
export function stillHeldClaims(
  record: LeftHeldRecord,
  tasks: ReadonlyMap<string, ClaimRow>,
  now: number,
): Record<string, LeftHeldClaim> {
  const out: Record<string, LeftHeldClaim> = {};
  for (const [key, recorded] of Object.entries(record.keys)) {
    const claim = tasks.get(key)?.claim ?? null;
    if (claim === null || claim.state !== "live") {
      continue;
    }
    if (!claimMatchesHolder(claim, recorded.holder)) {
      continue;
    }
    const expiresAt = claimExpiresAt(claim, undefined);
    if (expiresAt === null || expiresAt <= now) {
      continue;
    }
    out[key] = { expiresAt, holder: recorded.holder };
  }
  return out;
}

function claimMatchesHolder(claim: TaskClaim, holder: string): boolean {
  return claim.sessionId === holder || claim.threadId === holder;
}

/** True once every claim the record names has run out by its recorded expiry. */
export function isLeftHeldOver(record: LeftHeldRecord, now: number): boolean {
  return Object.values(record.keys).every((claim) => claim.expiresAt <= now);
}
