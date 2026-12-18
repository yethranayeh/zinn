import type { SessionKey, TaskEntry } from "../rpc.ts";

import { SOURCE_WORD } from "./keys.ts";

export type CurrentPill = { label: string; title: string; rung: string; pinned: boolean };

/** Why the task is current, in the words the hover card uses. */
export function rungText(source: string): string {
  return SOURCE_WORD[source] ?? source;
}

/** The pill for one composer, or undefined for a session the plugin is not reading. */
export function currentPill(input: {
  /** The mounted composer's session id. */
  session: string;
  /** The routed session's id, or empty when none is routed. */
  routed: string;
  /** The session id the polled keys belong to, or empty when none is polled. */
  keysFor: string;
  /** The current key from the polled keys. */
  current: SessionKey | undefined;
  /** The board task for the current key, when the board holds it. */
  task: TaskEntry | undefined;
}): CurrentPill | undefined {
  if (
    input.session === "" ||
    input.session !== input.routed ||
    input.session !== input.keysFor ||
    input.current === undefined
  ) {
    return undefined;
  }

  const title =
    input.task !== undefined && input.task.title !== ""
      ? `${input.current.key} · ${input.task.title}`
      : input.current.key;

  return {
    label: input.current.key,
    title,
    rung: rungText(input.current.source),
    pinned: input.current.pinned,
  };
}
