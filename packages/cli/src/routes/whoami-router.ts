import type { Command } from "../types.js";

import { currentActor } from "../actor.js";
import { generateCommandUsage, noInput } from "../input.js";
import { output, parseCommandArgs } from "../lib.js";
import { formatActor, presentActor } from "../presentation/activity-presentation.js";
import { jsonResult } from "../results.js";

export const whoamiCommand = {
  summary: "Show the actor a change would record in the current environment and folder.",
  effects: { domain: "none", storage: "none", external: [] },
  confirmation: { kind: "none" },
  input: noInput,
  results: [jsonResult("Actor")],
  run: (args) => {
    parseCommandArgs(args, noInput);
    output(presentActor(currentActor()), formatActor);
  },
  help: `${generateCommandUsage("whoami", noInput)}

Show the actor a change would record in the current environment and folder.
Includes name, email, kind, source, session, thread, agent, model, effort and client.
Git identity is read from the current folder.

Filters that take a session or thread ID accept @me for this actor,
  as in zinn activity list --session @me
  and zinn task list --claimed-by @me

Works without reading settings or opening storage.
Use --json for the actor_* fields carried by activity records.`,
} satisfies Command;
