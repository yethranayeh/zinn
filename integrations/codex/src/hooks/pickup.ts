import type {
  PresentedInfo,
  PresentedTaskDetailHistory,
} from "../../../../packages/cli/src/result-schemas.js";
import type { SettingsOptions } from "../settings";
import type { HookPayload } from "./types";

import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { resolveSettings } from "../settings";
import { calls } from "../shared/calls";
import { createCliReader } from "../shared/cli";
import { sessionDirectory } from "../shared/feed";
import { argvKeys } from "../shared/keys";
import { simpleWords } from "./identity";

type Outcome = {
  key: string;
  id?: string;
  updatedAt?: number;
  commentKey?: string;
  commentId?: string;
};
type Action = "move" | "edit" | "comment_create";

const PICKUP_BOUNDARIES = new Set([
  "create",
  "move",
  "archive",
  "unarchive",
  "claim",
  "claim_take",
  "claim_release",
]);
const unchangedRow = /^(\S+) was (?:unchanged|already in the .+ column)$/;

function completedOutcomes(
  response: string,
  action: Action,
  requestedKeys: Array<string>,
): Array<Outcome> {
  // Codex's Bash response combines stdout and stderr, including Zinn's unchanged notices.
  const unchanged = new Map<string, number>();
  const lines = stripVTControlCharacters(response)
    .trim()
    .split(/\r?\n/)
    .filter((line) => {
      const key = unchangedRow.exec(line)?.[1];
      if (key !== undefined) {
        unchanged.set(key, (unchanged.get(key) ?? 0) + 1);
      }
      return key === undefined;
    });

  const outcomes: Array<Outcome> = [];
  const firstCharacter = lines[0]?.[0];
  if (firstCharacter === "[" || firstCharacter === "{") {
    const value = JSON.parse(lines.join("\n"));
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (typeof entry?.id !== "string" || typeof entry.key !== "string") {
        continue;
      }
      if (action === "comment_create") {
        if (typeof entry.task_id === "string" && typeof entry.created_at === "number") {
          outcomes.push({
            key: entry.key.split("#")[0],
            id: entry.task_id,
            commentKey: entry.key,
            commentId: entry.id,
          });
        }
      } else if (
        entry.changed === true &&
        entry.column_category === "in_progress" &&
        entry.status === "Active" &&
        entry.claim?.state !== "live" &&
        typeof entry.updated_at === "number"
      ) {
        outcomes.push({ key: entry.key, id: entry.id, updatedAt: entry.updated_at });
      }
    }
  } else {
    for (const line of lines) {
      const separator = line.indexOf(" | ");
      if (separator < 0) {
        continue;
      }
      const rowKey = line.slice(0, separator).trim();
      const unchangedCount = unchanged.get(rowKey) ?? 0;
      if (unchangedCount > 0) {
        unchanged.set(rowKey, unchangedCount - 1);
        continue;
      }
      if (action === "comment_create") {
        if (/#[1-9][0-9]*$/.test(rowKey)) {
          outcomes.push({ key: rowKey.split("#")[0]!, commentKey: rowKey });
        }
      } else {
        outcomes.push({ key: rowKey });
      }
    }
  }

  return outcomes.filter(({ key }) => requestedKeys.includes(key));
}

