// The zinn-tools plugin: a tool, a command and notes the model sees, each off until its option turns it on.
// Every $ call is in this folder. lib/ imports nothing from the engine.
import type { EngineInterface, Register } from "claude-code";

import {
  COMMAND_ALIASES,
  COMMAND_ARGUMENT_HINT,
  COMMAND_DESCRIPTION,
  COMMAND_NAME,
  USAGE,
  loadedLine,
  parseArgs,
  taskContext,
} from "../lib/command";
import { parseMode } from "../lib/held";
import {
  INPUT_SCHEMA,
  TOOL_DESCRIPTION,
  TOOL_NAME,
  lookupArgv,
  readLookup,
  readTaskJson,
} from "../lib/task";
import { VERSION, zinnEnv } from "./client";
import { registerHeldNotes, startHeldNotes } from "./held";

const LOOKUP_TIMEOUT_MS = 10_000;
const SUBMIT_DELAY_MS = 100; // lets the command's own row and context land before the prompt is queued

export { VERSION };

async function lookUp($: EngineInterface, input: { key?: unknown }) {
  const key = typeof input.key === "string" ? input.key.trim() : "";
  if (key === "") {
    return { deny: "Give a task key, such as ABC-12." };
  }
  let ran;
  try {
    ran = await runView($, key);
  } catch (error) {
    return { deny: `zinn did not run: ${error instanceof Error ? error.message : String(error)}` };
  }
  const answer = readLookup(ran);
  return answer.ok ? { result: answer.text } : { deny: answer.text };
}

async function runView($: EngineInterface, key: string) {
  return $.process.run(lookupArgv(key), {
    timeoutMs: LOOKUP_TIMEOUT_MS,
    env: await zinnEnv($, "tools"),
  });
}

// A line for the person alone: the model reads none of it.
function say(text: string) {
  return { text, isTextDisplayOnly: true as const };
}

/** /zinn-task KEY [request]: the task's JSON, and the request when given, go to the model as context. */
async function loadTask($: EngineInterface, args: string, isSubmitting: boolean) {
  const { key, request } = parseArgs(args);
  if (key === "") {
    return say(USAGE);
  }
  let ran;
  try {
    ran = await runView($, key);
  } catch (error) {
    return say(`zinn did not run: ${error instanceof Error ? error.message : String(error)}`);
  }
  const task = readTaskJson(ran);
  if (!task.ok) {
    return say(task.text);
  }
  // A command cannot start a turn: the engine refuses $.prompt.submit from inside command.run. Without the
  // submit option the model reads the task and the request with the person's next message. With it, a timer
  // submits the request after this hook has returned, and the context does not repeat it.
  const isSent = isSubmitting && request !== "";
  if (isSent) {
    $.clock.after(SUBMIT_DELAY_MS, () => {
      $.prompt.submit({ text: request, asUser: true }).catch((error: unknown) => {
        $.ui.log(
          `zinn-tools: the request was not sent: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    });
  }
  return {
    ...say(loadedLine(task.key, task.title, isSent)),
    context: [taskContext(task.key, task.json, isSent ? "" : request)],
  };
}

export const register: Register = (on, options) => {
  const hasLookup = options["taskLookup"] === true;
  const hasCommand = options["taskCommand"] === true;
  const isSubmitting = hasCommand && options["taskCommandSubmit"] === true;
  const heldMode = parseMode(options["heldTaskNotes"]);
  const hasHeldNotes = heldMode !== "off";
  if (!hasLookup && !hasCommand && !hasHeldNotes) {
    return;
  }
  // One session.start hook for every feature: the check refuses two unmatched hooks of one event.
  on("session.start", async ($, e, next) => {
    if (hasLookup) {
      // isDeferred false: the tool is listed with every request, so the model needs no tool search to reach it.
      await $.tool.register({
        name: TOOL_NAME,
        description: TOOL_DESCRIPTION,
        inputSchema: INPUT_SCHEMA,
        isDeferred: false,
      });
    }
    if (hasCommand) {
      await $.command.register({
        name: COMMAND_NAME,
        description: COMMAND_DESCRIPTION,
        argumentHint: COMMAND_ARGUMENT_HINT,
        aliases: COMMAND_ALIASES,
      });
    }
    if (hasHeldNotes) {
      startHeldNotes($, heldMode);
    }
    return next(e);
  });
  if (hasHeldNotes) {
    registerHeldNotes(on, heldMode);
  }
  if (hasLookup) {
    on("tool.run", { tool: "mcp__zinn-tools__task" }, ($, e) => lookUp($, e as { key?: unknown }));
  }
  if (hasCommand) {
    on("command.run", { command: COMMAND_NAME }, ($, e) => loadTask($, e.args, isSubmitting));
  }
};
