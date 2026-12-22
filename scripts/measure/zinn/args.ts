/** Argument parsing for the Zinn release measurement tool. */

import { COMMAND_NAMES, selectCommands } from "./commands.ts";
import { LOCAL_BUILD } from "./local-build.ts";

/** A published release version, with an optional prerelease or build suffix. */
export const packageVersionPattern =
  /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export const DEFAULT_SIZES: ReadonlyArray<number> = [100, 1_000, 10_000];
export const DEFAULT_RUNS = 30;
export const DEFAULT_WARMUP = 3;

/** A profile is about 230 KB, so the defaults keep a record small. */
export const DEFAULT_PROFILE_SIZES: ReadonlyArray<number> = [100];
export const DEFAULT_PROFILE_RUNS = 10;

/**
 * Whether measured commands run with a compile cache in the runs folder, and whether each run starts with it empty.
 * off leaves the choice to the build, disabled turns every compile cache off.
 */
export const COMPILE_CACHE_MODES = ["off", "warm", "cold", "disabled"] as const;
export type CompileCacheMode = (typeof COMPILE_CACHE_MODES)[number];

export const DEFAULT_ENERGY_ROUNDS = 5;
export const DEFAULT_ENERGY_IDLE_SECONDS = 20;
export const DEFAULT_ENERGY_WORK_SECONDS = 20;
export const DEFAULT_ENERGY_SETTLE_SECONDS = 5;
export const CHECK_ROUNDS = 1;
export const CHECK_IDLE_SECONDS = 5;
export const CHECK_WORK_SECONDS = 5;
export const CHECK_SETTLE_SECONDS = 2;

/** Sizes used when only --commands overrides the default energy workload set. */
export const DEFAULT_ENERGY_SIZES: ReadonlyArray<number> = [100, 10_000];

export type TimeArguments = {
  kind: "time";
  /** A release version, or "local" for a build of the work tree. */
  version: string;
  sizes: Array<number>;
  runs: number;
  warmup: number;
  /** Selected command names, in definition order. */
  commands: Array<string>;
  compileCache: CompileCacheMode;
};

export type ProfileArguments = Omit<TimeArguments, "kind" | "compileCache"> & { kind: "profile" };

export type EnergyArguments = {
  kind: "energy";
  version: string;
  rounds: number;
  idleSeconds: number;
  workSeconds: number;
  settleSeconds: number;
  /** Undefined keeps the fixed default workload set. */
  commands: Array<string> | undefined;
  /** Undefined keeps the fixed default workload set. */
  sizes: Array<number> | undefined;
};

export type ParsedArguments =
  | TimeArguments
  | ProfileArguments
  | EnergyArguments
  | { kind: "disk"; version: string }
  | { kind: "error"; message: string };

export function parseArguments(args: ReadonlyArray<string>): ParsedArguments {
  const mode = args[0];
  if (mode === undefined) {
    return { kind: "error", message: "pass a mode and a release version or local" };
  }
  if (mode !== "time" && mode !== "profile" && mode !== "disk" && mode !== "energy") {
    return { kind: "error", message: `unknown mode: ${mode}` };
  }
  const version = args[1];
  if (version === undefined) {
    return { kind: "error", message: `${mode} needs a release version or local` };
  }
  if (version !== LOCAL_BUILD && !packageVersionPattern.test(version)) {
    return { kind: "error", message: `Not a release version: ${version}` };
  }
  if (mode === "disk") {
    if (args.length > 2) {
      return { kind: "error", message: "disk takes only a release version" };
    }
    return { kind: "disk", version };
  }
  if (mode === "energy") {
    return parseEnergyArguments(args, version);
  }

  const isProfile = mode === "profile";
  let sizes: Array<number> = [...(isProfile ? DEFAULT_PROFILE_SIZES : DEFAULT_SIZES)];
  let runs = isProfile ? DEFAULT_PROFILE_RUNS : DEFAULT_RUNS;
  let warmup = DEFAULT_WARMUP;
  let commands: Array<string> = [...COMMAND_NAMES];
  let compileCache: CompileCacheMode = "off";

  for (let index = 2; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === "--sizes" || argument.startsWith("--sizes=")) {
      const option = readOptionValue(argument, args, index);
      if (option.value === undefined) {
        return { kind: "error", message: "--sizes needs a comma-separated list of task counts" };
      }
      const parsed = parseSizes(option.value);
      if (parsed === undefined) {
        return {
          kind: "error",
          message: `--sizes needs positive whole task counts: ${option.value}`,
        };
      }
      sizes = parsed;
      index = option.index;
      continue;
    }
    if (argument === "--runs" || argument.startsWith("--runs=")) {
      const option = readOptionValue(argument, args, index);
      const parsed = parsePositiveInteger(option.value);
      if (parsed === undefined) {
        return { kind: "error", message: "--runs needs a positive whole number" };
      }
      runs = parsed;
      index = option.index;
      continue;
    }
    if (argument === "--warmup" || argument.startsWith("--warmup=")) {
      const option = readOptionValue(argument, args, index);
      const parsed = parseNonNegativeInteger(option.value);
      if (parsed === undefined) {
        return { kind: "error", message: "--warmup needs a whole number, zero or more" };
      }
      warmup = parsed;
      index = option.index;
      continue;
    }
    if (argument === "--commands" || argument.startsWith("--commands=")) {
      const option = readOptionValue(argument, args, index);
      const parsed = parseCommands(option.value);
      if (parsed === undefined) {
        return {
          kind: "error",
          message: `--commands needs a subset of ${COMMAND_NAMES.join(", ")}`,
        };
      }
      commands = parsed;
      index = option.index;
      continue;
    }
    const isCompileCacheOption =
      argument === "--compile-cache" || argument.startsWith("--compile-cache=");
    if (isCompileCacheOption && !isProfile) {
      const option = readOptionValue(argument, args, index);
      const parsed = COMPILE_CACHE_MODES.find((mode) => mode === option.value);
      if (parsed === undefined) {
        return {
          kind: "error",
          message: `--compile-cache needs one of ${COMPILE_CACHE_MODES.join(", ")}`,
        };
      }
      compileCache = parsed;
      index = option.index;
      continue;
    }
    return { kind: "error", message: `unknown option: ${argument}` };
  }

  if (isProfile) {
    return { kind: "profile", version, sizes, runs, warmup, commands };
  }

  // A warm cache is filled by the warmup runs, so it needs at least one.
  if (compileCache === "warm" && warmup === 0) {
    return { kind: "error", message: "--compile-cache warm needs --warmup 1 or more" };
  }

  return { kind: "time", version, sizes, runs, warmup, commands, compileCache };
}

