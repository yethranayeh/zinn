import type { PresentedInfo } from "../../../../packages/cli/src/result-schemas.js";
import type { SettingsOptions } from "../settings";
import type { HookPayload } from "./types";

import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { resolveSettings } from "../settings";
import { createCliReader, readTaskList } from "../shared/cli";
import { sessionDirectory } from "../shared/feed";

const refusalMessages = {
  claimed: (key: string) => `Zinn skipped renewal for ${key} because another holder claimed it.`,
  not_claimed: (key: string) => `Zinn skipped renewal for ${key} because its claim was released.`,
  claim_limit: (key: string) =>
    `The Zinn claim on ${key} reached the 24-hour work limit. Only a task change by the holder renews it.`,
};

function markOnce(path: string): boolean {
  try {
    writeFileSync(path, "", { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return false;
    }
    throw error;
  }
}

function hasId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

export async function renewClaims(
  payload: HookPayload,
  settings: SettingsOptions,
  deadline: number,
  signal: AbortSignal,
): Promise<Record<string, unknown> | null> {
  const { hook_event_name: event, session_id: session, agent_id: agent, turn_id: turn } = payload;
  if (!settings.renewClaims || !hasId(session) || !hasId(turn)) {
    return null;
  }

  if (agent !== undefined && (!hasId(agent) || agent === session)) {
    return null;
  }

  const thread = agent ?? session;
  const directory = sessionDirectory(join(settings.dataDirectory, "renewals"), session);
  const marker = sessionDirectory(directory, JSON.stringify([thread, turn]));
  const usedTool = marker + ".tool";
  const completed = marker + ".complete";

  if (event === "PostToolUse" && hasId(payload.tool_name) && hasId(payload.tool_use_id)) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!existsSync(completed)) {
      markOnce(usedTool);
    }
    return null;
  }

  const completionMatchesThread =
    (event === "Stop" && agent === undefined) || (event === "SubagentStop" && agent !== undefined);
  if (!completionMatchesThread || !existsSync(usedTool) || !markOnce(completed)) {
    return null;
  }
  unlinkSync(usedTool);

  const resolved = await resolveSettings(settings, { deadline, signal });
  const reader = createCliReader(resolved.settings, { deadline, reuseVersionCheck: true });
  const notices: string[] = [];
  try {
    const info = resolved.info ?? (await reader.run<PresentedInfo>(["info"], signal));
    if (
      !info.ok ||
      info.value?.database?.state !== "current" ||
      info.value.database.error !== null
    ) {
      return null;
    }
    const tasks = await readTaskList(reader, signal, { allProjects: true });
    if (!tasks.ok || !Array.isArray(tasks.value)) {
      return null;
    }

    const claims = tasks.value.flatMap(({ id, key, claim }) => {
      if (claim?.state !== "live" || claim.actor_kind !== "agent") {
        return [];
      }
      // A delegated tool shell declares the root session and the executing child thread.
      const ownsClaim =
        claim.actor_session_id !== null
          ? claim.actor_session_id === session
          : claim.actor_thread_id === thread;
      return ownsClaim ? [{ id, key, claim }] : [];
    });
    claims.sort((left, right) => left.claim.expires_at - right.claim.expires_at);

    for (const { id, key, claim } of claims) {
      if (signal.aborted || performance.now() >= deadline) {
        break;
      }
      const now = Date.now();
      if (now >= claim.expires_at || now < claim.renewed_at + claim.lease_ms / 2) {
        continue;
      }

      const acquisition = sessionDirectory(
        directory,
        JSON.stringify([resolved.settings.store, id, claim.claimed_at]),
      );
      const refused = acquisition + ".refused";
      // Two turns can list the same lease before either heartbeat completes.
      const attempt =
        sessionDirectory(
          directory,
          JSON.stringify([acquisition, claim.renewed_at, claim.lease_ms]),
        ) + ".attempt";
      if (existsSync(refused) || !markOnce(attempt)) {
        continue;
      }

      const result = await reader.run(["task", "heartbeat", key], signal, {
        // Core checks ownership and the work limit. The expiry check runs before spawn.
        expiresAt: claim.expires_at,
        env: {
          AI_AGENT: "codex",
          ZINN_SESSION_ID: claim.actor_session_id ?? undefined,
          ZINN_THREAD_ID: thread,
          ZINN_AGENT: payload.agent_type,
          ZINN_MODEL: payload.model,
          ZINN_EFFORT: undefined,
          CLAUDE_EFFORT: undefined,
        },
      });
      if (result.ok) {
        continue;
      }

      const reason = result.reason;
      if (result.code === "conflict" && reason && Object.hasOwn(refusalMessages, reason)) {
        if (markOnce(refused)) {
          notices.push(refusalMessages[reason as keyof typeof refusalMessages](key));
        }
      } else {
        unlinkSync(attempt);
      }
    }
  } finally {
    await reader.close();
  }

  return notices.length ? { systemMessage: notices.join("\n") } : null;
}
