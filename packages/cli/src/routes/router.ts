import type { CommandInput } from "../input.js";
import type { Command, FlagCorrection, ParsedRoute, RouteDef } from "../types.js";

import { parseArgs } from "node:util";

import { quotedColumnHint } from "../column-hint.js";
import { classifyFailure, CliError } from "../errors.js";
import {
  commandOptions,
  getPositionalOptionAlias,
  routerOptions,
  helpSpellings,
  versionSpellings,
  usageLabel,
  isHelpFlag,
  OPTION_SEPARATOR,
  optionAliasEntries,
  parseArgsOptions,
  routerOptionNames,
  splitAtOptionSeparator,
  splitRouterWords,
} from "../input.js";
import {
  boundParserMessage,
  dashValueHelp,
  diagnostic,
  failureMessage,
  finishRun,
  getOutputMode,
  isDebugOutputEnabled,
  isParseArgsError,
  parseArgsFailure,
  prepareOutput,
  quit,
  renameFlag,
  renderFailure,
  setFieldSelection,
  UsageError,
  validateUniqueOptions,
} from "../lib.js";
import { formatOverview } from "../overview.js";
import { formatCell } from "../presentation/row-layout.js";
import { resultSchemaName, selectResult } from "../results.js";
import { noteMatchedRun, noteParseArgsThrew, noteUnmatchedRun } from "../telemetry.js";
import { getCommandAliases } from "./aliases.js";

function getIsRunnable(obj: any): obj is Command {
  return Object.hasOwn(obj, "run");
}

/** Reads router options that can appear once, like singular command options. */
function readRouterOptions(rawArgs: Array<string>, route: Array<string>) {
  const { routerWords, isRouterWord } = splitRouterWords(rawArgs);
  rejectReservedFieldValues(routerWords);

  try {
    const { tokens, values } = parseArgs({
      args: routerWords,
      options: routerOptions,
      strict: true,
      tokens: true,
    });
    validateUniqueOptions(tokens, routerOptions);
    return values;
  } catch (error) {
    if (isParseArgsError(error)) {
      noteParseArgsThrew();
    }
    throw (
      parseArgsFailure(error, rawArgs, () => undefined, route, routerOptions, isRouterWord) ?? error
    );
  }
}

/** Words that keep their literal meaning and are never treated as a `--fields` list, whether joined or separate */
const RESERVED_FIELD_VALUES = ["--help", `--${routerOptionNames.json}`, OPTION_SEPARATOR];
const FIELDS_FLAG = `--${routerOptionNames.fields}`;

function rejectReservedFieldValues(routerWords: Array<string>) {
  for (const [index, word] of routerWords.entries()) {
    let value: string | undefined;
    if (word.startsWith(`${FIELDS_FLAG}=`)) {
      value = word.slice(FIELDS_FLAG.length + 1);
    } else if (word === FIELDS_FLAG) {
      value = routerWords[index + 1];
    }

    if (value !== undefined && RESERVED_FIELD_VALUES.includes(value)) {
      quit(
        `--fields needs a comma-separated list of key names, such as --fields key,title, not "${value}"`,
        undefined,
        { argument: FIELDS_FLAG },
      );
    }
  }
}

/** Whether args set `--fields` in either spelling before `--` */
function hasFieldsOption(rawArgs: Array<string>) {
  return splitRouterWords(rawArgs).routerFlags.some(
    (word) => word === FIELDS_FLAG || word.startsWith(`${FIELDS_FLAG}=`),
  );
}

/** Checks `--fields` against the fields selected by these command args before running the command */
async function resolveFieldSelection(
  match: ParsedRoute,
  commandArgs: Array<string>,
  value: string,
) {
  const details = { argument: "--fields" };
  if (getOutputMode() !== "json") {
    quit("--fields picks keys of the JSON result and needs --json", undefined, details);
  }

  const requested = new Set(value.split(","));
  if (requested.has("")) {
    quit(
      "--fields needs a comma-separated list of key names, such as --fields key,title",
      undefined,
      details,
    );
  }

  let result: ReturnType<typeof selectResult>;
  try {
    result = selectResult(match, commandArgs);
  } catch (error) {
    // The command rejects these words itself, along with its usage lines.
    if (error instanceof UsageError) {
      return;
    }
    throw error;
  }

  // Words that select no result are refused by the command itself, which then prints nothing.
  if (result === undefined) {
    return;
  }

  const { resultFieldNames } = await import("../result-schemas.js");
  const validNames = resultFieldNames(resultSchemaName(result));
  if (validNames === undefined) {
    quit(
      `The JSON result of zinn ${match.command} has no keys to pick with --fields`,
      undefined,
      details,
    );
  }

  const unknownNames = [...requested].filter((name) => !validNames.includes(name));
  if (unknownNames.length > 0) {
    const quotedNames = unknownNames.map((name) => `"${name}"`).join(", ");
    const reason = `Unknown ${unknownNames.length === 1 ? "field" : "fields"} ${quotedNames} for zinn ${match.command}.`;
    const guidance = `Valid fields: ${validNames.join(", ")}`;
    quit(boundParserMessage(`${reason} ${guidance}`, { reason, guidance }), undefined, {
      ...details,
      reason: "unknown_field",
      validFields: validNames,
    });
  }

  setFieldSelection({ names: validNames.filter((name) => requested.has(name)), value });
}

