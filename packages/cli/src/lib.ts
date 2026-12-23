import type { ErrorCode, ErrorDetails } from "./errors.js";
import type { CommandInput, InputForm, InputOptions, InputOption } from "./input.js";
import type { FlagCorrection } from "./types.js";
import type { ParseArgsOptionsConfig } from "node:util";

import {
  assertWritable,
  DatabaseChangeAppliedError,
  getFailedUpgradeBackupPath,
  parseTaskKey,
  InputValidationError,
} from "@zinn-dev/core";
import { once } from "node:events";
import { basename } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { z } from "zod";

import { CliError, classifyFailure, recoveryHint } from "./errors.js";
import { writeFailureLog } from "./failure-log.js";
import {
  commandOptions,
  getPositionalOptionAlias,
  optionAliasEntries,
  OPTION_SEPARATOR,
  parseArgsOptions,
  positionalWords,
  routerOptionNames,
  splitAtOptionSeparator,
  splitRouterWords,
} from "./input.js";
import { isPlainOutputEnabled, setPlainOutput } from "./presentation/color.js";
import { formatParserReasonPreview } from "./presentation/description-presentation.js";
import { noteCommittedUpgrade, writeRunRecord } from "./telemetry.js";

type ParsedTokens = NonNullable<ReturnType<typeof parseArgs>["tokens"]>;
/** What strict parseArgs with tokens returns for these options */
type ParsedCommandArgs<Options extends ParseArgsOptionsConfig> = ReturnType<
  typeof parseArgs<{
    args: Array<string>;
    options: Options;
    allowPositionals: true;
    strict: true;
    tokens: true;
  }>
>;
type OutputMode = "text" | "json";
/** Field keys picked by `--fields` in schema order, plus the raw value passed by the caller. */
type FieldSelection = { names: Array<string>; value: string };

let outputMode: OutputMode = "text";
let fieldSelection: FieldSelection | undefined;
const diagnostics: Array<string> = [];
/** Every notice of this run in order, kept for the failure log */
const runNotices: Array<string> = [];
/** Failures that write a log, because the error alone does not say what went wrong */
const LOGGED_ERROR_CODES: ReadonlyArray<ErrorCode> = ["storage", "internal"];
const MAX_PARSER_MESSAGE_LENGTH = 1024;
/** What shells report for a command ended by SIGINT: 128 plus the signal number */
const INTERRUPTED_EXIT_CODE = 130;

/** Keeps recovery guidance outside the shortened reason and never clips a repair command. */
export function boundParserMessage(
  message: string,
  options: { reason?: string; guidance?: string } = {},
) {
  if (message.length <= MAX_PARSER_MESSAGE_LENGTH) {
    return message;
  }

  const guidance = options.guidance ?? "See usage for accepted arguments.";
  const reason = formatParserReasonPreview(
    options.reason ?? message,
    MAX_PARSER_MESSAGE_LENGTH - guidance.length - 1,
  );

  return `${reason} ${guidance}`;
}

export function setOutputMode(mode: OutputMode) {
  outputMode = mode;
}

export function getOutputMode(): OutputMode {
  return outputMode;
}

/** Narrows every JSON result of this run to the picked keys. */
export function setFieldSelection(selection: FieldSelection | undefined) {
  fieldSelection = selection;
}

export function getFieldSelection(): FieldSelection | undefined {
  return fieldSelection;
}

/** Keeps the picked keys of an object, or of each object in an array, in schema order. */
function selectFields(data: unknown, names: Array<string>): unknown {
  if (Array.isArray(data)) {
    return data.map((item) => selectFields(item, names));
  }

  if (data === null || typeof data !== "object") {
    return data;
  }

  return Object.fromEntries(
    names
      .filter((name) => Object.hasOwn(data, name))
      .map((name) => [name, (data as Record<string, unknown>)[name]]),
  );
}

function toJsonValue(data: unknown) {
  return fieldSelection === undefined ? data : selectFields(data, fieldSelection.names);
}

/** Selects output before routing, without treating words after `--` as flags. */
export function prepareOutput(args: Array<string>) {
  const { routerFlags } = splitRouterWords(args);
  const isJson = routerFlags.includes(`--${routerOptionNames.json}`);

  setOutputMode(isJson ? "json" : "text");
  setPlainOutput(!isJson && routerFlags.includes(`--${routerOptionNames.plain}`));
}

