import type { ClaimedTask } from "./references";

import { isLiveClaim } from "./claims";

// Match the Claude Code inspector's warning window for short and long leases.
const WARNING_LEASE_SHARE = 0.1;
const MAX_WARNING_LEAD_MS = 5 * 60_000;

type ClaimNoticeKind = "expiring" | "expired" | "taken_over";
type TrackedClaim = ClaimedTask & { notice?: ClaimNoticeKind };

export class ClaimNotices {
  private scope: string | undefined;
  private tracked = new Map<string, TrackedClaim>();

  taskIds() {
    return [...this.tracked.keys()];
  }

  reset() {
    this.scope = undefined;
    this.tracked.clear();
  }

  observe(scope: string, claims: Array<ClaimedTask>, now: number) {
    if (scope !== this.scope) {
      this.reset();
      this.scope = scope;
    }

    const next = new Map<string, TrackedClaim>();
    for (const task of claims) {
      const { id, claim } = task;
      const previous = this.tracked.get(id);
      const sameAcquisition =
        previous?.claim.claimedAt === claim.claimedAt &&
        previous.claim.ownership === claim.ownership;
      if (claim.ownership === "chat" && (sameAcquisition || isLiveClaim(claim, now))) {
        const sameExpiry = sameAcquisition && previous.claim.expiresAt === claim.expiresAt;
        next.set(id, { ...task, notice: sameExpiry ? previous.notice : undefined });
      } else if (claim.ownership === "other") {
        const replacedOurs = previous?.claim.ownership === "chat";
        const sameTakeover =
          sameAcquisition &&
          previous.notice === "taken_over" &&
          (previous.claim.sessionId ?? previous.claim.threadId) ===
            (claim.sessionId ?? claim.threadId);
        if (replacedOurs || sameTakeover) {
          next.set(id, { ...task, notice: "taken_over" });
        }
      }
    }
    this.tracked = next;
  }

  update(now: number) {
    let nextAt = Infinity;
    const notices = [];
    for (const task of this.tracked.values()) {
      const { claim } = task;
      if (claim.ownership === "chat" && task.notice !== "expired") {
        if (isLiveClaim(claim, now)) {
          const warningAt =
            claim.expiresAt - Math.min(MAX_WARNING_LEAD_MS, claim.leaseMs * WARNING_LEASE_SHARE);
          if (task.notice === undefined && now >= warningAt) {
            task.notice = "expiring";
          }
          nextAt = Math.min(nextAt, task.notice === "expiring" ? claim.expiresAt : warningAt);
        } else {
          task.notice = "expired";
        }
      }
      if (task.notice) {
        notices.push({ id: task.id, key: task.key, kind: task.notice, expiresAt: claim.expiresAt });
      }
    }
    return { notices, nextAt };
  }
}
