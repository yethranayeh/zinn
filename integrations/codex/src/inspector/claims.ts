import type { PresentedTask } from "../../../../packages/cli/src/result-schemas.js";

export type InspectorClaim = {
  state: NonNullable<PresentedTask["claim"]>["state"];
  ownership: "chat" | "other" | "unknown";
  holder: string;
  sessionId: string | null;
  threadId: string | null;
  claimedAt: number;
  expiresAt: number;
  leaseMs: number;
};

export function presentInspectorClaim(
  claim: PresentedTask["claim"] | undefined,
  chatId: string | undefined,
): InspectorClaim | null {
  if (!claim) {
    return null;
  }

  // Core matches the stored session first, falling back to the thread only if it is absent.
  const holderId = claim.actor_session_id ?? claim.actor_thread_id;
  return {
    state: claim.state,
    ownership: chatId === undefined ? "unknown" : holderId === chatId ? "chat" : "other",
    holder: claim.actor_name ? `${claim.actor_name} (${claim.actor_kind})` : claim.actor_kind,
    sessionId: claim.actor_session_id,
    threadId: claim.actor_thread_id,
    claimedAt: claim.claimed_at,
    expiresAt: claim.expires_at,
    leaseMs: claim.lease_ms,
  };
}

export function isLiveClaim(claim: InspectorClaim | null | undefined, now: number): claim is InspectorClaim {
  return claim?.state === "live" && claim.expiresAt > now;
}