function parseEnergyArguments(args: ReadonlyArray<string>, version: string): ParsedArguments {
  let rounds = DEFAULT_ENERGY_ROUNDS;
  let check = false;
  let commands: Array<string> | undefined;
  let sizes: Array<number> | undefined;

  for (let index = 2; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === "--check") {
      check = true;
      continue;
    }
    if (argument === "--rounds" || argument.startsWith("--rounds=")) {
      const option = readOptionValue(argument, args, index);
      const parsed = parsePositiveInteger(option.value);
      if (parsed === undefined) {
        return { kind: "error", message: "--rounds needs a positive whole number" };
      }
      rounds = parsed;
      index = option.index;
      continue;
    }
    if (argument === "--sizes" || argument.startsWith("--sizes=")) {
      const option = readOptionValue(argument, args, index);
      if (option.value === undefined) {
        return { kind: "error", message: "--sizes needs a comma-separated list of task counts" };
      }
      const parsed = parseSizes(option.value);
      if (parsed === undefined) {
        return {
          kind: "error",
          message: `--sizes needs positive whole task counts: ${option.value}`,
        };
      }
      sizes = parsed;
      index = option.index;
      continue;
    }
    if (argument === "--commands" || argument.startsWith("--commands=")) {
      const option = readOptionValue(argument, args, index);
      const parsed = parseCommands(option.value);
      if (parsed === undefined) {
        return {
          kind: "error",
          message: `--commands needs a subset of ${COMMAND_NAMES.join(", ")}`,
        };
      }
      commands = parsed;
      index = option.index;
      continue;
    }
    return { kind: "error", message: `unknown option: ${argument}` };
  }

  if (check) {
    return {
      kind: "energy",
      version,
      rounds: CHECK_ROUNDS,
      idleSeconds: CHECK_IDLE_SECONDS,
      workSeconds: CHECK_WORK_SECONDS,
      settleSeconds: CHECK_SETTLE_SECONDS,
      commands,
      sizes,
    };
  }
  return {
    kind: "energy",
    version,
    rounds,
    idleSeconds: DEFAULT_ENERGY_IDLE_SECONDS,
    workSeconds: DEFAULT_ENERGY_WORK_SECONDS,
    settleSeconds: DEFAULT_ENERGY_SETTLE_SECONDS,
    commands,
    sizes,
  };
}

type OptionValue = { value: string | undefined; index: number };

function readOptionValue(
  argument: string,
  args: ReadonlyArray<string>,
  index: number,
): OptionValue {
  const separator = argument.indexOf("=");
  if (separator !== -1) {
    return { value: argument.slice(separator + 1), index };
  }
  const next = args[index + 1];
  if (next === undefined) {
    return { value: undefined, index };
  }
  return { value: next, index: index + 1 };
}

function parseSizes(text: string): Array<number> | undefined {
  const parts = text.split(",");
  if (text.length === 0 || parts.some((part) => part.length === 0)) {
    return undefined;
  }
  const sizes: Array<number> = [];
  for (const part of parts) {
    const value = parsePositiveInteger(part);
    if (value === undefined) {
      return undefined;
    }
    if (!sizes.includes(value)) {
      sizes.push(value);
    }
  }
  return sizes;
}

function parseCommands(text: string | undefined): Array<string> | undefined {
  if (text === undefined || text.length === 0) {
    return undefined;
  }
  const parts = text.split(",");
  if (parts.some((part) => part.length === 0)) {
    return undefined;
  }
  for (const part of parts) {
    if (!COMMAND_NAMES.includes(part)) {
      return undefined;
    }
  }
  return selectCommands(parts).map((command) => command.name);
}

function parsePositiveInteger(text: string | undefined): number | undefined {
  const value = parseNonNegativeInteger(text);
  if (value === undefined || value === 0) {
    return undefined;
  }
  return value;
}

function parseNonNegativeInteger(text: string | undefined): number | undefined {
  if (text === undefined || !/^[0-9]+$/.test(text)) {
    return undefined;
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value)) {
    return undefined;
  }
  return value;
}

export const USAGE = [
  "Usage:",
  "  bun run measure time <version|local> [--sizes 100,1000,10000] [--runs 30] [--warmup 3] [--commands list,view,...] [--compile-cache off|warm|cold|disabled]",
  "  bun run measure profile <version|local> [--sizes 100] [--runs 10] [--warmup 3] [--commands list,view,...]",
  "  bun run measure energy <version|local> [--rounds 5] [--check] [--sizes 100,10000] [--commands list,view,...]",
  "  bun run measure disk <version|local>",
  "",
  "  local packs the work tree and measures that build instead of a published version.",
  "",
  "Commands:",
  `  ${COMMAND_NAMES.join(", ")}`,
].join("\n");
