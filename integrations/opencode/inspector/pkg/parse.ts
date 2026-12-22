import type { TaskClaim } from "./rpc.ts";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
export function asStringArray(value: unknown): Array<string> {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: Array<string> = [];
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
const UNKNOWN_ERROR_TEXT = "unknown error";
const MAX_ERROR_DEPTH = 4;
function isNonBlank(value: string): boolean {
  return value.trim().length > 0;
}
/** One-line JSON for a value, or undefined when it has none worth showing. */
function jsonText(value: unknown): string | undefined {
  try {
    const text = JSON.stringify(value);
    if (typeof text !== "string" || text === "{}") {
      return undefined;
    }
    return text;
  } catch {
    return undefined;
  }
}
function errorTextAt(value: unknown, depth: number): string | undefined {
  if (typeof value === "string") {
    return isNonBlank(value) ? value : undefined;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (
    value === undefined ||
    value === null ||
    typeof value === "symbol" ||
    typeof value === "function"
  ) {
    return undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }

  const message = asString(value["message"]);
  if (message !== undefined && isNonBlank(message)) {
    return message;
  }
  if (depth < MAX_ERROR_DEPTH) {
    // A deeper cause chain adds nothing to a one-line message and can loop forever.
    const causeText = errorTextAt(value["cause"], depth + 1);
    if (causeText !== undefined) {
      return causeText;
    }
  }
  const tag = asString(value["_tag"]);
  if (tag !== undefined && isNonBlank(tag)) {
    const data = value["data"];
    const dataText = asString(data);
    if (dataText !== undefined && isNonBlank(dataText)) {
      return `${tag}: ${dataText}`;
    }
    const dataJson = jsonText(data);
    if (dataJson !== undefined) {
      return `${tag}: ${dataJson}`;
    }
    return tag;
  }
  return jsonText(value);
}
export function errorText(error: unknown): string {
  return errorTextAt(error, 0) ?? UNKNOWN_ERROR_TEXT;
}
export function errorJson(error: unknown): string {
  // message and stack are not enumerable, so a spread alone would drop them.
  const source =
    error instanceof Error
      ? {
          ...error,
          name: error.name,
          message: error.message,
          stack: error.stack,
          cause: error.cause,
        }
      : error;
  return jsonText(source) ?? errorText(error);
}
export function zinnErrorCode(stderr: string): string | undefined {
  const trimmed = stderr.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const body = isRecord(parsed) ? parsed["error"] : undefined;
    return isRecord(body) ? asString(body["code"]) : undefined;
  } catch {
    return undefined;
  }
}
export function zinnErrorReason(stderr: string): string | undefined {
  const trimmed = stderr.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const body = isRecord(parsed) ? parsed["error"] : undefined;
    const details = isRecord(body) ? body["details"] : undefined;
    return isRecord(details) ? asString(details["reason"]) : undefined;
  } catch {
    return undefined;
  }
}
export function zinnErrorChangedFields(stderr: string): Array<string> | undefined {
  const trimmed = stderr.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const body = isRecord(parsed) ? parsed["error"] : undefined;
    const details = isRecord(body) ? body["details"] : undefined;
    const fields = isRecord(details) ? details["changedFields"] : undefined;
    if (!Array.isArray(fields) || !fields.every((field) => typeof field === "string")) {
      return undefined;
    }
    return fields;
  } catch {
    return undefined;
  }
}
export function zinnErrorMessage(stderr: string): string | undefined {
  const trimmed = stderr.trim();
  if (!trimmed) {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed)) {
      const body = parsed["error"];
      if (isRecord(body)) {
        const message = asString(body["message"]);
        if (message) {
          return message;
        }
      }
    }
  } catch {
    return trimmed.split("\n")[0];
  }
  return trimmed.split("\n")[0];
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