/** The usage lines that open a command's help, up to its first blank line. */
function getUsage(help: string) {
  return help.split("\n\n")[0]!;
}

function getCommandHelp(help: string, aliases: Array<Array<string>>, input: CommandInput) {
  const aliasLines = [];
  if (aliases.length > 0) {
    aliasLines.push(`Alias: ${aliases.map((path) => `zinn ${path.join(" ")}`).join(", ")}`);
  }
  const optionAliases = optionAliasEntries(input.options);
  if (optionAliases.length > 0) {
    const spellings = optionAliases.map(([alias, name]) => `--${alias} for --${name}`);
    aliasLines.push(`Option aliases: ${spellings.join(", ")}`);
  }
  const positionalAlias = getPositionalOptionAlias(input);
  if (positionalAlias !== undefined) {
    const { name, positional } = positionalAlias;
    aliasLines.push(`Argument alias: --${name} <${positional.name}> for <${positional.name}>`);
  }
  if (aliasLines.length === 0) {
    return help;
  }

  const [usage, ...details] = help.split("\n\n");
  return [usage, aliasLines.join("\n"), ...details].join("\n\n");
}

function toCommand(args: Array<string>) {
  return args.join(" ");
}

// Namespace help describes each command. Root help groups sibling names into choices.
function formatCommands(parsedRoutes: Array<ParsedRoute>, prefix: string) {
  const isRootHelp = prefix === "";
  if (!isRootHelp) {
    const commands = parsedRoutes
      .filter(({ command }) => command.startsWith(prefix))
      .map(({ command, summary }) => ({ name: command.slice(prefix.length), summary }));
    const nameWidth = Math.max(0, ...commands.map(({ name }) => name.length));

    return commands
      .map(({ name, summary }) => `  ${formatCell({ text: name }, nameWidth)}  ${summary}`)
      .join("\n");
  }

  const siblingsByParent = new Map<string, Array<string>>();
  for (const { command } of parsedRoutes) {
    if (!command.startsWith(prefix)) {
      continue;
    }

    const words = command.slice(prefix.length).split(" ");
    const parent = toCommand(words.slice(0, -1));
    siblingsByParent.set(parent, [...(siblingsByParent.get(parent) ?? []), words.at(-1)!]);
  }

  return [...siblingsByParent]
    .flatMap(([parent, siblings]) => {
      const isTopLevel = isRootHelp && parent === "";
      if (isTopLevel) {
        return siblings.map((command) => `  ${command}`);
      }

      const commands = siblings.length === 1 ? siblings[0] : `{${siblings.join("|")}}`;
      return [`  ${parent === "" ? "" : `${parent} `}${commands}`];
    })
    .join("\n");
}

function getRootHelp(parsedRoutes: Array<ParsedRoute>) {
  // TODO: maybe "brand" text that is exported and used here for title and desc
  return `ZINN - Task management for coding agents.

${usageLabel}zinn <command>

Options:
  ${helpSpellings.join(", ")}  Show help
  ${versionSpellings.join(", ")}  Show version
  --json      Print command output as JSON
  --plain     Print text as if piped, without color
  --fields <names>  With --json, print only these top-level keys, comma-separated

Commands:
${formatCommands(parsedRoutes, "")}

What Zinn can do:
${formatOverview()}

Run zinn <namespace> --help or zinn <command> --help for more information.
--help shows help for the command words before it and runs nothing. The rest of the line is ignored.
-- ends the options; every word after it is positional, even if it starts with a dash.
${dashValueHelp("--description")}`;
}

function getNamespaceHelp(parsedRoutes: Array<ParsedRoute>, namespace: string) {
  const commands = formatCommands(parsedRoutes, `${namespace} `);

  if (commands === "") {
    return null;
  }

  return `${usageLabel}zinn ${namespace} <command>\n\nCommands:\n${commands}`;
}

