import type { Outdated, Views } from "../lib/cli-views";
// The CLI's task view description (`views` in `zinn capabilities --json`), read once at session start and kept for
// the session. The pane draws task detail and board marks from it, and the footer label takes its claim mark from it.
// The command reads no store and writes no telemetry: it describes the installed CLI.
import type { EngineInterface } from "claude-code";

import { parseViews } from "../lib/cli-views";
import { failureReason } from "../lib/pane/task";
import { zinnEnv } from "./client";

export type ViewsState =
  | { state: "off" }
  | { state: "loading" }
  | { state: "ready"; views: Views }
  | { state: "incompatible"; outdated: Outdated; message: string }
  | { state: "failed"; message: string };

export const CAPABILITIES_ARGV = ["zinn", "capabilities", "--json"] as const;
const CAPABILITIES_TIMEOUT_MS = 5000;

// Module variables: a hot reload starts them over and session.start reads again.
let current: ViewsState = { state: "off" };
let inFlight: Promise<ViewsState> | null = null;

const errText = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).slice(0, 160);

async function read($: EngineInterface): Promise<ViewsState> {
  try {
    const r = await $.process.run([...CAPABILITIES_ARGV], {
      timeoutMs: CAPABILITIES_TIMEOUT_MS,
      env: await zinnEnv($, "views"),
    });
    if (r.exitCode !== 0 || r.isStdoutTruncated) {
      return {
        state: "failed",
        message: `The Zinn CLI's task view description did not load (${failureReason(r)}).`,
      };
    }
    const got = parseViews(r.stdout);
    return got.ok
      ? { state: "ready", views: got.views }
      : { state: "incompatible", outdated: got.outdated, message: got.message };
  } catch (err) {
    return {
      state: "failed",
      message: `The Zinn CLI's task view description did not load (${errText(err)}).`,
    };
  }
}

/** Reads the description. Never throws. */
export function loadViews($: EngineInterface): Promise<ViewsState> {
  current = { state: "loading" };
  const p = read($).then((s) => {
    current = s;
    if (inFlight === p) {
      inFlight = null;
    }
    return s;
  });
  inFlight = p;
  return p;
}

/** What is held now, without a read. */
export const viewsNow = (): ViewsState => current;

/** For a page the person opens: waits for a read in flight, and reads again after one that failed to run. */
export function viewsFor($: EngineInterface): Promise<ViewsState> {
  if (inFlight !== null) {
    return inFlight;
  }
  return current.state === "failed" || current.state === "off"
    ? loadViews($)
    : Promise.resolve(current);
}

/** Why a description cannot be used, for a toast or the pane. */
export const unusableText = (s: ViewsState): string =>
  s.state === "incompatible" || s.state === "failed"
    ? s.message
    : "The Zinn CLI's task view description is not loaded.";

/** A fault for the footer label and the status line: the description is needed and cannot be used. Null otherwise. */
export function viewsProblem(): string | null {
  return current.state === "incompatible" || current.state === "failed" ? current.message : null;
}