export async function remindPickup(
  payload: HookPayload,
  settings: SettingsOptions,
  deadline: number,
  signal: AbortSignal,
) {
  const { hook_event_name: event, session_id: session, tool_use_id: toolUseId, cwd } = payload;
  const command = payload.tool_input?.command;
  if (
    payload.tool_name !== "Bash" ||
    !session ||
    !toolUseId ||
    !cwd ||
    !isAbsolute(cwd) ||
    typeof command !== "string" ||
    simpleWords(command) === null ||
    (event !== "PreToolUse" && event !== "PostToolUse")
  ) {
    return null;
  }

  const [call] = calls(command, settings.cli, cwd, process.env.ZINN_DIR || null);
  const [namespace, verb, subcommand] = call?.argv.filter((word) => word !== "--json") ?? [];
  if (!call?.storeKnown || namespace !== "task") {
    return null;
  }

  const action =
    verb === "comment" && (subcommand === "create" || subcommand === "new")
      ? "comment_create"
      : verb;
  if (action !== "move" && action !== "edit" && action !== "comment_create") {
    return null;
  }

  const directory = sessionDirectory(join(settings.dataDirectory, "pickups"), session);
  const pendingDirectory = join(directory, "pending");
  const pending = sessionDirectory(pendingDirectory, toolUseId);
  if (event === "PreToolUse") {
    // Bound activity matching to this invocation, even when the result is plain text.
    mkdirSync(pendingDirectory, { recursive: true, mode: 0o700 });
    writeFileSync(pending, String(Date.now()), { flag: "wx", mode: 0o600 });
    return null;
  }

  const startedAt = Number(readFileSync(pending, "utf8"));
  unlinkSync(pending);
  if (typeof payload.tool_response !== "string") {
    return null;
  }

  const finishedAt = Date.now();
  const outcomes = completedOutcomes(payload.tool_response, action, argvKeys(call.argv));
  if (outcomes.length === 0) {
    return null;
  }

  const scope = { cwd, deadline, signal };
  const selection = await resolveSettings({ ...settings, store: call.store ?? undefined }, scope);
  const selected = selection.settings;
  const reader = createCliReader(selected, scope);
  const keys = new Set<string>();
  try {
    const info = selection.info ?? (await reader.run<PresentedInfo>(["info"], signal));
    if (
      !info.ok ||
      info.value.database?.state !== "current" ||
      info.value.database.error !== null
    ) {
      return null;
    }

    await Promise.all(
      outcomes.map(async (outcome) => {
        const result = await reader.run<PresentedTaskDetailHistory>(
          ["task", "view", outcome.key, "--history"],
          signal,
        );
        if (!result.ok || signal.aborted) {
          return;
        }

        const task = result.value;
        if (
          task.status !== "Active" ||
          task.column_category !== "in_progress" ||
          task.claim?.state === "live" ||
          (outcome.id !== undefined && task.id !== outcome.id)
        ) {
          return;
        }

        const completionIndex = task.activity.findIndex((entry) => {
          const comment = entry.changes?.comment as { key?: string; id?: string } | undefined;
          return (
            entry.action === action &&
            entry.actor_kind === "agent" &&
            (entry.actor_session_id ?? entry.actor_thread_id) === session &&
            entry.created_at >= startedAt &&
            entry.created_at <= finishedAt &&
            (outcome.updatedAt === undefined || entry.created_at === outcome.updatedAt) &&
            (outcome.commentKey === undefined || comment?.key === outcome.commentKey) &&
            (outcome.commentId === undefined || comment?.id === outcome.commentId)
          );
        });
        const boundaryIndex = task.activity.findIndex((entry) =>
          PICKUP_BOUNDARIES.has(entry.action),
        );
        const completion = task.activity[completionIndex];
        const boundary = task.activity[boundaryIndex];
        if (
          completion === undefined ||
          boundary === undefined ||
          completionIndex > boundaryIndex ||
          (task.claim !== null && completion.created_at < task.claim.expires_at)
        ) {
          return;
        }

        const marker = sessionDirectory(
          directory,
          JSON.stringify([selected.store, task.id, boundary.id]),
        );
        try {
          writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            return;
          }
          throw error;
        }
        keys.add(outcome.key);
      }),
    );
  } finally {
    await reader.close();
  }

  const reminded = outcomes.map(({ key }) => key).filter((key) => keys.delete(key));
  if (reminded.length === 0) {
    return null;
  }

  return {
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: `In progress without a live claim: ${reminded.join(", ")}. If you are taking on the work, claim the task in the same database with a lease that fits the work, for example \`zinn task claim ${reminded[0]} --lease 30m\`. If you are only leaving feedback, you can leave the task unclaimed.`,
    },
  };
}
