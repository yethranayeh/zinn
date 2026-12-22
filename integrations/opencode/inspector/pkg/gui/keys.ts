import type { SessionKey } from "../rpc.ts";

/** How often the strip asks the server for the active session's keys. */
export const KEYS_POLL_MS = 2_000;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Oldest first, then by key, so the newest key sits at the right edge. ISO strings sort as text. */
export function oldestFirst(keys: ReadonlyArray<SessionKey>): Array<SessionKey> {
  return [...keys].sort((a, b) => {
    if (a.at !== b.at) {
      return a.at < b.at ? -1 : 1;
    }
    if (a.key === b.key) {
      return 0;
    }
    return a.key < b.key ? -1 : 1;
  });
}

/** Newest first, the reverse of `oldestFirst`. */
export function newestFirst(keys: ReadonlyArray<SessionKey>): Array<SessionKey> {
  return oldestFirst(keys).reverse();
}

/**
 * The keys the strip shows, pinned keys and keys on a live claim of the session
 * family, pins first and each group newest first.
 */
export function handledKeys(keys: ReadonlyArray<SessionKey>): Array<SessionKey> {
  const shown = keys.filter((entry) => entry.pinned || entry.source === "claim");
  const pinned = shown.filter((entry) => entry.pinned);
  const claims = shown.filter((entry) => !entry.pinned);
  return [...newestFirst(pinned), ...newestFirst(claims)];
}

/** The header's count text and the key names its accessible label carries, newest first. */
export function mentionsLabel(
  keys: ReadonlyArray<SessionKey>,
): { text: string; aria: string } | undefined {
  const newest = newestFirst(keys);
  if (newest.length === 0) {
    return undefined;
  }
  const names = newest.map((entry) => entry.key).join(", ");
  return { text: `Mentions: ${newest.length}`, aria: `Mentions: ${newest.length}. ${names}.` };
}

/** The one cell's key and how many other keys it rolls up. */
export type KeysCell = { key: string; extra: number };

export function keysCell(keys: ReadonlyArray<SessionKey>): KeysCell | undefined {
  const shown = handledKeys(keys);
  const first = shown[0];
  if (first === undefined) {
    return undefined;
  }
  return { key: first.key, extra: shown.length - 1 };
}

/** Whether the key list reads now: a routed session and the poll interval elapsed. */
export function keysDue(input: { session: string; at: number; now: number }): boolean {
  return input.session !== "" && input.now - input.at >= KEYS_POLL_MS;
}

/** How each sidecar source reads in the hover card. */
export const SOURCE_WORD: Readonly<Record<string, string>> = {
  pinned: "pinned here",
  claim: "from a live claim",
  tool: "via a tool call",
  explicit: "mentioned by key",
  title: "named in the session title",
  prompt: "from a prompt",
};

export function ageOf(at: string, now = Date.now()): string {
  if (at === "") {
    return "";
  }

  const time = Date.parse(at);
  if (Number.isNaN(time)) {
    return "";
  }

  const elapsed = now - time;
  if (elapsed < MINUTE_MS) {
    return "just now";
  }
  if (elapsed < HOUR_MS) {
    return `${Math.floor(elapsed / MINUTE_MS)} min ago`;
  }
  if (elapsed < DAY_MS) {
    return `${Math.floor(elapsed / HOUR_MS)} h ago`;
  }
  return `${Math.floor(elapsed / DAY_MS)} d ago`;
}
