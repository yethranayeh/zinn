// A move or an archive in the pane is made by the person, not by an agent. Claude Code passes the variables that
// name an agent to its children, so these writes blank them. The CLI reads a blank variable as unset and falls
// back to the person's git name. The session variables and ZINN_CLIENT stay. Pure.

/** Every variable the CLI detects an agent by (packages/cli/src/actor.ts), then the ones that describe an agent. */
const AGENT_VARIABLES = [
  "AI_AGENT",
  "AGENT",
  "CLAUDECODE",
  "CODEX_THREAD_ID",
  "CODEX_SANDBOX",
  "OPENCODE",
  "GEMINI_CLI",
  "CLINE_ACTIVE",
  "CURSOR_AGENT",
  "COPILOT_AGENT_SESSION_ID",
  "CRUSH",
  "ZINN_AGENT",
  "ZINN_MODEL",
  "ZINN_EFFORT",
] as const;

export const PERSON_ENV: Record<string, string> = Object.fromEntries(
  AGENT_VARIABLES.map((name) => [name, ""]),
);
