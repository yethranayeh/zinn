import type { PresentedReindex } from "../result-schemas.js";
import type { Command } from "../types.js";

import { jsonResult } from "../results.js";
import { reindex } from "@zinn-dev/core";

import { reportLockWait } from "../database.js";
import { generateCommandUsage, noInput } from "../input.js";
import { output, parseCommandArgs } from "../lib.js";

export const reindexCommand = {
  summary:
    "Rebuild the search index that `zinn task search` uses from the tasks and their comments, archived tasks included.",
  effects: { domain: "none", storage: "reindex", external: [] },
  confirmation: { kind: "none" },
  input: noInput,
  results: [jsonResult("Reindex")],
  run: (args) => {
    parseCommandArgs(args, noInput);

    const result: PresentedReindex = reindex.run({ onWait: reportLockWait });

    output(result, (r) => {
      const noun = r.taskCount === 1 ? "task" : "tasks";
      return `Rebuilt the search index from ${r.taskCount} ${noun}`;
    });
  },
  help: `${generateCommandUsage("reindex", noInput)}

Rebuild the search index that \`zinn task search\` uses from the tasks and their comments, archived tasks included.

Only the index changes, completely or not at all, so no backup is saved.
Fails, leaving the database as it is, when there is no database yet or when this Zinn cannot change it, such as a database with a newer schema version.`,
} satisfies Command;
