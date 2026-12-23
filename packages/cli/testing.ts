import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { POSIX_SHELL } from "../../scripts/posix-shell.ts";

const CLI_PATH = join(import.meta.dir, "index.ts");
// task view draws its section separators across the terminal width, so exact-output tests need a fixed one.
const DEFAULT_TERMINAL_COLUMNS = 200;
// POSIX OPOST bit in c_oflag. PTY output processing turns LF into CRLF, and macOS duplicates the CR
// when a newline crosses its 1024-byte buffer boundary, so raw output keeps LF line endings by itself.
const OUTPUT_POST_PROCESSING = 0x1;
const IS_WINDOWS = process.platform === "win32";
const CONFIRMATION_PROMPT = "[y/N]";
const PROMPT_POLL_INTERVAL_MS = 20;
const SIMULATED_TERMINAL_PATH = join(import.meta.dir, "simulated-terminal.ts");

type TerminalRunOptions = {
  env: Record<string, string | undefined>;
  cwd?: string;
  /** Typed into the terminal after the CLI starts, such as an answer to a prompt. */
  input?: string;
  /** Waits for this terminal output before typing, to exercise an already active prompt. */
  inputWhen?: string;
  /** Runs after inputWhen is observed and before the answer is sent. */
  beforeInput?: () => void | Promise<void>;
  columns?: number;
  /** Redirects stderr while keeping stdin and stdout attached to the terminal. */
  stderrPath?: string;
  runtime?: string;
  cliPath?: string;
};

/** Runs a CLI process with separate stdout and stderr in an explicitly selected environment. */
export function runCli(
  args: Array<string>,
  options: Pick<TerminalRunOptions, "env" | "cwd" | "runtime" | "cliPath"> & { timeoutMs?: number },
) {
  return runProcessAsync([options.runtime ?? "bun", options.cliPath ?? CLI_PATH, ...args], options);
}

/** On Windows, `detached` opens a console window instead of starting a process group. */
const RUNS_IN_OWN_GROUP = !IS_WINDOWS;

/** Ends every process in the group, including descendants that would keep the output pipes open. */
function killGroup(pid: number) {
  try {
    // A negative pid signals the whole process group.
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    const groupAlreadyGone = (error as NodeJS.ErrnoException).code === "ESRCH";
    if (!groupAlreadyGone) {
      throw error;
    }
  }
}

/** Runs a command with separate stdout and stderr. The timeout ends the command and its descendants, and `code` is null when a signal ended the command. */
export async function runProcessAsync(
  command: Array<string>,
  options: {
    env: Record<string, string | undefined>;
    cwd?: string;
    stdin?: Uint8Array;
    timeoutMs?: number;
  },
) {
  const killsGroupOnTimeout = options.timeoutMs !== undefined && RUNS_IN_OWN_GROUP;
  const proc = Bun.spawn(command, {
    env: options.env,
    cwd: options.cwd,
    stdin: options.stdin,
    stdout: "pipe",
    stderr: "pipe",
    detached: killsGroupOnTimeout,
    // Bun's own timeout only ends the direct child, so POSIX uses the group timer below.
    timeout: killsGroupOnTimeout ? undefined : options.timeoutMs,
  });
  const timer = killsGroupOnTimeout
    ? setTimeout(() => killGroup(proc.pid), options.timeoutMs)
    : undefined;

  try {
    const [, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);

    return { stdout, stderr, code: proc.exitCode };
  } finally {
    clearTimeout(timer);
  }
}

/** The keys a Windows console expects: Enter sends CR, and Ctrl-Z with Enter ends the input. */
function toTerminalKeys(input: string) {
  return IS_WINDOWS ? input.replaceAll("\n", "\r").replaceAll("\x04", "\x1a\r") : input;
}

/** A Windows terminal writes its own color codes, so only the text of two outputs can be compared there. */
export function comparableTerminalText(output: string) {
  return IS_WINDOWS ? Bun.stripANSI(output) : output;
}

/**
 * Runs the CLI with pipes and a preload that reports them as a terminal.
 * A Windows pseudo-terminal redraws the screen, so it does not return the bytes the CLI wrote.
 */
