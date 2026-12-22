import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

const execute = promisify(execFile);
const resumeAction = "zinn_resume_session";
const discoveryTimeoutSeconds = 3;
const resumeTimeoutSeconds = 30;

const stringArgument = z.object({ type: z.literal("string") });
const resumeActionSchema = z.object({
  name: z.literal(resumeAction),
  args: z.object({
    properties: z.object({
      task: stringArgument,
      session: stringArgument,
      dir: stringArgument,
    }),
  }),
});
const actionsSchema = z.object({ actions: z.array(z.unknown()) });
const sessionsSchema = z.object({
  sessions: z.array(z.object({ session_id: z.string(), label: z.string() })),
});
const resultSchema = z.object({ resumed: z.boolean(), reason: z.string().optional() });

export type RexSession = { id: string; label: string };
export type RexResumeResult = { opened: boolean; message: string };

type RunRex = (argv: Array<string>, timeout: number, signal?: AbortSignal) => Promise<unknown>;

const runRex: RunRex = async (argv, timeout, signal) => {
  const { stdout } = await execute("rex", argv, {
    env: {
      ...process.env,
      REX_SERVER: undefined,
      REX_SESSION: undefined,
      REX_BLOCK: undefined,
      REX_CLIENT: undefined,
    },
    timeout: (timeout + 1) * 1000,
    killSignal: "SIGKILL",
    windowsHide: true,
    signal,
  });
  return JSON.parse(stdout);
};

export async function readRexSessions(
  signal?: AbortSignal,
  run: RunRex = runRex,
): Promise<Array<RexSession>> {
  const options = ["--autostart=false", `--timeout=${discoveryTimeoutSeconds}s`];
  try {
    const { actions } = actionsSchema.parse(
      await run([...options, "actions", "--json"], discoveryTimeoutSeconds, signal),
    );
    if (!actions.some((action) => resumeActionSchema.safeParse(action).success)) {
      return [];
    }
    const { sessions } = sessionsSchema.parse(
      await run([...options, "session", "ls", "--json"], discoveryTimeoutSeconds, signal),
    );
    return sessions.map(({ session_id, label }) => ({ id: session_id, label }));
  } catch {
    return [];
  }
}

export async function resumeInRex(
  key: string,
  holderSession: string,
  rexSession: string,
  store: string,
  signal?: AbortSignal,
  run: RunRex = runRex,
): Promise<RexResumeResult> {
  const argv = [
    "--autostart=false",
    `--timeout=${resumeTimeoutSeconds}s`,
    "do",
    `--session=${rexSession}`,
    resumeAction,
    `task=${key}`,
    `session=${holderSession}`,
    `dir=${store}`,
    "--json",
  ];
  try {
    const result = resultSchema.parse(await run(argv, resumeTimeoutSeconds, signal));
    if (result.resumed) {
      return { opened: true, message: "Session opened in Rex." };
    }
    let message = "Rex could not open the session.";
    if (result.reason === "unknown_session") {
      message = "The holder’s session is missing from this task’s activity.";
    } else if (result.reason === "session_not_found") {
      message = "The OpenCode session was not found.";
    } else if (result.reason === "invalid_dir") {
      message = "Rex refused the database path.";
    }
    return { opened: false, message };
  } catch {
    return { opened: false, message: "Rex did not confirm that the session opened." };
  }
}
