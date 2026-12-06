// The zinn-tools plugin: tools the model can call, each off until its option turns it on.
// Every $ call is here. lib/ imports nothing from the engine.
import type { EngineInterface, Register } from "claude-code";
import { clientChain, clientToken } from "../lib/client";
import { INPUT_SCHEMA, TOOL_DESCRIPTION, TOOL_NAME, lookupArgv, readLookup } from "../lib/task";

const VERSION = "0.2.0-dev"; // the same as .claude-plugin/plugin.json. The check fails when the two differ
const LOOKUP_TIMEOUT_MS = 10_000;

export { VERSION };

async function zinnEnv($: EngineInterface): Promise<{ ZINN_CLIENT: string }> {
  const inherited = await $.env.get("ZINN_CLIENT").catch(() => undefined);
  return { ZINN_CLIENT: clientChain(inherited, clientToken("tools", VERSION)) };
}

async function lookUp($: EngineInterface, input: { key?: unknown }) {
  const key = typeof input.key === "string" ? input.key.trim() : "";
  if (key === "") {
    return { deny: "Give a task key, such as ABC-12." };
  }
  let ran;
  try {
    ran = await $.process.run(lookupArgv(key), {
      timeoutMs: LOOKUP_TIMEOUT_MS,
      env: await zinnEnv($),
    });
  } catch (error) {
    return { deny: `zinn did not run: ${error instanceof Error ? error.message : String(error)}` };
  }
  const answer = readLookup(ran);
  return answer.ok ? { result: answer.text } : { deny: answer.text };
}

export const register: Register = (on, options) => {
  if (options["taskLookup"] !== true) {
    return;
  }
  // isDeferred false: the tool is listed with every request, so the model needs no tool search to reach it.
  on("session.start", async ($, e, next) => {
    await $.tool.register({
      name: TOOL_NAME,
      description: TOOL_DESCRIPTION,
      inputSchema: INPUT_SCHEMA,
      isDeferred: false,
    });
    return next(e);
  });
  on("tool.run", { tool: "mcp__zinn-tools__task" }, ($, e) => lookUp($, e as { key?: unknown }));
};
