// The /zinn-task command: how its arguments read and what the model is given.

export const COMMAND_NAME = "zinn-task";
export const COMMAND_ALIASES = ["zt"] as const;
export const COMMAND_DESCRIPTION =
  "Load a Zinn task into the conversation, with an optional request";
export const COMMAND_ARGUMENT_HINT = "KEY [request]";

export const USAGE = "Usage: /zinn-task KEY [request]";

/** What the person sees in place of the task, which only the model reads. */
export function loadedLine(key: string, title: string, isSent = false): string {
  return `Loaded ${key}: ${title}. ${isSent ? "Your request is sent." : "The model reads it with your next message."}`;
}

export type CommandArgs = { key: string; request: string };

/** The first word is the key, the rest is the request. A request wrapped in one pair of matching quotes loses them. */
export function parseArgs(args: string): CommandArgs {
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(args.trim());
  if (match === null) {
    return { key: "", request: "" };
  }
  const request = (match[2] ?? "").trim();
  const isQuoted =
    request.length >= 2 && /^["']$/.test(request[0]!) && request.at(-1) === request[0];
  return { key: match[1]!, request: isQuoted ? request.slice(1, -1).trim() : request };
}

/** What the model reads: the CLI's JSON whole, then the person's request when there is one. */
export function taskContext(key: string, json: string, request: string): string {
  const task = `The Zinn task ${key}, as printed by zinn task view ${key} --json:\n\n${json}`;
  return request === "" ? task : `${task}\n\nThe person's request about this task: ${request}`;
}
