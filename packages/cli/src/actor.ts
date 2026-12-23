import type { Actor } from "@zinn-dev/core";

import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";

import packageJson from "../package.json" with { type: "json" };
import { CliError } from "./errors.js";

type Env = Record<string, string | undefined>;
type AgentMarker = { variables: Array<string>; name: string | null };

/**
 * Environment variables that coding agents set in the shells they run.
 * Undetected tools can set `AI_AGENT` through their own env configuration.
 */
const AGENT_MARKERS: Array<AgentMarker> = [
  { variables: ["AI_AGENT"], name: null },
  { variables: ["AGENT"], name: null },
  { variables: ["CLAUDECODE"], name: "claude-code" },
  { variables: ["CODEX_THREAD_ID", "CODEX_SANDBOX"], name: "codex" },
  { variables: ["OPENCODE"], name: "opencode" },
  { variables: ["GEMINI_CLI"], name: "gemini-cli" },
  { variables: ["CLINE_ACTIVE"], name: "cline" },
  { variables: ["CURSOR_AGENT"], name: "cursor" },
  { variables: ["COPILOT_AGENT_SESSION_ID"], name: "copilot" },
  { variables: ["CRUSH"], name: "crush" },
];

// Text output shows these IDs by their last 8 characters, so a host's IDs must end in random characters, as Claude Code, Codex and OpenCode IDs do.
export const SESSION_DECLARATIONS = [
  { session: "ZINN_SESSION_ID", thread: "ZINN_THREAD_ID" },
  { session: "CLAUDE_CODE_SESSION_ID", thread: null },
  { session: "CODEX_SESSION_ID", thread: "CODEX_THREAD_ID" },
  // OpenCode exports the executing session's ID, which is a subagent's own ID in its shell.
  { session: null, thread: "OPENCODE_SESSION_ID" },
] as const;

function readDeclaration(env: Env, variable: string | null): string | null {
  const value = variable === null ? undefined : env[variable]?.trim();
  return value == null || value.length === 0 ? null : value;
}

export function readExecutionIdentity(env: Env) {
  const ownClient = `zinn-cli/${packageJson.version}`;
  const declaredClient = readDeclaration(env, "ZINN_CLIENT");
  let sessionId: string | null = null;
  let threadId: string | null = null;

  for (const declaration of SESSION_DECLARATIONS) {
    const declaredSession = readDeclaration(env, declaration.session);
    const declaredThread = readDeclaration(env, declaration.thread);
    const hasDeclaration = declaredSession !== null || declaredThread !== null;

    if (hasDeclaration) {
      sessionId = declaredSession;
      threadId = declaredThread;
      break;
    }
  }

  return {
    sessionId,
    threadId,
    agent: readDeclaration(env, "ZINN_AGENT"),
    model: readDeclaration(env, "ZINN_MODEL"),
    effort: readDeclaration(env, "ZINN_EFFORT"),
    client: declaredClient === null ? ownClient : `${ownClient} ${declaredClient}`,
  };
}

/** Generic flags establish an unnamed agent only when no identifying marker follows. */
export function detectAgent(env: Env): Actor | null {
  let flagSource: string | null = null;

  for (const marker of AGENT_MARKERS) {
    for (const variable of marker.variables) {
      const value = readDeclaration(env, variable);
      if (value === null) {
        continue;
      }

      const isGenericFlag =
        marker.name === null && /^(?:\d+|true|false|yes|no|on|off)$/i.test(value);
      if (isGenericFlag) {
        flagSource ??= `env:${variable}`;
        continue;
      }

      return {
        name: marker.name ?? value,
        email: null,
        kind: "agent",
        source: `env:${variable}`,
        ...readExecutionIdentity(env),
      };
    }
  }

  if (flagSource !== null) {
    return {
      name: null,
      email: null,
      kind: "agent",
      source: flagSource,
      ...readExecutionIdentity(env),
    };
  }

  return null;
}

/** Reads both values in one git call. Like git, the last value set for a key wins. */
function readGitIdentity(env: Env) {
  const values = new Map<string, string>();

  try {
    const output = execFileSync(
      "git",
      ["config", "--null", "--get-regexp", "^user\\.(name|email)$"],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], env },
    );

    // Each entry is the key, a line break and the value. A key set without a value has no line break.
    for (const entry of output.split("\0")) {
      const [key = "", ...valueLines] = entry.split("\n");
      values.set(key, valueLines.join("\n").trim());
    }
  } catch {
    // git is missing, its configuration is unreadable or neither key is set
  }

  return { name: values.get("user.name") || null, email: values.get("user.email") || null };
}

/** Null when the user ID has no account, where Node throws, as in a container run under any user ID */
function readSystemUsername() {
  try {
    return userInfo().username.trim() || null;
  } catch {
    return null;
  }
}

/** Null when nothing in the environment, git or the system names anyone. */
export function resolveActor(env: Env, directory = process.cwd()): Actor | null {
  const identity = resolveIdentity(env);
  return identity === null ? null : { ...identity, directory };
}

function resolveIdentity(env: Env): Actor | null {
  const agent = detectAgent(env);
  if (agent != null) {
    return agent;
  }

  const identity = readExecutionIdentity(env);
  const gitIdentity = readGitIdentity(env);
  if (gitIdentity.name != null) {
    return {
      ...gitIdentity,
      kind: "human",
      source: "git-config",
      ...identity,
    };
  }

  const username = readSystemUsername();
  if (username === null) {
    return null;
  }

  return {
    name: username,
    email: null,
    kind: "human",
    source: "os-user",
    ...identity,
  };
}

/** `undefined` until the first lookup */
let actor: Actor | null | undefined;

/** The caller, or null when no name is found. For output that can do without one. */
export function findCurrentActor(): Actor | null {
  if (actor === undefined) {
    actor = resolveActor(process.env);
  }

  return actor;
}

export function currentActor(): Actor {
  const found = findCurrentActor();
  if (found === null) {
    throw new CliError(
      "No name found for the actor: no agent variable, git user.name or system username. Set git user.name, or set AI_AGENT if an agent runs this command.",
      "invalid_input",
      { field: ["name"] },
    );
  }

  return found;
}

/**
 * Reads the ID given to a filter with `@me` as the caller.
 * Refuses an agent without a session or thread, since its name alone could match its other sessions.
 */
export function parseActorFilter(
  value: string | undefined,
  flag: string,
): string | Actor | undefined {
  if (value !== "@me") {
    return value;
  }

  const caller = currentActor();
  const hasIdentity = caller.sessionId != null || caller.threadId != null;

  if (caller.kind === "agent" && !hasIdentity) {
    throw new CliError(
      `An agent needs a session or thread to use ${flag} @me. Set ZINN_SESSION_ID to the agent's session.`,
      "invalid_input",
      { argument: flag, field: ["sessionId"] },
    );
  }

  return caller;
}
