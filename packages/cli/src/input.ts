import { z } from "zod";

import { helpSpellings, versionSpellings } from "./entry-spellings.js";

export { helpSpellings, isHelpFlag, versionSpellings } from "./entry-spellings.js";

export const inputValueSchema = z.strictObject({
  kind: z.string(),
  name: z.string().optional(),
  choices: z.array(z.string()).readonly().optional(),
  caseInsensitive: z.boolean().optional(),
  pattern: z.string().optional(),
  description: z.string().optional(),
});
export const inputOptionSchema = z.strictObject({
  type: z.enum(["string", "boolean"]),
  aliases: z.array(z.string()).readonly().optional(),
  short: z.string().optional(),
  multiple: z.boolean().optional(),
  default: z.union([z.string(), z.boolean(), z.array(z.string()), z.array(z.boolean())]).optional(),
  required: z.boolean().optional(),
  value: inputValueSchema.optional(),
  description: z.string().optional(),
});
export const inputOptionsSchema = z.record(z.string(), inputOptionSchema);
const inputReferenceSchema = z.templateLiteral([
  z.enum(["option:", "positional:"]),
  z.string().min(1),
]);
const members = z.array(inputReferenceSchema).readonly();
const inputConstraintSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("exclusive"), members }),
  z.strictObject({
    kind: z.literal("requires"),
    input: inputReferenceSchema,
    requires: inputReferenceSchema,
  }),
  z.strictObject({ kind: z.literal("requiresAny"), input: inputReferenceSchema, members }),
  z.strictObject({ kind: z.literal("atLeastOne"), members }),
]);
const positionalInputSchema = z.strictObject({
  name: z.string(),
  min: z.union([z.literal(0), z.literal(1)]),
  max: z.literal(1).nullable(),
  value: inputValueSchema,
  optionAlias: z.string().optional(),
});
const inputFormSchema = z.strictObject({
  id: z.string(),
  positionals: z.array(positionalInputSchema).readonly(),
});
export const commandInputSchema = z.strictObject({
  options: inputOptionsSchema,
  forms: z.array(inputFormSchema).min(1).readonly(),
  constraints: z.array(inputConstraintSchema).readonly(),
  notes: z.array(z.string()).readonly().optional(),
});

export type InputValue = z.infer<typeof inputValueSchema>;
export type InputOption = z.infer<typeof inputOptionSchema>;
export type InputOptions = z.infer<typeof inputOptionsSchema>;
export type PositionalInput = z.infer<typeof positionalInputSchema>;
export type InputForm = z.infer<typeof inputFormSchema>;
export type InputReference = z.infer<typeof inputReferenceSchema>;
export type InputConstraint = z.infer<typeof inputConstraintSchema>;
export type CommandInput = z.infer<typeof commandInputSchema>;

/** A final optional positional can also be supplied by a long option. */
export function getPositionalOptionAlias(input: CommandInput) {
  const positional = input.forms.length === 1 ? input.forms[0]!.positionals.at(-1) : undefined;
  return positional?.optionAlias === undefined
    ? undefined
    : { name: positional.optionAlias, positional };
}

/** Include alternative positional spellings when tokenizing command options. */
export function commandOptions(input: CommandInput): InputOptions {
  const alias = getPositionalOptionAlias(input);
  if (alias === undefined) {
    return input.options;
  }

  return { ...input.options, [alias.name]: { type: "string", value: alias.positional.value } };
}

export function optionAliasEntries(options: InputOptions) {
  return Object.entries(options).flatMap(([name, option]) =>
    (option.aliases ?? []).map((alias) => [alias, name] as const),
  );
}

/** Lets `parseArgs` recognize and tokenize the spelling the caller used */
export function parseArgsOptions(options: InputOptions, aliases = optionAliasEntries(options)) {
  if (aliases.length === 0) {
    return options;
  }

  return {
    ...options,
    ...Object.fromEntries(
      aliases.map(([alias, name]) => {
        const { type, multiple } = options[name]!;
        // Node's parseArgs rejects a multiple key that is present but not a boolean.
        return [alias, multiple === undefined ? { type } : { type, multiple }];
      }),
    ),
  };
}

export const taskKeyPositional = {
  name: "task-key",
  min: 1,
  max: 1,
  value: { kind: "task-key" },
} as const satisfies PositionalInput;

export const noInput = {
  options: {},
  forms: [{ id: "default", positionals: [] }],
  constraints: [],
} as const satisfies CommandInput;

export const archiveConstraint = {
  kind: "exclusive",
  members: ["option:archived", "option:all"],
} as const satisfies InputConstraint;

export const routerOptionNames = { json: "json", plain: "plain", fields: "fields" } as const;
export const routerOptions = {
  [routerOptionNames.json]: { type: "boolean" },
  [routerOptionNames.plain]: { type: "boolean" },
  [routerOptionNames.fields]: {
    type: "string",
    value: {
      kind: "result-fields",
      name: "names",
      description: "Comma-separated top-level keys of the JSON result.",
    },
  },
} as const satisfies InputOptions;
export const OPTION_SEPARATOR = "--";

