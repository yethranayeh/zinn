import type { TaskClaim } from "./rpc.ts";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      out.push(item);
    }
  }
  return out;
}
export function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
export function errorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
export function parseClaim(value: unknown): TaskClaim | null {
  if (!isRecord(value)) {
    return null;
  }

  const state = asString(value["state"]);
  if (state !== "live" && state !== "expired") {
    return null;
  }

  return {
    state,
    sessionId: asString(value["actor_session_id"]) ?? null,
    threadId: asString(value["actor_thread_id"]) ?? null,
    renewedAt: asFiniteNumber(value["renewed_at"]),
    leaseMs: asFiniteNumber(value["lease_ms"]),
    expiresAt: asFiniteNumber(value["expires_at"]),
  };
}
