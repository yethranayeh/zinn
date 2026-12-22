/** The energy mode: Zinn's workloads and fixtures, measured by benchdown. */

import type { Runner } from "../runner.ts";
import type { EnergyArguments } from "./args.ts";
import type { FixedEnvironment } from "./exec.ts";
import type { InstallInfo } from "./setup.ts";

import { mkdir } from "node:fs/promises";
import path from "node:path";

import { commandLine } from "../format.ts";
import { createRecordFolder, writeMeta } from "../record.ts";
import { DEFAULT_ENERGY_SIZES } from "./args.ts";
import { COMMAND_NAMES, selectCommands } from "./commands.ts";
import { measuredEnvironment } from "./exec.ts";
import { buildMeta } from "./meta.ts";
import { resolveScratchDirectory } from "./paths.ts";
import { ensureFixture, fixtureDatabasePath, fixtureSpec } from "./setup.ts";
import { readLoadAverages } from "./system.ts";

/** The benchdown release energy records are made with. Another version can change the figures. */
export const BENCHDOWN_VERSION = "0.1.1";

/** The folder in a record that holds benchdown's own files. */
const BENCHDOWN_FOLDER = "benchdown";

/** Arguments for the plain node run that has no fixture. */
const NODE_ARGS = ["-e", "0"] as const;

/** The fixtures the default workload set uses. */
const SMALL_FIXTURE_TASKS = 100;
const LARGE_FIXTURE_TASKS = 10_000;

type PlannedWorkload = {
  /** Undefined for the plain node run. */
  command: string | undefined;
  size: number | undefined;
};

/** The default set: node, four commands at 100 tasks, and list at 10000 tasks. */
export const DEFAULT_ENERGY_WORKLOADS: ReadonlyArray<PlannedWorkload> = [
  { command: undefined, size: undefined },
  { command: "list", size: SMALL_FIXTURE_TASKS },
  { command: "list-json", size: SMALL_FIXTURE_TASKS },
  { command: "view", size: SMALL_FIXTURE_TASKS },
  { command: "create", size: SMALL_FIXTURE_TASKS },
  { command: "list", size: LARGE_FIXTURE_TASKS },
];

export function energyWorkloadPlan(arguments_: EnergyArguments): Array<PlannedWorkload> {
  if (arguments_.commands === undefined && arguments_.sizes === undefined) {
    return DEFAULT_ENERGY_WORKLOADS.map((entry) => ({ ...entry }));
  }
  const commands = arguments_.commands ?? [...COMMAND_NAMES];
  const sizes = arguments_.sizes ?? [...DEFAULT_ENERGY_SIZES];
  const plan: Array<PlannedWorkload> = [{ command: undefined, size: undefined }];
  for (const command of commands) {
    for (const size of sizes) {
      plan.push({ command, size });
    }
  }
  return plan;
}

export function energyWorkloadLabel(entry: PlannedWorkload): string {
  if (entry.command === undefined) {
    return "node";
  }
  if (entry.size === undefined) {
    throw new Error(`The ${entry.command} workload needs a fixture size`);
  }
  return `${entry.command}@${entry.size}`;
}

export type EnergyWorkload = {
  label: string;
  /** The command line benchdown measures, split without a shell. */
  command: string;
  /** Empties the scratch folder and copies the fixture in, before each block. */
  prepare: string;
};

export function createEnergyWorkloads(options: {
  plan: ReadonlyArray<PlannedWorkload>;
  fixturesDirectory: string;
  scratch: string;
  cliIndex: string;
  nodePath: string;
}): Array<EnergyWorkload> {
  const dataDirectory = path.join(options.scratch, "data");
  return options.plan.map((entry) => {
    const label = energyWorkloadLabel(entry);
    const command = entry.command === undefined ? undefined : selectCommands([entry.command])[0];
    if (entry.command !== undefined && command === undefined) {
      throw new Error(`Unknown command in the energy plan: ${entry.command}`);
    }
    const argv =
      command === undefined
        ? [options.nodePath, ...NODE_ARGS]
        : [options.nodePath, options.cliIndex, ...command.args];
    const steps = [
      ["rm", "-rf", options.scratch],
      ["mkdir", "-p", dataDirectory],
    ];
    if (entry.size !== undefined) {
      const fixture = fixtureSpec(entry.size, true);
      steps.push([
        "cp",
        fixtureDatabasePath(options.fixturesDirectory, fixture.name),
        path.join(dataDirectory, "zinn.sqlite"),
      ]);
    }
    return {
      label,
      command: commandLine(argv),
      prepare: commandLine(["/bin/sh", "-c", steps.map(commandLine).join(" && ")]),
    };
  });
}