async function runCliInSimulatedTerminal(args: Array<string>, options: TerminalRunOptions) {
  const { stderrPath } = options;
  const result = await runProcessAsync(
    [
      options.runtime ?? "bun",
      "--preload",
      SIMULATED_TERMINAL_PATH,
      options.cliPath ?? CLI_PATH,
      ...args,
    ],
    {
      cwd: options.cwd,
      env: {
        ...options.env,
        ZINN_TEST_TERMINAL_COLUMNS: String(options.columns ?? DEFAULT_TERMINAL_COLUMNS),
        ZINN_TEST_STDERR_REDIRECTED: stderrPath === undefined ? "0" : "1",
      },
    },
  );
  if (stderrPath === undefined) {
    return { output: result.stdout + result.stderr, code: result.code };
  }
  writeFileSync(stderrPath, result.stderr);
  return { output: result.stdout, code: result.code };
}

/**
 * Shared by CLI tests: runs the CLI in a pseudo-terminal, so stdin and stdout are TTYs.
 * stdout and stderr arrive merged, and the terminal's "\r\n" line endings are normalized.
 * On Windows, a run without input uses a simulated terminal, and stderr follows stdout.
 * Input typed there before the prompt appears can go unanswered, so it waits for the prompt.
 */
export async function runCliInTerminal(args: Array<string>, options: TerminalRunOptions) {
  if (IS_WINDOWS && options.input === undefined) {
    return runCliInSimulatedTerminal(args, options);
  }

  const input = options.input === undefined ? undefined : toTerminalKeys(options.input);
  const { stderrPath } = options;
  const promptGoesToFile = stderrPath !== undefined;
  const inputWhen =
    options.inputWhen ?? (IS_WINDOWS && !promptGoesToFile ? CONFIRMATION_PROMPT : undefined);
  const decoder = new TextDecoder();
  const terminalClosed = Promise.withResolvers<void>();
  let output = "";
  let inputSent = false;
  let pendingInput: Promise<void> | undefined;

  const command = [options.runtime ?? "bun", options.cliPath ?? CLI_PATH, ...args];
  const terminalCommand =
    stderrPath === undefined
      ? command
      : [
          POSIX_SHELL,
          "-c",
          'exec 2>"$1"; shift; exec "$@"',
          "zinn-terminal",
          stderrPath,
          ...command,
        ];
  const terminal = new Bun.Terminal({
    cols: options.columns ?? DEFAULT_TERMINAL_COLUMNS,
    data: (terminal, data) => {
      output += decoder.decode(data, { stream: true });
      const shouldSendInput =
        input !== undefined && inputWhen !== undefined && !inputSent && output.includes(inputWhen);
      if (shouldSendInput) {
        inputSent = true;
        pendingInput = Promise.resolve().then(async () => {
          await options.beforeInput?.();
          terminal.write(input!);
        });
        void pendingInput.catch(() => proc.kill());
      }
    },
    exit: () => terminalClosed.resolve(),
  });
  const outputFlags = terminal.outputFlags;
  if (outputFlags !== 0) {
    terminal.outputFlags = outputFlags & ~OUTPUT_POST_PROCESSING;
  }

  if (IS_WINDOWS && stderrPath !== undefined) {
    // An earlier run's prompt must not count as this one's
    writeFileSync(stderrPath, "");
  }
  const proc = Bun.spawn(terminalCommand, {
    cwd: options.cwd,
    env: options.env,
    terminal,
  });

  if (input !== undefined && inputWhen === undefined) {
    if (IS_WINDOWS && stderrPath !== undefined) {
      while (
        proc.exitCode === null &&
        !readFileSync(stderrPath, "utf8").includes(CONFIRMATION_PROMPT)
      ) {
        await Bun.sleep(PROMPT_POLL_INTERVAL_MS);
      }
    }
    terminal.write(input);
  }

  const code = await proc.exited;
  terminal.close();
  await terminalClosed.promise;
  await pendingInput;

  return { output: output.replaceAll("\r\n", "\n"), code };
}
