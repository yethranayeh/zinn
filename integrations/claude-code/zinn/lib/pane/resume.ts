// Opening a claim holder's session through Rex. Pure: hooks/pane.tsx runs the command and shows the notice.

/** The Rex action that opens a recorded session of Claude Code, OpenCode or Codex. */
export const RESUME_ACTION = "zinn_resume_session";

/** The action reads the task's activity first, a call the Rex actions limit to 20 seconds. */
export const RESUME_TIMEOUT_MS = 30_000;

/**
 * The command a press runs. The `session` argument names the session, so the action opens no picker. The action reads
 * the Rex server's database unless `database` (this session's ZINN_DIR, null for the default) is passed as `dir`.
 */
export const resumeArgv = (
  task: string,
  session: string,
  database: string | null = null,
): Array<string> => [
  "rex",
  "do",
  RESUME_ACTION,
  `task=${task}`,
  `session=${session}`,
  ...(database === null ? [] : [`dir=${database}`]),
];

const REASON_MAX = 120;

/** The first line of a failure's text, cut. */
const oneLine = (text: string): string => text.trim().split("\n")[0]!.slice(0, REASON_MAX);

/** The notice for an answer that did not open the session, from the action's `reason`. */
function refusal(task: string, session: string, reason: unknown): string {
  if (reason === "unknown_session") {
    return `session ${session} is not among the changes to ${task}`;
  }
  if (reason === "session_not_found") {
    return `session ${session} no longer exists`;
  }
  return typeof reason === "string" && reason !== ""
    ? `Rex did not open the session (${reason})`
    : "Rex did not open the session";
}

/**
 * What a finished `rex do` run says to the person: null when the session opened (or was focused), else one line.
 * A run that failed, or answered with anything but `resumed = true`, did not open it.
 */
export function resumeNotice(
  task: string,
  session: string,
  r: { exitCode: number; stdout: string; stderr: string },
): string | null {
  if (r.exitCode !== 0) {
    const why = oneLine(r.stderr || r.stdout);
    return `Rex could not run the action${why === "" ? "" : `: ${why}`} (exit ${r.exitCode})`;
  }
  let answer: unknown;
  try {
    answer = JSON.parse(r.stdout);
  } catch {
    return "Rex answered with something other than JSON";
  }
  const fields =
    typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>) : {};
  return fields["resumed"] === true ? null : refusal(task, session, fields["reason"]);
}