type RouterOptionName = keyof typeof routerOptions;

function routerOptionType(name: string) {
  return Object.hasOwn(routerOptions, name)
    ? routerOptions[name as RouterOptionName].type
    : undefined;
}

/**
 * A word the router matches before `--` for any command:
 *  either a router option's exact name or `option=value`.
 */
export function isRouterFlag(flag: string) {
  if (!flag.startsWith("--")) {
    return false;
  }

  const equalsIndex = flag.indexOf("=");
  if (equalsIndex === -1) {
    return routerOptionType(flag.slice(2)) !== undefined;
  }

  return routerOptionType(flag.slice(2, equalsIndex)) === "string";
}

/** Whether a router option word takes the next word as its value, as `--fields key,title` does */
function takesNextWord(word: string) {
  return routerOptionType(word.slice(2)) === "string";
}

/**
 * Sorts words into the router's options, each with its value, and the rest.
 * Words from the first `--` on are never router options. A router option that takes a value takes
 *  the next word before `--`, whatever it looks like, so the router's parser can reject one that is an option.
 */
export function splitRouterWords(words: Array<string>) {
  const { optionWords } = splitAtOptionSeparator(words);
  const routerIndexes = new Set<number>();
  const valueIndexes = new Set<number>();

  for (let index = 0; index < optionWords.length; index++) {
    const word = optionWords[index]!;
    if (!isRouterFlag(word)) {
      continue;
    }

    routerIndexes.add(index);
    const hasValueWord = takesNextWord(word) && index + 1 < optionWords.length;
    if (hasValueWord) {
      index++;
      routerIndexes.add(index);
      valueIndexes.add(index);
    }
  }

  return {
    routerWords: words.filter((_, index) => routerIndexes.has(index)),
    /** The router options themselves, without the values they took */
    routerFlags: words.filter((_, index) => routerIndexes.has(index) && !valueIndexes.has(index)),
    otherWords: words.filter((_, index) => !routerIndexes.has(index)),
    isRouterWord: (index: number) => routerIndexes.has(index),
  };
}

/** The words before the first `--`, and the rest starting with that `--` */
export function splitAtOptionSeparator(words: Array<string>) {
  const separatorIndex = words.indexOf(OPTION_SEPARATOR);

  return separatorIndex === -1
    ? { optionWords: words, passthroughWords: [] }
    : {
        optionWords: words.slice(0, separatorIndex),
        passthroughWords: words.slice(separatorIndex),
      };
}

export const invocation = {
  routerOptions,
  routerOptionPlacement: "exact-tokens-anywhere-before-separator",
  optionSeparator: OPTION_SEPARATOR,
  literalOptionValue: "equals",
  singularOptions: "reject-repetition",
  jsonFailure: "one-stderr-document-with-buffered-diagnostics",
  jsonSuccessDiagnostics: "text-on-stderr-at-completion",
  canonicalArgv: [
    "command-path",
    "options-with-equals-values",
    "--json",
    "separator-if-positionals",
    "positionals",
  ],
  fieldSelection: {
    option: routerOptionNames.fields,
    requires: routerOptionNames.json,
    value: "comma-separated-names-each-repeated-name-once",
    keys: "top-level-properties-of-each-result-object-array-item-or-json-lines-document",
    order: "schema",
    nullResult: "null",
    unknownName: "invalid_input",
    unsupportedResult: "invalid_input",
    canonicalArgv: "after-json-option-with-equals-value",
    validation:
      "selected-schema-with-properties-and-required-limited-to-picked-names-keeping-array-and-nullable-structure",
  },
  version: { spellings: versionSpellings, placement: "sole-argument", stdout: "text", exitCode: 0 },
  help: {
    spellings: helpSpellings,
    stdout: "text",
    exitCode: 0,
    precedence: "root-first-token-otherwise-router-prefix-before-help",
    scansRouterOptionsFirst: true,
  },
} as const;

/** Formats the same positional facts used by validation */
export function positionalWords(form: InputForm): Array<string> {
  return form.positionals.map(({ name, min, max, value }) => {
    const word = value.choices === undefined ? `<${name}>` : `{${value.choices.join("|")}}`;
    const repeatedWord = max === null ? `${word}...` : word;
    return min === 0 ? `[${repeatedWord}]` : repeatedWord;
  });
}

/** Validates structure without tripping on empty strings */
export function violatesConstraint(
  constraint: InputConstraint,
  inputs: Partial<Record<InputReference, unknown>>,
): boolean {
  const supplied = (reference: InputReference) =>
    inputs[reference] !== undefined && inputs[reference] !== false;

  switch (constraint.kind) {
    case "exclusive":
      return constraint.members.filter(supplied).length > 1;
    case "requires":
      return supplied(constraint.input) && !supplied(constraint.requires);
    case "requiresAny":
      return supplied(constraint.input) && !constraint.members.some(supplied);
    case "atLeastOne":
      return !constraint.members.some(supplied);
  }
}

