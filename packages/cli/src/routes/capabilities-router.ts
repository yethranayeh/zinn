import type { Command } from "../types.js";

import { generateCommandUsage, noInput } from "../input.js";
import { getOutputMode, output, parseCommandArgs } from "../lib.js";
import { formatCapabilities } from "../presentation/capabilities-presentation.js";
import { jsonResult } from "../results.js";

export const capabilitiesCommand = {
  summary: "Describe the installed CLI commands, inputs, results and errors.",
  effects: { domain: "none", storage: "none", external: [] },
  confirmation: { kind: "none" },
  input: noInput,
  results: [jsonResult("Capabilities")],
  run: async (args) => {
    parseCommandArgs(args, noInput);

    const { generateCapabilities, getCapabilitySummary } = await import("../capabilities.js");
    if (getOutputMode() === "json") {
      output(generateCapabilities(), () => formatCapabilities(getCapabilitySummary()));
    } else {
      output(getCapabilitySummary(), formatCapabilities);
    }
  },
  help: `${generateCommandUsage("capabilities", noInput)}

Describe the installed CLI commands, inputs, results and errors.

Experimental. Use --json for the full contract, including reusable JSON Schemas.
Discovery works without reading settings or opening storage.`,
} satisfies Command;