function printDiagnostic(message: string) {
  // Bun's console.error can add its own color when FORCE_COLOR is set.
  if (isPlainOutputEnabled()) {
    process.stderr.write(`${message}\n`);
  } else {
    console.error(message);
  }
}

/** Keeps JSON failures parseable while text-mode notices remain immediate. */
export function diagnostic(message: string) {
  runNotices.push(message);

  if (outputMode === "json") {
    diagnostics.push(message);
  } else {
    printDiagnostic(message);
  }
}

export function flushDiagnostics() {
  for (const message of diagnostics.splice(0)) {
    printDiagnostic(message);
  }
}

// ZINN_DEBUG=1 prints routing detail on stderr, so stdout and `--json` results stay unchanged.
export function isDebugOutputEnabled() {
  return process.env.ZINN_DEBUG === "1";
}

function recordRun(outcome: Parameters<typeof writeRunRecord>[0]) {
  const problem = writeRunRecord(outcome);

  if (problem !== undefined && isDebugOutputEnabled()) {
    diagnostic(`::telemetry ${problem}`);
  }
}

/**
 * Ends a successful run after its output, recording telemetry then releasing notices held back in JSON mode.
 * Telemetry goes first so its own debug notice is released with the rest.
 */
export function finishRun() {
  recordRun({});
  flushDiagnostics();
}

export function output<T>(data: T, transformToString: (data: T) => string) {
  if (outputMode === "json") {
    console.info(JSON.stringify(toJsonValue(data), null, 2));
    return;
  }

  const dataText = transformToString(data);

  if (dataText.length > 0) {
    console.info(dataText);
  }
}

/**
 * Prints items as they arrive for a command that keeps running. JSON mode prints one document per line.
 * It writes to the stream itself, whose error event reports a closed pipe under Node and Bun alike.
 */
export async function outputStream<T>(
  items: Array<T>,
  transformToString: (items: Array<T>) => string,
  signal: AbortSignal,
) {
  if (items.length === 0) {
    return;
  }

  const text =
    outputMode === "json"
      ? items.map((item) => JSON.stringify(toJsonValue(item))).join("\n")
      : transformToString(items);

  if (!process.stdout.write(`${text}\n`)) {
    await once(process.stdout, "drain", { signal });
  }
}

/** Includes change data in JSON and adds a stderr note for each unchanged object */
export function outputChanges<Change extends { changed: boolean }, Presented extends object>(
  changes: Array<Change>,
  present: (change: Change) => Presented,
  formatEntries: (entries: Array<Presented>) => string,
  describeUnchanged: (entry: Presented) => string,
) {
  const presentedChanges = changes.map((change) => ({
    ...present(change),
    changed: change.changed,
  }));

  if (presentedChanges.length === 1) {
    output(presentedChanges[0]!, (entry) => formatEntries([entry]));
  } else {
    output(presentedChanges, formatEntries);
  }

  for (const entry of presentedChanges) {
    if (!entry.changed) {
      diagnostic(describeUnchanged(entry));
    }
  }
}

/**
 * What a refused confirmation can add to its error:
 *  the message for `--json`, and the facts a caller needs to judge `--yes`
 */
export type ConfirmationRefusal = {
  jsonMessage?: string;
  /** Such as the items the change would replace. The description follows the refusal message, and details join the error details. */
  facts?: { description: string; details: ErrorDetails };
};

/** Asks before a change that cannot be undone, unless --yes already confirmed it. */
export async function confirmAction(
  message: string,
  isPreconfirmed: boolean,
  refusal?: ConfirmationRefusal,
) {
  // Throws on a read-only database, to avoid asking for confirmation to an already refused action
  assertWritable();

  return askConfirmation(message, isPreconfirmed, refusal);
}

export const confirmationDescription =
  "Requires --yes with --json or without a terminal. Otherwise prompts on stderr and only y or Y confirms. Declining exits successfully without the requested mutation; interruption exits 130.";

/** Ends this process the way an interrupt ends a command. */
export function endAsInterrupted() {
  if (process.platform === "win32") {
    // Windows has no signals: process.kill would end the process with exit code 1
    process.exit(INTERRUPTED_EXIT_CODE);
  }
  process.kill(process.pid, "SIGINT");
}

