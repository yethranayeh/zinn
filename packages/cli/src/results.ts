import type { ResultSchemaName } from "./result-schemas.js";
import type { Command } from "./types.js";

import { parseArgs } from "node:util";
import { z } from "zod";

import { commandOptions, optionAliasEntries, parseArgsOptions } from "./input.js";
import { validateOrderForms } from "./lib.js";

export const resultSelectorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("always") }),
  z.strictObject({ kind: z.literal("booleanOption"), name: z.string(), value: z.boolean() }),
  z.strictObject({ kind: z.literal("booleanOptions"), values: z.record(z.string(), z.boolean()) }),
  z.strictObject({
    kind: z.literal("positionalCount"),
    name: z.string(),
    min: z.number().int().nonnegative(),
    max: z.number().int().nonnegative().nullable(),
  }),
]);
export const resultReferenceSchema = z.string().regex(/^#\/schemas\/definitions\/[^/]+$/);
export const commandResultSchema = z.strictObject({
  selector: resultSelectorSchema,
  schemaRef: resultReferenceSchema,
  /**
   * json is one document,
   * json-lines is one document per line written as each becomes available
   */
  mode: z.enum(["json", "json-lines"]),
  stream: z.literal("stdout"),
  exitCode: z.literal(0),
  /** The same document arrives on stdout with this exit code when it reports findings */
  findingsExitCode: z.literal(1).optional(),
});
export type ResultSelector = z.infer<typeof resultSelectorSchema>;
export type CommandResult = z.infer<typeof commandResultSchema> & {
  schemaRef: `#/schemas/definitions/${ResultSchemaName}`;
};

const RESULT_REFERENCE_PREFIX = "#/schemas/definitions/";

export function jsonResult(
  schema: ResultSchemaName,
  selector: ResultSelector = { kind: "always" },
  mode: CommandResult["mode"] = "json",
): CommandResult {
  return {
    selector,
    schemaRef: `${RESULT_REFERENCE_PREFIX}${schema}`,
    mode,
    stream: "stdout",
    exitCode: 0,
  };
}

export const taskDetailResults = [
  jsonResult("TaskDetail", { kind: "booleanOption", name: "history", value: false }),
  jsonResult("TaskDetailHistory", { kind: "booleanOption", name: "history", value: true }),
];
export const taskChangeResults = [
  jsonResult("TaskChange", { kind: "positionalCount", name: "task-key", min: 1, max: 1 }),
  jsonResult("TaskChanges", { kind: "positionalCount", name: "task-key", min: 2, max: null }),
];

/**
 * The result a command declares for these command words, or `undefined` when none matches,
 *  as with a missing task key, which the command itself refuses.
 */
export function selectResult(
  command: Pick<Command, "input" | "results">,
  args: Array<string>,
): CommandResult | undefined {
  const { forms } = command.input;
  const options = commandOptions(command.input);
  const { values, positionals } = parseArgs({
    args,
    options: parseArgsOptions(options),
    allowPositionals: true,
    strict: false,
  });
  const aliases = optionAliasEntries(options);
  const isSet = (name: string) =>
    values[name] === true ||
    aliases.some(([alias, aliasedName]) => aliasedName === name && values[alias] === true);

  const selected = command.results.filter(({ selector }) => {
    if (selector.kind === "always") {
      return true;
    }

    if (selector.kind === "booleanOption") {
      return isSet(selector.name) === selector.value;
    }

    if (selector.kind === "booleanOptions") {
      return Object.entries(selector.values).every(([name, value]) => isSet(name) === value);
    }

    const hasDirection = forms[0]!.positionals.some((input) => input.name === "direction");
    const form = hasDirection ? validateOrderForms(positionals, forms) : forms[0]!;
    const isDeclared = form.positionals.some((positional) => positional.name === selector.name);

    if (!isDeclared) {
      throw new Error(`Result selector names undeclared positional "${selector.name}"`);
    }

    // The counted positional is the form's one repeating positional.
    const count = positionals.length - (form.positionals.length - 1);
    return count >= selector.min && (selector.max === null || count <= selector.max);
  });

  if (selected.length > 1) {
    throw new Error("More than one declared result matches");
  }

  return selected[0];
}

/** The name of the result schema a declared result refers to */
export function resultSchemaName(result: CommandResult) {
  return result.schemaRef.slice(RESULT_REFERENCE_PREFIX.length) as ResultSchemaName;
}
