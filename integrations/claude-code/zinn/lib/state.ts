// The key map as the plain data this plugin publishes in `$.state` (plugin zinn, key `map`). Pure. The
// contract other plugins read is declared in types/index.d.ts, and hooks/mentions.tsx checks at compile
// time that the shape built here and the declared one are the same type.
import type { Category } from "./columns";
import type { KeyMap } from "./keys";

/** The first Zinn CLI that takes `--fields`, which the key map load needs. */
export const KEY_MAP_MIN_CLI = "0.48.0";

/** The option an older CLI refuses, named in the error it answers with. */
const FIELDS_OPTION = "--fields";

export type KeyEntry = {
  column: string;
  category: Category | null;
  title: string;
  isArchived: boolean;
};

export type KeyMapState = {
  /** `loading` until the first load settles. `failed` keeps the last error and no keys. */
  status: "loading" | "ready" | "failed";
  /** Every key in the store, archived included (`zinn task list --all --json`), full titles. */
  keys: Record<string, KeyEntry>;
  /** Project keys that have at least one task. A key-shaped token of another project is never judged. */
  projects: Array<string>;
  archived: number;
  /** ISO time the map was loaded (engine clock), null while loading. */
  loadedAt: string | null;
  /** The argv that produced it, for the record. */
  argv: Array<string>;
  /** Why the last load failed, one short line. Null when it did not. */
  error: string | null;
};

export function toState(
  map: KeyMap | null,
  at: string | null,
  argv: ReadonlyArray<string>,
  error: string | null,
): KeyMapState {
  if (map === null) {
    return {
      status: error === null ? "loading" : "failed",
      keys: {},
      projects: [],
      archived: 0,
      loadedAt: at,
      argv: [...argv],
      error,
    };
  }
  const keys: Record<string, KeyEntry> = {};
  for (const [k, v] of map.keys) {
    keys[k] = { column: v.column, category: v.category, title: v.title, isArchived: v.isArchived };
  }
  return {
    status: "ready",
    keys,
    projects: [...map.projects].sort(),
    archived: map.archived,
    loadedAt: at,
    argv: [...argv],
    error: null,
  };
}

/** Why the key map did not load. */
export type MapFault =
  | { kind: "truncated" }
  /** The CLI does not know `--fields`, so it is older than `KEY_MAP_MIN_CLI`. */
  | { kind: "outdated" }
  | { kind: "exit"; exitCode: number; message: string }
  | { kind: "json"; detail: string }
  | { kind: "run"; detail: string };

/** Why a `zinn` run did not give a key map, from its result (its --json errors go to stderr). */
export function runFault(r: {
  exitCode: number;
  stderr: string;
  isStdoutTruncated: boolean;
}): Extract<MapFault, { kind: "truncated" | "outdated" | "exit" }> {
  if (r.isStdoutTruncated) {
    return { kind: "truncated" };
  }
  let why = "";
  try {
    const e = JSON.parse(r.stderr) as {
      error?: {
        code?: unknown;
        message?: unknown;
        details?: { reason?: unknown; argument?: unknown };
      };
    };
    // A CLI before 0.48.0 refuses `--fields` as an unknown option. Read by code and details, never by message.
    if (
      e?.error?.code === "invalid_input" &&
      e.error.details?.reason === "unknown_option" &&
      e.error.details.argument === FIELDS_OPTION
    ) {
      return { kind: "outdated" };
    }
    if (e && e.error && typeof e.error.message === "string") {
      why = e.error.message;
    }
  } catch {
    why = r.stderr.trim().split("\n")[0] ?? "";
  }
  return { kind: "exit", exitCode: r.exitCode, message: why.slice(0, 120) };
}

/** The one-line reason a `zinn` run did not give a key map, for the diagnostic line and the log. */
export function failureReason(r: {
  exitCode: number;
  stderr: string;
  isStdoutTruncated: boolean;
}): string {
  const f = runFault(r);
  if (f.kind === "truncated") {
    return "output over 4 MiB";
  }
  if (f.kind === "outdated") {
    return `Zinn CLI older than ${KEY_MAP_MIN_CLI}`;
  }
  return `exit ${f.exitCode}${f.message ? `: ${f.message}` : ""}`;
}