/** Like confirmAction, without opening the database, for commands that bypass the open policy. */
export async function askConfirmation(
  message: string,
  isPreconfirmed: boolean,
  refusal: ConfirmationRefusal = {},
) {
  if (isPreconfirmed) {
    return true;
  }

  const { facts } = refusal;
  const refuse = (refusalMessage: string): never =>
    quit(
      facts === undefined ? refusalMessage : `${refusalMessage}. ${facts.description}`,
      undefined,
      {
        argument: "--yes",
        reason: "confirmation_required",
        ...facts?.details,
      },
    );

  if (outputMode === "json") {
    refuse(
      refusal.jsonMessage ?? "Commands that ask for confirmation need --yes when used with --json",
    );
  }

  // Refuses rather than treating an unanswered prompt as declined, so scripts do not see a false success
  if (!canPrompt()) {
    refuse("Commands that ask for confirmation need --yes when not running in a terminal");
  }

  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  const closed = new AbortController();
  prompt.once("close", () => closed.abort());
  prompt.once("SIGINT", endAsInterrupted);

  try {
    const answer = await prompt.question(`${message} [y/N] `, { signal: closed.signal });
    return answer === "y" || answer === "Y";
  } catch (error) {
    if (closed.signal.aborted) {
      return false;
    }
    throw error;
  } finally {
    // Readline echoes a newline in a terminal; redirected stderr and EOF need one explicitly.
    if (!process.stderr.isTTY || closed.signal.aborted) {
      process.stderr.write("\n");
    }
    prompt.close();
  }
}

/** Whether someone can answer a prompt: stdin and stdout are both terminals, like how gh decides it. */
export function canPrompt() {
  return process.stdin.isTTY === true && process.stdout.isTTY === true;
}

/** The message to report for a failed command, or fallback when the error has none. */
export function failureMessage(error: any, fallback: string) {
  if (error instanceof z.ZodError) {
    return new InputValidationError(error.issues).message;
  }

  const hint = recoveryHint(error);
  if (hint !== undefined) {
    return `${error.message}${hint.suffix}`;
  }

  return typeof error?.message === "string" ? error.message : fallback;
}

/** Stops a command while retaining its classified error for the outer renderer. */
export function quit(reason: string | Error, help?: string, details?: ErrorDetails): never {
  if (reason instanceof Error) {
    throw reason;
  }

  throw new CliError(reason, "invalid_input", details, help);
}

/** Emits one handled failure, including any notices collected before it. */
export function renderFailure(reason: unknown): void {
  if (reason instanceof DatabaseChangeAppliedError) {
    // Restore results carry restoredVersion instead of finalVersion.
    const { previousVersion, finalVersion } = reason.result;
    if (previousVersion !== undefined && finalVersion !== undefined) {
      noteCommittedUpgrade({ previousVersion, finalVersion });
    }
  }

  const classified = classifyFailure(reason);
  const failure = {
    code: classified.code,
    details: classified.details,
    help: classified.help,
    message: failureMessage(reason, "Something went wrong"),
  };
  const backupPath = getFailedUpgradeBackupPath(reason);
  if (backupPath !== undefined && failure.details?.backupPath === undefined) {
    failure.details = { ...failure.details, backupPath };
    failure.message += `. The pre-upgrade backup was saved to ${backupPath}`;
  }

  const logPath = LOGGED_ERROR_CODES.includes(failure.code)
    ? writeFailureLog(reason, runNotices)
    : undefined;

  recordRun({
    failure: classified,
    ...(logPath === undefined ? {} : { logFileName: basename(logPath) }),
  });

  const pendingDiagnostics = diagnostics.splice(0);

  if (outputMode === "json") {
    const details = {
      ...Object.fromEntries(
        Object.entries(failure.details ?? {}).filter(([, value]) => value !== undefined),
      ),
      ...(logPath === undefined ? {} : { logPath }),
    };

    const error = {
      ...failure,
      details: Object.keys(details).length > 0 ? details : undefined,
      diagnostics: pendingDiagnostics.length > 0 ? pendingDiagnostics : undefined,
    };

    console.error(JSON.stringify({ error }, null, 2));
  } else {
    for (const message of pendingDiagnostics) {
      printDiagnostic(message);
    }

    const omitTextHelp = reason instanceof CliError && reason.omitTextHelp;
    printDiagnostic(
      failure.help == null || omitTextHelp
        ? failure.message
        : `${failure.message}\n\n${failure.help}`,
    );

    if (logPath !== undefined) {
      printDiagnostic(`Full log: ${logPath}`);
    }
  }

  const exitCode =
    reason instanceof CliError && reason.exitCode !== undefined ? reason.exitCode : 1;

  // Let piped stderr finish writing before Node exits
  process.stderr.write("", () => process.exit(exitCode));
}

