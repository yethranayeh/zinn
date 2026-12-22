import type { PresentedTask } from "../../../../packages/cli/src/result-schemas.js";
import type { SettingsOptions } from "../settings";

import { spawn } from "node:child_process";

import { INSPECTOR_VERSION } from "../runtime";

export type CliResult<Value = unknown> =
  | {
      ok: true;
      value: Value;
    }
  | {
      ok: false;
      error: string;
      code?: string;
      entity?: string;
      reason?: string;
      changedFields?: Array<string>;
    };
type CliInvocation = { env?: NodeJS.ProcessEnv; expiresAt?: number };
export type CliVersionCheck = { verifiedVersion?: string };
export type CliReader = {
  run<Value = unknown>(
    args: Array<string>,
    signal?: AbortSignal,
    invocation?: CliInvocation,
  ): Promise<CliResult<Value>>;
  close(): Promise<void>;
};

const VERSION_TIMEOUT_MS = 1500;
const CLI_OUTPUT_BYTES = 8 * 1024 * 1024;
const TERMINATION_GRACE_MS = 250;

export const MINIMUM_CLI_VERSION = "0.47.0";
export const HOOK_VERIFICATION_BUDGET_MS = 1500;
export const CODEX_CLIENT = `zinn-codex/${INSPECTOR_VERSION}`;

function supportsVersion(text: string) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-dev)?$/.exec(text.trim());
  if (match === null) {
    return false;
  }
  const version = match.slice(1, 4).map(Number);
  const minimum = MINIMUM_CLI_VERSION.split(".").map(Number);
  for (let index = 0; index < minimum.length; index++) {
    if (version[index] !== minimum[index]) {
      return version[index]! > minimum[index]!;
    }
  }
  return true;
}