// The longest leading run of words that names a namespace, or the root namespace "" when none does.
function findNearestNamespace(parsedRoutes: Array<ParsedRoute>, words: Array<string>) {
  for (let endIndex = words.length; endIndex > 0; endIndex--) {
    const namespace = toCommand(words.slice(0, endIndex));
    const help = getNamespaceHelp(parsedRoutes, namespace);

    if (help != null) {
      return { namespace, wordCount: endIndex, help };
    }
  }

  return { namespace: "", wordCount: 0, help: getRootHelp(parsedRoutes) };
}

// Prints help for a namespace when asked, or exits with an error for a missing or unknown command in it.
function routeToNamespace(
  parsedRoutes: Array<ParsedRoute>,
  words: Array<string>,
  isHelpRequest: boolean,
  rawArgs: Array<string>,
) {
  const { namespace, wordCount, help } = findNearestNamespace(parsedRoutes, words);
  const unknownWord = words[wordCount];
  const commandName = namespace === "" ? "zinn" : `zinn ${namespace}`;

  noteUnmatchedRun({
    namespace,
    help: isHelpRequest,
    ...(unknownWord == null ? {} : { unmatchedWord: unknownWord }),
  });

  // Malformed `--fields` reports first on lines without help, while other lines keep their namespace errors.
  if (!isHelpRequest && hasFieldsOption(rawArgs)) {
    readRouterOptions(rawArgs, namespace === "" ? [] : namespace.split(" "));
  }

  if (unknownWord == null && isHelpRequest) {
    console.info(help);
    return;
  }

  if (unknownWord == null) {
    quit(`Missing a command for "${commandName}"`, help, {
      argument: "command",
      reason: "missing_command",
    });
  }

  const reason = `Unrecognized command "${unknownWord}" for "${commandName}"`;

  if (isHelpRequest) {
    quit(boundParserMessage(reason), help, { argument: "command", reason: "unknown_command" });
  }

  const guidance = `Run \`${commandName} --help\` for a list of available commands`;
  throw new CliError(
    boundParserMessage(`${reason}. ${guidance}`, { reason, guidance }),
    "invalid_input",
    { argument: "command", reason: "unknown_command" },
    undefined,
    namespace === "" ? [] : namespace.split(" "),
  );
}

/** Resolves the longest canonical or alias command prefix. */
function findCommand(parsedRoutes: Array<ParsedRoute>, args: Array<string>) {
  for (let endIndex = args.length; endIndex >= 0; endIndex--) {
    const command = toCommand(args.slice(0, endIndex));
    const match = parsedRoutes.find(
      (route) =>
        route.command === command || route.aliases.some((path) => toCommand(path) === command),
    );

    if (match !== undefined) {
      return { match, nestingLevel: endIndex };
    }
  }

  return undefined;
}

export function parseRoutes(routesDef: RouteDef, prefix?: string) {
  const routeDefinitions: Array<ParsedRoute> = [];
  if (isDebugOutputEnabled()) {
    diagnostic(`::router.parseRoutes[${prefix ?? ""}] ${Object.keys(routesDef).join(" ")}`);
  }

  for (const key of Object.keys(routesDef)) {
    const definition = routesDef[key as keyof typeof routesDef]!;

    const isRunnable = getIsRunnable(definition);
    const combinedRoute = prefix ? `${prefix} ${key}` : key;
    if (isRunnable) {
      const aliases = getCommandAliases(combinedRoute);
      routeDefinitions.push({
        ...definition,
        command: combinedRoute,
        aliases,
        help: getCommandHelp(definition.help, aliases, definition.input),
      });
    } else {
      const result = parseRoutes(definition, combinedRoute);
      routeDefinitions.push(...result);
    }
  }

  return routeDefinitions;
}

function correctGuessedFlag(
  match: ParsedRoute,
  flag: string,
  args: Array<string>,
): FlagCorrection | undefined {
  const selectsTaskColumn = match.command.startsWith("task ") && "column" in match.input.options;

  if (flag === "--status" && selectsTaskColumn) {
    return {
      args: [
        ...match.command.split(" "),
        ...renameFlag(args, parseArgsOptions(commandOptions(match.input)), "status", "column"),
      ],
      guidance: "Use --column instead.",
    };
  }

  return match.guessedFlags?.[flag]?.(args);
}

function explainLabelListFailure(command: string, failure: CliError) {
  if (command !== "label list") {
    return failure;
  }

  const isUnexpectedArgument = failure.details?.reason === "unexpected_argument";
  const isProjectOption =
    failure.details?.reason === "unknown_option" && failure.details.argument === "--project";

  if (isUnexpectedArgument || isProjectOption) {
    const reason = `${failure.message}.`;
    const guidance = "Labels are shared by all projects.";
    failure.message = boundParserMessage(`${reason} ${guidance}`, { reason, guidance });
  }

  return failure;
}