/** A command was given the wrong words. The router prints the message with the command's usage lines. */
export class UsageError extends CliError {
  constructor(message: string, details?: ErrorDetails) {
    super(boundParserMessage(message), "invalid_input", details);
  }
}

/**
 * Checks a command's words against its usage line, with the words written the same way:
 * `<task-key>` is required, `[<project-key>]` is optional and `<task-key>...` repeats.
 * Optional words go last.
 */
export function validatePositionals(positionals: Array<string>, form: InputForm) {
  const words = positionalWords(form);
  const requiredWords = words.filter((word) => !word.startsWith("["));
  const missingWord = requiredWords[positionals.length];

  if (missingWord !== undefined) {
    throw new UsageError(`Missing argument ${missingWord}`, {
      reason: "missing_argument",
      argument: missingWord.replaceAll(/[[\]<>]/g, "").replace(/\.\.\.$/, ""),
    });
  }

  const hasRepeatingWord = words.some((word) => word.endsWith("..."));
  const extraWord = positionals[words.length];

  if (!hasRepeatingWord && extraWord !== undefined) {
    throw new UsageError(`Unexpected argument "${extraWord}"`, {
      field: [],
      reason: "unexpected_argument",
    });
  }
}

export function validateTaskKey(taskKey: string) {
  if (parseTaskKey(taskKey) === null) {
    throw new CliError(
      `Invalid task key "${taskKey}". Expected format PROJECT-1`,
      "invalid_input",
      {
        field: ["taskKey"],
      },
    );
  }
}

/** `typedSpellings` maps an argument index to the flag the caller typed there, when it differs from the token name */
export function validateUniqueOptions(
  tokens: ParsedTokens,
  options: InputOptions,
  typedSpellings = new Map<number, string>(),
) {
  const repeatableOptions = Object.keys(options).filter((name) => options[name]!.multiple);
  const firstSpellings = new Map<string, string>();

  for (const token of tokens) {
    if (token.kind !== "option") {
      continue;
    }

    const spelling = typedSpellings.get(token.index) ?? `--${token.name}`;
    const firstSpelling = firstSpellings.get(token.name);
    const isRepeatable = repeatableOptions.includes(token.name);
    if (firstSpelling !== undefined && !isRepeatable) {
      const message =
        firstSpelling === spelling
          ? `Option "${spelling}" can only be specified once`
          : `Options "${firstSpelling}" and "${spelling}" are the same option, which can only be specified once`;
      quit(message, undefined, { argument: `--${token.name}` });
    }

    firstSpellings.set(token.name, spelling);
  }
}

/** Parses command options and collects positionals before checking their form. */
export function parseOptionArgs<Options extends InputOptions>(
  args: Array<string>,
  options: Options,
) {
  const parse = (words: Array<string>, spellings: ParseArgsOptionsConfig) =>
    parseArgs({
      args: words,
      options: spellings,
      allowPositionals: true,
      strict: true,
      tokens: true,
    });
  const aliases = optionAliasEntries(options);
  let parsed = parse(args, parseArgsOptions(options, aliases));
  let typedSpellings: Map<number, string> | undefined;

  if (aliases.length > 0) {
    const aliasNames = new Map(aliases);
    let canonicalArgs: Array<string> | undefined;
    typedSpellings = new Map();
    for (const token of parsed.tokens) {
      if (token.kind !== "option") {
        continue;
      }

      const name = aliasNames.get(token.name);
      if (name !== undefined) {
        canonicalArgs ??= [...args];
        typedSpellings.set(token.index, token.rawName);
        canonicalArgs[token.index] = `--${name}${token.inlineValue ? `=${token.value}` : ""}`;
      }
    }

    // Merge both spellings before checking duplicates and passing values to the command.
    if (canonicalArgs !== undefined) {
      parsed = parse(canonicalArgs, options);
    }
  }
  validateUniqueOptions(parsed.tokens, options, typedSpellings);

  // TypeScript widens the result inside this generic function, but callers get the precise type.
  return parsed as ParsedCommandArgs<Options>;
}