/** Owns CLI children until they exit, including cancellation and backend shutdown. */
export function createCliReader(
  settings: Pick<SettingsOptions, "store" | "cli">,
  {
    deadline,
    cwd = process.cwd(),
    env,
    versionCheck,
  }: {
    deadline?: number;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    versionCheck?: CliVersionCheck;
  } = {},
) {
  const active = new Set<{ stop(): void; done: Promise<CliResult> }>();
  let closed = false;

  async function execute(
    args: Array<string>,
    json: boolean,
    signal?: AbortSignal,
    invocation?: CliInvocation,
  ): Promise<CliResult> {
    if (closed || signal?.aborted) {
      return { ok: false, error: "The Zinn read was cancelled." };
    }
    const remaining = deadline === undefined ? undefined : deadline - performance.now();
    if (remaining !== undefined && remaining <= 0) {
      return { ok: false, error: "The Zinn verification deadline was reached." };
    }
    const inherited = { ...process.env, ...env, ...invocation?.env };
    const declaredClient = inherited.ZINN_CLIENT?.trim() ?? "";
    if (invocation?.expiresAt !== undefined && Date.now() >= invocation.expiresAt) {
      return { ok: false, error: "The claim expired before Zinn could be started." };
    }
    const child = spawn(settings.cli[0]!, [...settings.cli.slice(1), ...args], {
      cwd: json ? (settings.store ?? cwd) : cwd,
      env: {
        ...inherited,
        ZINN_DIR: settings.store ?? process.env.ZINN_DIR,
        ZINN_CODEX_CONFIG: undefined,
        ZINN_CLIENT:
          declaredClient.length === 0 ? CODEX_CLIENT : `${declaredClient} ${CODEX_CLIENT}`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let failure: string | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stdout: Array<Buffer> = [];
    const stderr: Array<Buffer> = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stop = () => {
      if (killTimer !== undefined) {
        return;
      }
      failure ??= "The Zinn read was cancelled.";
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), TERMINATION_GRACE_MS);
      killTimer.unref();
    };
    const done = new Promise<CliResult<unknown>>((resolve) => {
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > CLI_OUTPUT_BYTES) {
          failure = "The Zinn CLI output exceeded its limit.";
          stop();
        } else {
          stdout.push(chunk);
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes > CLI_OUTPUT_BYTES) {
          failure = "The Zinn CLI output exceeded its limit.";
          stop();
        } else {
          stderr.push(chunk);
        }
      });
      child.on("error", () => {
        failure = "The selected store or Zinn CLI is unavailable.";
      });
      child.on("close", (status) => {
        clearTimeout(timer);
        clearTimeout(killTimer);
        signal?.removeEventListener("abort", stop);
        if (failure !== undefined) {
          resolve({ ok: false, error: failure });
          return;
        }
        try {
          if (status !== 0) {
            const body = JSON.parse(Buffer.concat(stderr).toString("utf8"))?.error;
            resolve({
              ok: false,
              error:
                typeof body?.message === "string"
                  ? body.message
                  : "Could not read with the configured Zinn CLI.",
              code: typeof body?.code === "string" ? body.code : undefined,
              entity: typeof body?.details?.entity === "string" ? body.details.entity : undefined,
              reason: typeof body?.details?.reason === "string" ? body.details.reason : undefined,
              changedFields:
                Array.isArray(body?.details?.changedFields) &&
                body.details.changedFields.every((field: unknown) => typeof field === "string")
                  ? body.details.changedFields
                  : undefined,
            });
            return;
          }
          const text = Buffer.concat(stdout).toString("utf8");
          resolve({ ok: true, value: json ? JSON.parse(text) : text });
        } catch {
          resolve({ ok: false, error: "The configured Zinn CLI returned an unreadable result." });
        }
      });
    });
    const owned = { stop, done };
    active.add(owned);
    signal?.addEventListener("abort", stop, { once: true });
    const timeout = json
      ? remaining
      : Math.min(remaining ?? VERSION_TIMEOUT_MS, VERSION_TIMEOUT_MS);
    if (timeout !== undefined) {
      timer = setTimeout(() => {
        failure = "The Zinn verification deadline was reached.";
        stop();
      }, timeout);
    }
    try {
      return await done;
    } finally {
      active.delete(owned);
    }
  }

  async function version(signal?: AbortSignal): Promise<CliResult<string>> {
    if (versionCheck?.verifiedVersion !== undefined) {
      return { ok: true, value: versionCheck.verifiedVersion };
    }

    const result = await execute(["--version"], false, signal);
    if (!result.ok) {
      return result;
    }
    const value = (result.value as string).trim();
    if (!supportsVersion(value)) {
      return {
        ok: false,
        error: `Update Zinn CLI to ${MINIMUM_CLI_VERSION} or newer.`,
      };
    }
    if (versionCheck !== undefined) {
      versionCheck.verifiedVersion = value;
    }
    return { ok: true, value };
  }

  return {
    version,
    async run<Value = unknown>(
      args: Array<string>,
      signal?: AbortSignal,
      invocation?: CliInvocation,
    ): Promise<CliResult<Value>> {
      try {
        const checkedVersion = await version(signal);
        if (!checkedVersion.ok) {
          return checkedVersion;
        }
        const boundary = args.indexOf("--");
        const jsonArgs =
          boundary < 0
            ? [...args, "--json"]
            : [...args.slice(0, boundary), "--json", ...args.slice(boundary)];
        return (await execute(jsonArgs, true, signal, invocation)) as CliResult<Value>;
      } catch {
        return { ok: false, error: "The selected store or Zinn CLI is unavailable." };
      }
    },
    async close() {
      closed = true;
      for (const child of active) {
        child.stop();
      }
      await Promise.all([...active].map((child) => child.done));
    },
  };
}

export function readTaskList(
  reader: CliReader,
  signal?: AbortSignal,
  { allProjects = false } = {},
) {
  const args = ["task", "list", "--all"];
  if (allProjects) {
    args.push("--all-projects");
  }
  return reader.run<Array<PresentedTask>>(args, signal);
}
