import type { ClassifiedFailure } from "./errors.js";
import type { ParsedRoute } from "./types.js";
import type { MigrateResult } from "@zinn-dev/core";
import type { ParseArgsOptionsConfig } from "node:util";

import {
  BYTES_PER_MEGABYTE,
  TELEMETRY_FOLDER_NAME,
  getConfiguredStorage,
  getProcessSettings,
  isMissingFileError,
  resolveTelemetry,
} from "@zinn-dev/core";
import { closeSync, existsSync, openSync, readdirSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { isatty } from "node:tty";
import { parseArgs } from "node:util";

import packageJson from "../package.json" with { type: "json" };
import { detectAgent, readExecutionIdentity } from "./actor.js";
import {
  commandOptions,
  isHelpFlag,
  parseArgsOptions,
  routerOptions,
  splitAtOptionSeparator,
  splitRouterWords,
} from "./input.js";
import { currentRuntime, readRunClock } from "./run-facts.js";
import { ensureFolderInStore } from "./store-folder.js";

type RunOutcome = { failure?: ClassifiedFailure; logFileName?: string };
type RecordedUpgrade = Pick<MigrateResult, "previousVersion" | "finalVersion">;
type ValueForm = "next" | "joined" | "none";
type DescribedOption = { name: string; valueForm?: ValueForm };
type RecordLimits = { capBytes: number; maxAgeDays: number };
type UnmatchedRun = { namespace: string; unmatchedWord?: string; help: boolean };
type MatchedRun = {
  match: ParsedRoute;
  typedRoute: string;
  commandArgs: Array<string>;
  help: boolean;
};

const RECORD_VERSION = 1;
const RECORD_EXTENSION = ".jsonl";
const STDIN_DESCRIPTOR = 0;
const STDOUT_DESCRIPTOR = 1;
const ISO_DATE_LENGTH = "YYYY-MM-DD".length;
const RECORD_FILE_NAME = /^(\d{4}-\d{2}-\d{2})-(\d{4})\.jsonl$/;
const SEQUENCE_DIGITS = 4;
const FIRST_SEQUENCE = 1;
/** A file takes records up to this share of the cap, so the cap removes records a slice at a time */
const FILES_PER_CAP = 10;
const MILLISECONDS_PER_DAY = 86_400_000;
/** parseArgs reads any word starting with `--` as an option up to its first `=`, spaces included */
const OPTION_NAME_SHAPE = /^--?[A-Za-z0-9][\w-]*$/;
/** A command that declares one of these only reads or reports Zinn's data */
const UNRECORDED_STORAGE_EFFECTS: ReadonlyArray<ParsedRoute["effects"]["storage"]> = [
  "none",
  "inspect",
];

let matchedRun: MatchedRun | null = null;
let unmatchedRun: UnmatchedRun | null = null;
let didParseArgsThrow = false;
let committedUpgrade: RecordedUpgrade | undefined;

export function noteMatchedRun(run: MatchedRun) {
  matchedRun = run;
  unmatchedRun = null;
  didParseArgsThrow = false;
}

/** An option-shaped word is left out of `unmatchedWord` because it can carry a value. `options` names it */
export function noteUnmatchedRun({ namespace, unmatchedWord, help }: UnmatchedRun) {
  matchedRun = null;
  didParseArgsThrow = false;
  unmatchedRun = {
    namespace,
    help,
    ...(unmatchedWord === undefined || unmatchedWord.startsWith("-") ? {} : { unmatchedWord }),
  };
}

export function noteParseArgsThrew() {
  didParseArgsThrow = true;
}

export function noteCommittedUpgrade({ previousVersion, finalVersion }: RecordedUpgrade) {
  committedUpgrade = { previousVersion, finalVersion };
}

function readTokens(words: Array<string>, options: ParseArgsOptionsConfig) {
  return parseArgs({
    args: words,
    options,
    allowPositionals: true,
    strict: false,
    tokens: true,
  }).tokens;
}

function readValueForm(
  token: { rawName: string; name: string; value?: string; inlineValue?: boolean },
  options: ParseArgsOptionsConfig,
): ValueForm | undefined {
  if (token.inlineValue === true) {
    return "joined";
  }

  if (isHelpFlag(token.rawName)) {
    return "none";
  }

  const type = Object.hasOwn(options, token.name) ? options[token.name]!.type : undefined;
  if (type === "boolean") {
    return "none";
  }

  return type === "string" && token.value !== undefined ? "next" : undefined;
}

/**
 * Every option written before `--`, by name, in the order written.
 * A single-dash word such as `-later` counts once, under its first letter,
 *  since the letters after it may be a value.
 * A word without an option's shape gets no entry, since it may be free text.
 * The router takes its own options and their values out first and reads nothing after a help flag,
 *  so neither kind of flag is ever a string option's value.
 */
function describeOptions(words: Array<string>, known: ParseArgsOptionsConfig) {
  const { optionWords } = splitAtOptionSeparator(words);
  const { isRouterWord } = splitRouterWords(optionWords);
  const options = { ...known, ...routerOptions };
  const describedByWord = new Map<number, DescribedOption>();

  const describeGroup = (wordIndexes: Array<number>) => {
    const readWords = new Set<number>();
    const groupWords = wordIndexes.map((index) => optionWords[index]!);

    for (const token of readTokens(groupWords, options)) {
      if (token.kind !== "option" || readWords.has(token.index)) {
        continue;
      }

      readWords.add(token.index);
      if (OPTION_NAME_SHAPE.test(token.rawName)) {
        describedByWord.set(wordIndexes[token.index]!, {
          name: token.rawName,
          valueForm: readValueForm(token, options),
        });
      }
    }
  };

  let group: Array<number> = [];
  const routerIndexes = [...optionWords.keys()].filter(isRouterWord);
  // A router option's words are read on their own, so its value is never recorded.
  for (const token of readTokens(
    routerIndexes.map((index) => optionWords[index]!),
    routerOptions,
  )) {
    if (token.kind === "option") {
      describedByWord.set(routerIndexes[token.index]!, {
        name: token.rawName,
        valueForm: readValueForm(token, routerOptions),
      });
    }
  }

  for (const [index, word] of optionWords.entries()) {
    if (isRouterWord(index)) {
      continue;
    }

    if (isHelpFlag(word)) {
      describeGroup(group);
      group = [];
    }

    group.push(index);
  }
  describeGroup(group);

  return optionWords.flatMap((_, index) => describedByWord.get(index) ?? []);
}

/** The facts the environment gives. Git is never read, so this spawns nothing */
function describeActor() {
  const agent = detectAgent(process.env);
  const identity = agent ?? readExecutionIdentity(process.env);

  return {
    kind: agent?.kind ?? "human",
    name: agent?.name ?? undefined,
    source: agent?.source,
    sessionId: identity.sessionId ?? undefined,
    threadId: identity.threadId ?? undefined,
    agent: identity.agent ?? undefined,
    model: identity.model ?? undefined,
    effort: identity.effort ?? undefined,
    client: identity.client,
  };
}

function describeCommand(words: Array<string>) {
  if (matchedRun !== null) {
    const { match, typedRoute, help } = matchedRun;

    return {
      route: match.command,
      alias: typedRoute === match.command ? undefined : typedRoute,
      help,
    };
  }

  // Root help prints without routing, and a failure to load the routes never reaches the router
  return (
    unmatchedRun ?? {
      namespace: "",
      help: words.some(isHelpFlag),
    }
  );
}

/** Left out with no route, for help and when parseArgs refused the words, because records never guess */
function countPositionals() {
  if (matchedRun === null || matchedRun.help || didParseArgsThrow) {
    return undefined;
  }

  const tokens = readTokens(
    matchedRun.commandArgs,
    parseArgsOptions(commandOptions(matchedRun.match.input)),
  );

  return tokens.filter((token) => token.kind === "positional").length;
}

function describeFailure({ failure, logFileName }: RunOutcome) {
  if (failure === undefined) {
    return undefined;
  }

  const suggestedRoute = failure.suggestedRoute?.join(" ");

  return {
    code: failure.code,
    reason: failure.details?.reason,
    argument: failure.details?.argument,
    suggestedRoute: suggestedRoute === "" ? undefined : suggestedRoute,
    logFileName,
  };
}

function createRecord(outcome: RunOutcome, startedAt: Date, elapsedMs: number) {
  const words = process.argv.slice(2);
  const known = matchedRun === null ? {} : parseArgsOptions(commandOptions(matchedRun.match.input));

  return {
    v: RECORD_VERSION,
    startedAt: startedAt.toISOString(),
    durationMs: elapsedMs,
    exitCode: outcome.failure === undefined ? 0 : 1,
    actor: describeActor(),
    command: describeCommand(words),
    options: describeOptions(words, known),
    positionals: countPositionals(),
    error: describeFailure(outcome),
    upgrade: committedUpgrade,
    version: packageJson.version,
    runtime: currentRuntime(),
    platform: process.platform,
    arch: process.arch,
    stdinIsTerminal: isatty(STDIN_DESCRIPTOR),
    stdoutIsTerminal: isatty(STDOUT_DESCRIPTOR),
    parentPid: process.ppid,
  };
}

/** A successful run leaves no record when its command only reads or reports and writes no files outside the store */
export function isUnrecordedOnSuccess(effects: ParsedRoute["effects"]) {
  const writesExternalFiles = effects.external.includes("files");
  return UNRECORDED_STORAGE_EFFECTS.includes(effects.storage) && !writesExternalFiles;
}

function isUnrecordedRun({ failure }: RunOutcome) {
  return (
    failure === undefined &&
    matchedRun !== null &&
    !matchedRun.help &&
    isUnrecordedOnSuccess(matchedRun.match.effects)
  );
}

/** One write on a descriptor opened for append, so parallel runs cannot split each other's lines */
function appendLine(path: string, line: string) {
  const descriptor = openSync(path, "a");

  try {
    writeSync(descriptor, line);
  } finally {
    closeSync(descriptor);
  }
}

/** A file's size in bytes or `undefined` when it does not exist */
function readFileSize(path: string) {
  try {
    return statSync(path).size;
  } catch (error) {
    if (isMissingFileError(error)) {
      return undefined;
    }

    throw error;
  }
}

function firstLineOf(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0];
}

