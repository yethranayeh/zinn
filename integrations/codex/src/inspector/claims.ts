import type { PresentedTask } from "../../../../packages/cli/src/result-schemas.js";

export type InspectorClaim = {
  state: NonNullable<PresentedTask["claim"]>["state"];
  ownership: "chat" | "other" | "unknown";
  holder: string;
  holderName?: string;
  sessionId: string | null;
  threadId: string | null;
  claimedAt: number;
  expiresAt: number;
  leaseMs: number;
};

export function claimSessionId(claim: InspectorClaim | null): string | null {
  return (claim?.sessionId ?? claim?.threadId) || null;
}

export function presentInspectorClaim(
  claim: PresentedTask["claim"] | undefined,
  chatId: string | undefined,
): InspectorClaim | null {
  if (!claim) {
    return null;
  }

  // Core matches the stored session first, falling back to the thread only if it is absent.
  const holderId = claim.actor_session_id ?? claim.actor_thread_id;
  const knownPerson = holderId === null && claim.actor_kind === "human";
  let ownership: InspectorClaim["ownership"] = "unknown";
  if (knownPerson || chatId !== undefined) {
    ownership = holderId === chatId ? "chat" : "other";
  }
  return {
    state: claim.state,
    ownership,
    holder: claim.actor_name ? `${claim.actor_name} (${claim.actor_kind})` : claim.actor_kind,
    ...(claim.actor_name ? { holderName: claim.actor_name } : {}),
    sessionId: claim.actor_session_id,
    threadId: claim.actor_thread_id,
    claimedAt: claim.claimed_at,
    expiresAt: claim.expires_at,
    leaseMs: claim.lease_ms,
  };
}

export function isLiveClaim(
  claim: InspectorClaim | null | undefined,
  now: number,
): claim is InspectorClaim {
  return claim?.state === "live" && claim.expiresAt > now;
}
