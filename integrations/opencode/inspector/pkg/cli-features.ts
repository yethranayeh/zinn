import { isRecord } from "./parse.ts";

/** The first capabilities command at `path`, or undefined when no command has that path. */
export function commandAtPath(
  capabilities: unknown,
  path: ReadonlyArray<string>,
): Record<string, unknown> | undefined {
  const commands =
    isRecord(capabilities) && Array.isArray(capabilities["commands"])
      ? capabilities["commands"]
      : [];
  for (const command of commands) {
    if (!isRecord(command) || !Array.isArray(command["path"])) {
      continue;
    }
    const candidate = command["path"];
    if (candidate.length !== path.length) {
      continue;
    }
    let matches = true;
    for (let index = 0; index < path.length; index += 1) {
      if (candidate[index] !== path[index]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return command;
    }
  }
  return undefined;
}

/**
 * Whether `zinn activity list --session` selects by session or thread ID alike, so one
 * read covers both. The CLI names the session value `id|@me` once it has that wider match.
 */
export function parseActivitySessionMatch(capabilities: unknown): boolean {
  const command = commandAtPath(capabilities, ["activity", "list"]);
  if (command === undefined) {
    return false;
  }
  const input = isRecord(command["input"]) ? command["input"] : undefined;
  const options = isRecord(input?.["options"]) ? input["options"] : undefined;
  const session = isRecord(options?.["session"]) ? options["session"] : undefined;
  const value = isRecord(session?.["value"]) ? session["value"] : undefined;
  return value?.["name"] === "id|@me";
}