/** Checks the positionals of a command with a single form. With several forms the caller selects one. */
export function parseCommandArgs<Input extends CommandInput>(args: Array<string>, input: Input) {
  const parsed = parseOptionArgs(args, commandOptions(input));

  const [onlyForm] = input.forms;
  if (onlyForm !== undefined && input.forms.length === 1) {
    validatePositionals(parsed.positionals, onlyForm);

    const alias = getPositionalOptionAlias(input);
    if (alias !== undefined) {
      const value = parsed.values[alias.name];
      if (typeof value === "string") {
        if (parsed.positionals.length === onlyForm.positionals.length) {
          throw new UsageError(
            `Argument <${alias.positional.name}> and option "--${alias.name}" are the same input, which can only be specified once`,
            { argument: `--${alias.name}` },
          );
        }

        parsed.positionals.push(value);
        delete parsed.values[alias.name];
      }
    }
  }

  return { ...parsed, values: parsed.values as ParsedCommandArgs<Input["options"]>["values"] };
}

/** The choices a positional accepts; positionals without choices contribute never. */
type PositionalChoices<Positional> = Positional extends {
  value: { choices: ReadonlyArray<infer Choice> };
}
  ? Choice
  : never;

/** The direction words a form's direction positional accepts. */
type OrderDirection<Form extends InputForm> = PositionalChoices<
  Extract<Form["positionals"][number], { name: "direction" }>
>;

/**
 * A selected form with the direction word and the positional index it was read from.
 * Distributes over the form union, so each form keeps its own direction choices.
 */
type SelectedOrderForm<Form extends InputForm> = Form extends unknown
  ? Form & { direction: OrderDirection<Form>; directionIndex: number }
  : never;

/** Selects an order form after checking its required leading words. */
export function validateOrderForms<Form extends InputForm>(
  positionals: Array<string>,
  forms: ReadonlyArray<Form>,
): SelectedOrderForm<Form> {
  const firstForm = forms[0]!;
  const directionPosition = firstForm.positionals.findIndex(({ name }) => name === "direction");
  const leadingPositionals = firstForm.positionals.slice(0, directionPosition + 1);
  const directions = forms.flatMap((form) => form.positionals[directionPosition]!.value.choices!);
  const hasRepeatingSources = leadingPositionals.some((input) => input.max === null);
  const recognizedDirectionIndex = positionals.findIndex(
    (word, index) => index >= directionPosition && directions.includes(word),
  );
  const directionIndex =
    hasRepeatingSources && recognizedDirectionIndex !== -1
      ? recognizedDirectionIndex
      : directionPosition;

  leadingPositionals[directionPosition] = {
    ...leadingPositionals[directionPosition]!,
    value: { kind: "enum", choices: directions },
  };

  validatePositionals(positionals.slice(0, leadingPositionals.length), {
    id: "leading",
    positionals: leadingPositionals,
  });

  const direction = positionals[directionIndex]!;
  const form = forms.find((candidate) =>
    candidate.positionals[directionPosition]!.value.choices!.includes(direction),
  );

  if (form === undefined) {
    throw new UsageError(`Unknown order direction "${direction}"`, { argument: "direction" });
  }

  const sourceCount = directionIndex - directionPosition + 1;
  const expandedPositionals = form.positionals.flatMap((input) =>
    input.max === null
      ? Array.from({ length: sourceCount }, () => ({ ...input, max: 1 as const }))
      : [input],
  );
  validatePositionals(positionals, { ...form, positionals: expandedPositionals });

  // The direction is one of the matched form's choices, checked above.
  return { ...form, direction, directionIndex } as SelectedOrderForm<Form>;
}

export function requireStringOption(
  option: InputOption & { required: true },
  value: string | undefined,
  name: string,
  message: string,
): string {
  if (value === undefined) {
    quit(message, undefined, { argument: `--${name}`, reason: "missing_argument" });
  }

  return value;
}

/**
 * Help sentence for a flag whose value may begin with a dash, such as a Markdown bullet.
 * `parseArgs` refuses `--flag -value`, since a value that looks like an option may mean the value
 *  was forgotten, so we respect that refusal and not take the next word as the value
 * @see {@link https://github.com/pkgjs/parseargs/issues/77}
 */
export function dashValueHelp(flag: string) {
  return `A value that begins with a dash must be joined to its flag with =, as in ${flag}='- item'.`;
}