async function route(
  parsedRoutes: Array<ParsedRoute>,
  rawArgs: Array<string>,
  beforeRun?: (command: ParsedRoute) => void | Promise<void>,
) {
  prepareOutput(rawArgs);
  setFieldSelection(undefined);
  // Anything after "--" belongs to the command
  const { optionWords: routableArgs, passthroughWords: passthroughArgs } =
    splitAtOptionSeparator(rawArgs);
  // Indexes before `--` are the same in both lists, and no word after it is a router word.
  const { otherWords: filteredRoutableArgs, isRouterWord } = splitRouterWords(routableArgs);

  // A help flag asks for help with the command words before it, so nothing after it is read.
  const helpFlagIndex = filteredRoutableArgs.findIndex(isHelpFlag);
  const isHelpRequest = helpFlagIndex !== -1;
  const args = isHelpRequest
    ? filteredRoutableArgs.slice(0, helpFlagIndex)
    : [...filteredRoutableArgs, ...passthroughArgs];

  const { match, nestingLevel } = findCommand(parsedRoutes, args) ?? {
    match: null,
    nestingLevel: 0,
  };

  if (isDebugOutputEnabled()) {
    diagnostic(`::router.route ${match?.command ?? "namespace"}`);
  }

  if (match == null) {
    routeToNamespace(parsedRoutes, args, isHelpRequest, rawArgs);
    return;
  }

  const commandArgs = args.slice(nestingLevel);
  noteMatchedRun({
    match,
    typedRoute: toCommand(args.slice(0, nestingLevel)),
    commandArgs,
    help: isHelpRequest,
  });

  if (isHelpRequest) {
    console.info(match.help);
    return;
  }

  const routerValues = readRouterOptions(rawArgs, match.command.split(" "));
  if (routerValues.fields !== undefined) {
    await resolveFieldSelection(match, commandArgs, routerValues.fields);
  }

  try {
    await beforeRun?.(match);
    await match.run(commandArgs);
  } catch (err: any) {
    if (isParseArgsError(err)) {
      noteParseArgsThrew();
    }

    if (err instanceof UsageError) {
      err.help = getUsage(match.help);
    }

    const columnHint = quotedColumnHint(err, match, rawArgs, nestingLevel);
    if (columnHint !== undefined) {
      const failure = classifyFailure(err);
      const reason = failureMessage(err, "Command failed");

      throw new CliError(
        boundParserMessage(`${reason}. Did you mean: ${columnHint}`, {
          reason,
          guidance:
            "Quote each column name containing spaces. Full command omitted because it is long.",
        }),
        failure.code,
        { ...failure.details, reason: "unquoted_column" },
        failure.help ?? getUsage(match.help),
        match.command.split(" "),
      );
    }

    if (err instanceof UsageError) {
      throw explainLabelListFailure(match.command, err);
    }

    if (match.command === "task search") {
      const failure = classifyFailure(err);
      const isMissingProject =
        failure.code === "not_found" && failure.details?.entity === "project";

      if (isMissingProject) {
        throw new CliError(
          failureMessage(err, "Search failed"),
          failure.code,
          failure.details,
          getUsage(match.help),
          failure.suggestedRoute,
        );
      }
    }

    const suggestFor = (flag: string) => {
      const suggestion = correctGuessedFlag(match, flag, commandArgs);
      if (suggestion === undefined) {
        return undefined;
      }

      const target = findCommand(parsedRoutes, suggestion.args);

      return target === undefined
        ? undefined
        : { ...suggestion, route: target.match.command.split(" ") };
    };

    if (isParseArgsError(err)) {
      const parserFailure = parseArgsFailure(
        err,
        rawArgs,
        suggestFor,
        match.command.split(" "),
        parseArgsOptions(commandOptions(match.input)),
        (index) => !isRouterWord(index),
      )!;
      parserFailure.help = getUsage(match.help);
      throw explainLabelListFailure(match.command, parserFailure);
    }

    throw err;
  }
}

export function createRouter(
  routesDef: RouteDef | Array<ParsedRoute>,
  beforeRun?: (command: ParsedRoute) => void | Promise<void>,
) {
  const parsedRoutes = Array.isArray(routesDef) ? routesDef : parseRoutes(routesDef);

  return {
    route: async (args: Array<string>) => {
      try {
        await route(parsedRoutes, args, beforeRun);
        finishRun();
      } catch (error) {
        renderFailure(error);
      }
    },
    help: getRootHelp(parsedRoutes),
  };
}