export function getOptionInputs(values: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [`option:${name}`, value]),
  ) as Partial<Record<InputReference, unknown>>;
}

/** Generates syntax without the explanatory help stuff */
export function generateInputUsage(input: CommandInput): Array<string> {
  const options = Object.entries(input.options).map(([name, option]) => {
    const value = option.value;
    const valueWord =
      value?.name === undefined && value?.choices !== undefined
        ? `{${value.choices.join("|")}}`
        : `<${value?.name ?? "text"}>`;
    const flag = `--${name}${option.type === "string" ? ` ${valueWord}` : ""}`;

    return {
      reference: `option:${name}`,
      word: `${option.required ? flag : `[${flag}]`}${option.multiple ? "..." : ""}`,
    };
  });

  /**
   * Exclusive inputs that also need one of them are a required choice: (a|b) instead of [a|b],
   *  like how it is in git's synopsis notation.
   * {a|b} stays reserved for a choice of literal words.
   */
  const isRequiredChoice = (members: ReadonlyArray<InputReference>) =>
    input.constraints.some(
      (constraint) =>
        constraint.kind === "atLeastOne" &&
        constraint.members.length === members.length &&
        constraint.members.every((member) => members.includes(member)),
    );
  const choice = (alternatives: ReadonlyArray<string>, isRequired: boolean) =>
    isRequired ? `(${alternatives.join("|")})` : `[${alternatives.join("|")}]`;

  return input.forms.flatMap((form) => {
    const words = new Map([
      ...form.positionals.map(
        (positional, index) =>
          [`positional:${positional.name}`, positionalWords(form)[index]!] as const,
      ),
      ...options.map(({ reference, word }) => [reference, word] as const),
    ]);

    // Text modifiers share one syntax group with the text sources they change
    const textRequirement = input.constraints.find(
      (constraint) => constraint.kind === "requiresAny" && constraint.input === "option:append",
    );

    if (textRequirement?.kind === "requiresAny") {
      const sources = textRequirement.members;
      const sourceSyntax = sources.map((reference) => {
        const name = reference.slice("option:".length);
        return `--${name} <${input.options[name]!.value?.name ?? "text"}>`;
      });
      const isRequired = isRequiredChoice(sources);
      const source = sourceSyntax.length === 1 ? sourceSyntax[0]! : choice(sourceSyntax, true);
      const replacing = words.get("option:replacing")!.slice(1, -1);
      const group = `${source} [--append|${replacing} ${words.get("option:all")}]`;

      words.set(sources[0]!, isRequired ? group : `[${group}]`);

      // The words written inside the first source's group
      const foldedReferences = [
        ...sources.slice(1),
        "option:append",
        "option:replacing",
        "option:all",
      ];

      for (const reference of foldedReferences) {
        words.delete(reference);
      }
    }

    const exclusiveGroups = input.constraints
      .filter((constraint) => constraint.kind === "exclusive")
      .map((constraint) => constraint.members)
      .filter((members) => members.every((member) => words.has(member)));

    function renderChoices(remaining: Map<string, string>): Array<string> {
      const groups = exclusiveGroups
        .map((members) => members.filter((member) => remaining.has(member)))
        .filter((members) => members.length > 1);
      const overlappingMember = groups
        .flat()
        .find((member) => groups.filter((members) => members.includes(member)).length > 1);

      // Separate usage lines preserve combinations allowed by overlapping exclusions.
      if (overlappingMember !== undefined) {
        const withoutMember = new Map(remaining);
        withoutMember.delete(overlappingMember);

        const withMember = new Map(remaining);
        withMember.set(overlappingMember, remaining.get(overlappingMember)!.slice(1, -1));

        for (const members of groups.filter((members) => members.includes(overlappingMember))) {
          for (const member of members) {
            if (member !== overlappingMember) {
              withMember.delete(member);
            }
          }
        }
        return [...renderChoices(withoutMember), ...renderChoices(withMember)];
      }

      for (const members of groups) {
        const alternatives = members.map((member) => remaining.get(member)!.slice(1, -1));
        remaining.set(members[0]!, choice(alternatives, isRequiredChoice(members)));
        for (const member of members.slice(1)) {
          remaining.delete(member);
        }
      }
      return [[...remaining.values()].join(" ")];
    }

    return renderChoices(words);
  });
}

export const usageLabel = "Usage: ";
export function generateCommandUsage(path: string, input: CommandInput): string {
  return generateInputUsage(input)
    .map(
      (syntax, index) =>
        `${index === 0 ? usageLabel : " ".repeat(usageLabel.length)}zinn ${path}${
          syntax === "" ? "" : ` ${syntax}`
        }`,
    )
    .join("\n");
}