// "Option '--title' argument is ambiguous."
const DASH_VALUE_ERROR_PATTERN = /^Option '(--[^']+)' argument is ambiguous\./;
// The characters Python's `shlex.quote` leaves unquoted.
const SHELL_SAFE_WORD_PATTERN = /^[\w@%+=:,./-]+$/;

/** Quotes a word for a POSIX shell when it needs it, like Python's `shlex.quote` */
export function shellQuote(word: string) {
  if (SHELL_SAFE_WORD_PATTERN.test(word)) {
    return word;
  }

  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/**
 * The message for `parseArgs` refusal of values that begin with a dash, showing the user's
 *  command with every such value joined to its flag.
 * Only the words the failed parser read are parsed again, so a router option's value stays its own.
 * `null` for any other error
 */
function dashValueMessage(
  error: any,
  args: Array<string>,
  options: ParseArgsOptionsConfig,
  isParsedWord: (index: number) => boolean,
) {
  const isDashValueError =
    error?.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" &&
    DASH_VALUE_ERROR_PATTERN.test(error.message);
  if (!isDashValueError) {
    return null;
  }

  const parsedIndexes = [...args.keys()].filter(isParsedWord);
  // Without strict checks, parseArgs reads the word after a string flag as its value.
  const { tokens } = parseArgs({
    args: parsedIndexes.map((index) => args[index]!),
    options,
    allowPositionals: true,
    strict: false,
    tokens: true,
  });
  const dashValues = tokens.flatMap((token) =>
    token.kind === "option" && !token.inlineValue && token.value?.startsWith("-")
      ? [
          {
            index: parsedIndexes[token.index]!,
            valueIndex: parsedIndexes[token.index + 1]!,
            flag: token.rawName,
            value: token.value,
          },
        ]
      : [],
  );

  if (dashValues.length === 0) {
    return null;
  }

  const fixedWords = args.map(shellQuote);
  for (const { index, valueIndex, flag, value } of dashValues) {
    fixedWords[index] = `${flag}=${shellQuote(value)}`;
    fixedWords[valueIndex] = "";
  }
  const fixedCommand = ["zinn", ...fixedWords.filter((word) => word !== "")].join(" ");

  const [first] = dashValues;
  const reason =
    dashValues.length === 1
      ? `Option "${first!.flag}" is followed by "${first!.value}", which begins with a dash.`
      : `Options are followed by values that begin with a dash: ${dashValues
          .map(({ flag, value }) => `${flag} "${value}"`)
          .join(", ")}.`;
  const fix =
    dashValues.length === 1
      ? "If it is the value, join it to the flag with ="
      : "If they are the values, join each to its flag with =";
  return boundParserMessage(`${reason} ${fix}: ${fixedCommand}`, {
    reason,
    guidance:
      "Join each original value to its flag with =. Full command omitted because it is long.",
  });
}

// "Unknown option '--project'."
const UNKNOWN_LONG_OPTION_PATTERN = /^Unknown option '(--[^']+)'/;
// A word that begins with a single dash, such as -later.
const SHORT_OPTION_WORD_PATTERN = /^-[^-]/;

/** A command line to show, with each word quoted for the shell as needed. */
export function formatCommand(args: Array<string>) {
  return ["zinn", ...args].map(shellQuote).join(" ");
}

/** The words of the command a user likely meant by a flag the command does not take, if known. */
type SuggestFor = (flag: string) => (FlagCorrection & { route: Array<string> }) | undefined;

/** Renames an option without changing values or words after `--` */
export function renameFlag(
  args: Array<string>,
  options: ParseArgsOptionsConfig,
  source: string,
  target: string,
) {
  const { tokens } = parseArgs({
    args,
    options,
    allowPositionals: true,
    strict: false,
    tokens: true,
  });
  const renamed = [...args];

  for (const token of tokens) {
    if (token.kind === "option" && token.name === source) {
      renamed[token.index] = `--${target}${token.inlineValue ? `=${token.value}` : ""}`;
    }
  }

  return renamed;
}

/**
 * The message for `parseArgs` refusal of an unknown option.
 * A long flag is named, with the command the user likely meant when one is known,
 *  and otherwise the usage line shown with it is the fix.
 * A word with a single dash shows the user's command with it after `--`.
 */