export function buildBenchdownArguments(options: {
  parsed: EnergyArguments;
  workloads: ReadonlyArray<EnergyWorkload>;
  environment: FixedEnvironment;
  workDirectory: string;
  outputDirectory: string;
}): Array<string> {
  return [
    "benchdown",
    "run",
    "--shell=none",
    `--rounds=${options.parsed.rounds}`,
    `--idle=${options.parsed.idleSeconds}`,
    `--work=${options.parsed.workSeconds}`,
    `--settle=${options.parsed.settleSeconds}`,
    `--cwd=${options.workDirectory}`,
    "--env-clear",
    ...Object.entries(options.environment).map(([name, value]) => `--env=${name}=${value}`),
    `--out=${options.outputDirectory}`,
    ...options.workloads.flatMap((workload) => [
      `--command-name=${workload.label}`,
      `--prepare=${workload.prepare}`,
    ]),
    "--",
    ...options.workloads.map((workload) => workload.command),
  ];
}

/** Throws unless the benchdown on PATH is the pinned version. */
export async function checkBenchdownVersion(
  runner: Runner,
  findProgram: (name: string) => string | null = Bun.which,
): Promise<void> {
  const install = `Install it with: cargo install benchdown --version ${BENCHDOWN_VERSION} --locked`;
  if (findProgram("benchdown") === null) {
    throw new Error(`Energy mode needs benchdown ${BENCHDOWN_VERSION} on PATH. ${install}`);
  }
  const result = await runner.capture(["benchdown", "--version"]);
  const found = result.stdout.trim();
  if (result.exitCode !== 0 || found !== `benchdown ${BENCHDOWN_VERSION}`) {
    throw new Error(
      `Energy mode needs benchdown ${BENCHDOWN_VERSION}, found: ${found || result.stderr.trim()}. ${install}`,
    );
  }
}

type EnergyRunOptions = {
  parsed: EnergyArguments;
  version: string;
  arguments: ReadonlyArray<string>;
  runner: Runner;
  repositoryRoot: string;
  resultsDirectory: string;
  workDirectory: string;
  install: InstallInfo;
  nodePath: string;
  nodeVersion: string;
};

export async function runEnergy(options: EnergyRunOptions): Promise<void> {
  await checkBenchdownVersion(options.runner);

  const fixturesDirectory = path.join(options.workDirectory, "fixtures");
  const runsDirectory = path.join(options.workDirectory, "runs");
  await mkdir(fixturesDirectory, { recursive: true });
  await mkdir(runsDirectory, { recursive: true });

  const plan = energyWorkloadPlan(options.parsed);
  const sizes = new Set(plan.flatMap((entry) => (entry.size === undefined ? [] : [entry.size])));
  for (const tasks of sizes) {
    await ensureFixture({
      spec: fixtureSpec(tasks, true),
      fixturesDirectory,
      workDirectory: options.workDirectory,
      coreIndex: options.install.coreIndex,
      nodePath: options.nodePath,
    });
  }

  // The prepare commands delete this folder, so it is checked to lie inside the runs folder.
  const scratch = resolveScratchDirectory(runsDirectory, path.join("energy", "dir"));
  const startedAt = new Date();
  const loadStart = await readLoadAverages(options.runner);
  const recordDirectory = await createRecordFolder(
    options.resultsDirectory,
    `energy-${options.version}`,
    startedAt,
  );
  // The terminal stays attached, so sudo can ask for a password.
  const result = await options.runner.interactive(
    buildBenchdownArguments({
      parsed: options.parsed,
      workloads: createEnergyWorkloads({
        plan,
        fixturesDirectory,
        scratch,
        cliIndex: options.install.cliIndex,
        nodePath: options.nodePath,
      }),
      environment: measuredEnvironment(scratch),
      workDirectory: options.workDirectory,
      outputDirectory: path.join(recordDirectory, BENCHDOWN_FOLDER),
    }),
  );
  if (result.exitCode !== 0) {
    throw new Error(`benchdown failed with exit code ${result.exitCode}`);
  }

  const endedAt = new Date();
  const loadEnd = await readLoadAverages(options.runner);
  await writeMeta(
    recordDirectory,
    await buildMeta({
      mode: "energy",
      version: options.version,
      arguments: options.arguments,
      runner: options.runner,
      repositoryRoot: options.repositoryRoot,
      install: options.install,
      nodePath: options.nodePath,
      nodeVersion: options.nodeVersion,
      loadStart,
      loadEnd,
      startedAt,
      endedAt,
      extra: { benchdown: BENCHDOWN_VERSION },
    }),
  );
  console.log(`Results: ${recordDirectory}`);
}