/** The store's record files, oldest first. Other entries in the folder are left out */
function listRecordFiles(folder: string) {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && RECORD_FILE_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

function createRecordFileName(date: string, sequence: number) {
  const digits = String(sequence).padStart(SEQUENCE_DIGITS, "0");
  return `${date}-${digits}${RECORD_EXTENSION}`;
}

/** Deletes a record file. When runs delete the same file at once, Windows can fail one of them after the file is gone. */
function deleteRecordFile(path: string) {
  try {
    rmSync(path, { force: true });
  } catch (error) {
    if (existsSync(path)) {
      throw error;
    }
  }
}

/**
 * Deletes expired record files, then the oldest others until the rest total under the cap.
 * A file another run already removed is not a failure. Any other failure throws and ends the cleanup.
 */
function deleteOldRecordFiles(
  folder: string,
  names: Array<string>,
  startedAt: Date,
  { capBytes, maxAgeDays }: RecordLimits,
) {
  // A setting too large for a date keeps everything by age
  const oldestKeptMs = Math.max(startedAt.getTime() - maxAgeDays * MILLISECONDS_PER_DAY, 0);
  const oldestKeptDate = new Date(oldestKeptMs).toISOString().slice(0, ISO_DATE_LENGTH);
  const kept: Array<string> = [];

  for (const name of names) {
    const isExpired = name.slice(0, ISO_DATE_LENGTH) < oldestKeptDate;
    if (isExpired) {
      deleteRecordFile(join(folder, name));
    } else {
      kept.push(name);
    }
  }

  const files = kept.map((name) => {
    const path = join(folder, name);
    return { path, size: readFileSize(path) ?? 0 };
  });
  let total = files.reduce((sum, { size }) => sum + size, 0);

  for (const { path, size } of files) {
    if (total < capBytes) {
      break;
    }

    deleteRecordFile(path);
    total -= size;
  }
}

/**
 * The file this run appends to, and what went wrong with the cleanup when it starts a new file.
 * Today's file with the highest sequence takes records until it reaches a tenth of the cap.
 */
function chooseRecordFile(folder: string, startedAt: Date, limits: RecordLimits) {
  const date = startedAt.toISOString().slice(0, ISO_DATE_LENGTH);
  let names: Array<string>;

  try {
    names = listRecordFiles(folder);
  } catch (error) {
    // Without a listing the current file is unknown, so the record goes to the day's first
    return {
      name: createRecordFileName(date, FIRST_SEQUENCE),
      cleanupProblem: `wrote the record but could not list old record files: ${firstLineOf(error)}`,
    };
  }

  const current = names.filter((name) => name.startsWith(`${date}-`)).at(-1);
  const rotationBytes = Math.floor(limits.capBytes / FILES_PER_CAP);
  if (current !== undefined && (readFileSize(join(folder, current)) ?? 0) < rotationBytes) {
    return { name: current };
  }

  const currentSequence = current === undefined ? 0 : Number(current.match(RECORD_FILE_NAME)![2]);
  const name = createRecordFileName(date, currentSequence + 1);

  try {
    deleteOldRecordFiles(folder, names, startedAt, limits);
  } catch (error) {
    return {
      name,
      cleanupProblem: `wrote the record but could not delete old record files: ${firstLineOf(error)}`,
    };
  }

  return { name };
}

/**
 * Appends this run's record to the current record file in the store's `telemetry` folder.
 * A run that starts a new file first deletes old ones, so the newest records are the ones kept.
 * It never throws, so recording cannot change a run's result.
 * Returns one sentence saying what went wrong, or undefined when nothing did or no record was due.
 */
export function writeRunRecord(outcome: RunOutcome): string | undefined {
  try {
    if (isUnrecordedRun(outcome)) {
      return undefined;
    }

    const storage = getConfiguredStorage();
    const { mode, maxMegabytes, maxAgeDays } = resolveTelemetry(getProcessSettings(), process.env);
    if (mode !== "local") {
      return undefined;
    }

    const { startedAt, elapsedMs } = readRunClock();
    const folder = join(storage.directory, TELEMETRY_FOLDER_NAME);
    const line = `${JSON.stringify(createRecord(outcome, startedAt, elapsedMs))}\n`;

    ensureFolderInStore(folder);

    const { name, cleanupProblem } = chooseRecordFile(folder, startedAt, {
      capBytes: maxMegabytes * BYTES_PER_MEGABYTE,
      maxAgeDays,
    });
    appendLine(join(folder, name), line);

    return cleanupProblem;
  } catch (error) {
    return `could not write a record: ${firstLineOf(error)}`;
  }
}