function unknownOptionMessage(
  message: string,
  args: Array<string>,
  suggestFor: SuggestFor,
  route: Array<string>,
): { message: string; suggestedRoute?: Array<string>; omitTextHelp?: boolean } {
  const flag = UNKNOWN_LONG_OPTION_PATTERN.exec(message)?.[1];
  if (flag !== undefined) {
    const suggestion = suggestFor(flag);
    const reason = `Unknown option "${flag}"`;
    if (suggestion === undefined) {
      return { message: boundParserMessage(reason) };
    }

    const { optionWords, passthroughWords } = splitAtOptionSeparator(suggestion.args);
    const { routerWords } = splitRouterWords(args);
    const correctedArgs = [...optionWords, ...routerWords, ...passthroughWords];

    return {
      message: boundParserMessage(`${reason}. Did you mean: ${formatCommand(correctedArgs)}`, {
        reason: `${reason}.`,
        guidance: `${suggestion.guidance} Full command omitted because it is long.`,
      }),
      suggestedRoute: suggestion.route,
      omitTextHelp: true,
    };
  }

  // Commands define no short options, so `parseArgs` refused the first single-dash word before `--`.
  const { optionWords } = splitAtOptionSeparator(args);
  const wordIndex = optionWords.findIndex((arg) => SHORT_OPTION_WORD_PATTERN.test(arg));
  if (wordIndex === -1) {
    return { message: boundParserMessage(message) };
  }

  const word = args[wordIndex]!;
  const readOptions = Array.from(word.slice(1), (letter) => `-${letter}`);
  const readAs = readOptions.length > 1 ? ` (Zinn read ${word} as ${readOptions.join(" ")})` : "";
  const reason = `Unknown option "${readOptions[0]}"${readAs}. If it is a value, put it after --`;
  const compactReason = `Unknown option in "${word}".`;
  const guidance =
    "If it is a value, put the original word after --. Full command omitted because it is long.";

  // Flags after the word must stay before --, and only the router's own flags are known to be flags.
  const { routerWords: routerFlagsAfter, otherWords: plainWordsAfter } = splitRouterWords(
    args.slice(wordIndex + 1),
  );
  if (plainWordsAfter.some((arg) => arg.startsWith("-"))) {
    return {
      message: boundParserMessage(`${reason}.`, {
        reason: compactReason,
        guidance: "If it is a value, put the original word after --.",
      }),
      suggestedRoute: route,
    };
  }

  const fixedCommand = formatCommand([
    ...args.slice(0, wordIndex),
    ...routerFlagsAfter,
    OPTION_SEPARATOR,
    word,
    ...plainWordsAfter,
  ]);

  return {
    message: boundParserMessage(`${reason}: ${fixedCommand}`, { reason: compactReason, guidance }),
    suggestedRoute: route,
  };
}

export function isParseArgsError(error: any) {
  const code = error?.code;
  return typeof code === "string" && code.startsWith("ERR_PARSE_ARGS_");
}

/**
 * An argument failure from parseArgs, rewritten where parseArgs' own advice misleads.
 * parseArgs names the flag only in its message text, which Node and Bun word the same.
 * `null` for any other error.
 */
export function parseArgsFailure(
  error: any,
  args: Array<string>,
  suggestFor: SuggestFor,
  route: Array<string>,
  options: ParseArgsOptionsConfig,
  isParsedWord: (index: number) => boolean = () => true,
) {
  if (!isParseArgsError(error)) {
    return null;
  }

  const code = error.code;
  const argument = /(?:Unknown option|Option) '(-[^' ]+)/.exec(error.message)?.[1];
  if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
    const hint = unknownOptionMessage(error.message, args, suggestFor, route);
    const failure = new CliError(
      hint.message,
      "invalid_input",
      { argument, reason: "unknown_option" },
      undefined,
      hint.suggestedRoute,
    );
    failure.omitTextHelp = hint.omitTextHelp ?? false;
    return failure;
  }

  const dashMessage = dashValueMessage(error, args, options, isParsedWord);
  const isMissingValue =
    code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" && error.message.endsWith(" argument missing");
  let reason: ErrorDetails["reason"];
  if (dashMessage !== null) {
    reason = "dash_value";
  } else if (isMissingValue) {
    reason = "missing_argument";
  }

  return new CliError(
    dashMessage ?? boundParserMessage(error.message),
    "invalid_input",
    { argument, reason },
    undefined,
    dashMessage === null ? undefined : route,
  );
}
