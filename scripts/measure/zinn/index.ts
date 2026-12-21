#!/usr/bin/env bun
/** Measures a published @zinn-dev/cli release, or a local build of the work tree, against cached fixtures. */

import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { analyze, formatAnalysis } from "../energy/analysis.ts";
import { parseBlocks } from "../energy/blocks.ts";
import { findContaminatedBlocks } from "../energy/gate.ts";
import { parsePowerLog } from "../energy/samples.ts";
import { createRunner, type Runner } from "../quiet-session/runner.ts";
import { parseSamplesFile } from "../quiet-session/sampler.ts";
import { createRecordFolder, writeJson, writeMeta } from "../record.ts";
import { parseArguments, USAGE, type TimeArguments } from "./args.ts";
import { selectCommands, STARTUP_COMMANDS } from "./commands.ts";
import { computeDiskSlopes, DISK_FIXTURES } from "./disk.ts";
import { runEnergy } from "./energy.ts";
import { measuredEnvironment, runWithEnvironment } from "./exec.ts";
import {
  buildCommandLine,
  buildCompileCacheResetCommand,
  buildHyperfineArguments,
  buildPrepareCommand,
  joinPrepareCommands,
  readHyperfineSummary,
  type CommandTiming,
  type HyperfineEntry,
} from "./hyperfine.ts";
import { LOCAL_BUILD, packLocalBuild, saveLocalBuild } from "./local-build.ts";
import { buildMeta } from "./meta.ts";
import { canonicalPath, isInside, removeRunDirectory, resolveScratchDirectory } from "./paths.ts";
import { formatTimingTable } from "./report.ts";
import {
  ensureFixture,
  ensureInstall,
  fixtureDatabasePath,
  fixtureSpec,
  type InstallInfo,
} from "./setup.ts";
import { readLoadAverages, readNodeVersion } from "./system.ts";

type FileEntry = {
  path: string;
  bytes: number;
};

type SingleRunOutput = {
  command: string;
  stdoutBytes: number;
  exitCode: number;
  databaseBytes: number;
  files: FileEntry[];
};

type SizeRecord = {
  tasks: number;
  fixture: string;
  fixtureBytes: number;
  commands: SingleRunOutput[];
};

const USAGE_ERROR_EXIT = 2;

/** The folder under a build's runs folder that holds Node's compile cache in --compile-cache runs. */
const COMPILE_CACHE_FOLDER = "compile-cache";

async function main(): Promise<number> {
  const parsed = parseArguments(process.argv.slice(2));
  if (parsed.kind === "error") {
    process.stderr.write(`${parsed.message}\n\n${USAGE}\n`);
    return USAGE_ERROR_EXIT;
  }
  if (parsed.kind === "energy-analyze") {
    await runEnergyAnalyze(parsed.powerPath, parsed.blocksPath, parsed.samplesPath);
    return 0;
  }

  const runner = createRunner();
  const nodePath = Bun.which("node");
  if (nodePath === null) {
    throw new Error("No node on PATH");
  }
  const repositoryRoot = realpathSync(path.resolve(import.meta.dir, "../../.."));
  const resultsDirectory = path.join(repositoryRoot, ".measure", "results");
  const measureRoot = canonicalPath(
    process.env.ZINN_MEASURE_HOME ?? path.join(homedir(), "Library", "Caches", "zinn-measure"),
  );
  // A local build is named by a checksum of its packed files, never by its version string.
  const localBuild =
    parsed.version === LOCAL_BUILD ? await packLocalBuild({ repositoryRoot, runner }) : undefined;
  const buildName = localBuild?.name ?? parsed.version;
  const workDirectory = canonicalPath(path.join(measureRoot, buildName));
  if (workDirectory === measureRoot || !isInside(workDirectory, measureRoot)) {
    throw new Error(`Refusing to use a work directory outside ${measureRoot}: ${workDirectory}`);
  }
  if (isInside(workDirectory, repositoryRoot)) {
    throw new Error(`Refusing to use a work directory inside the repository: ${workDirectory}`);
  }

  const install = await ensureInstall({
    version: buildName,
    workDirectory,
    runner,
    nodePath,
    localBuild:
      localBuild === undefined ? undefined : await saveLocalBuild(localBuild, workDirectory),
  });
  const nodeVersion = await readNodeVersion(runner, nodePath);
  const common = {
    version: buildName,
    arguments: process.argv.slice(2),
    runner,
    repositoryRoot,
    resultsDirectory,
    workDirectory,
    install,
    nodePath,
    nodeVersion,
  };
  if (parsed.kind === "time") {
    await runTime({ ...common, parsed });
  } else if (parsed.kind === "disk") {
    await runDisk(common);
  } else {
    await runEnergy({ ...common, parsed });
  }
  return 0;
}

async function runEnergyAnalyze(
  powerPath: string,
  blocksPath: string,
  samplesPath: string | undefined,
): Promise<void> {
  const [powerText, blocksText, samplesText] = await Promise.all([
    readFile(powerPath, "utf8"),
    readFile(blocksPath, "utf8"),
    samplesPath === undefined ? undefined : readFile(samplesPath, "utf8"),
  ]);
  const samples = parsePowerLog(powerText);
  const blocks = parseBlocks(blocksText);
  const contaminated =
    samplesText === undefined ? [] : findContaminatedBlocks(parseSamplesFile(samplesText), blocks);
  console.log(formatAnalysis(analyze(samples, blocks, contaminated)).join("\n"));
}

async function runTime(options: {
  parsed: TimeArguments;
  version: string;
  arguments: readonly string[];
  runner: Runner;
  repositoryRoot: string;
  resultsDirectory: string;
  workDirectory: string;
  install: InstallInfo;
  nodePath: string;
  nodeVersion: string;
}): Promise<void> {
  const fixturesDirectory = path.join(options.workDirectory, "fixtures");
  const runsDirectory = path.join(options.workDirectory, "runs");
  await mkdir(fixturesDirectory, { recursive: true });
  await mkdir(runsDirectory, { recursive: true });

  // The cache folder is checked to lie inside this build's runs folder, the only place a reset deletes.
  const compileCacheMode = options.parsed.compileCache;
  const compileCacheDirectory =
    compileCacheMode === "off" || compileCacheMode === "disabled"
      ? undefined
      : resolveScratchDirectory(runsDirectory, COMPILE_CACHE_FOLDER);
  if (compileCacheDirectory !== undefined) {
    await removeRunDirectory(compileCacheDirectory, runsDirectory);
  }
  const isCompileCacheDisabled = compileCacheMode === "disabled";
  const compileCacheResets =
    compileCacheMode === "cold" && compileCacheDirectory !== undefined
      ? [buildCompileCacheResetCommand(compileCacheDirectory)]
      : [];

  const selected = selectCommands(options.parsed.commands);
  for (const tasks of options.parsed.sizes) {
    const spec = fixtureSpec(tasks, true);
    await ensureFixture({
      spec,
      fixturesDirectory,
      workDirectory: options.workDirectory,
      coreIndex: options.install.coreIndex,
      nodePath: options.nodePath,
    });
  }

  const startedAt = new Date();
  const loadStart = await readLoadAverages(options.runner);
  const recordDirectory = await createRecordFolder(
    options.resultsDirectory,
    `time-${options.version}`,
    startedAt,
  );

  const sizeRecords: SizeRecord[] = [];
  const timingsBySize = new Map<number, Record<string, CommandTiming>>();

  for (const tasks of options.parsed.sizes) {
    const spec = fixtureSpec(tasks, true);
    const fixturePath = fixtureDatabasePath(fixturesDirectory, spec.name);
    const fixtureBytes = statSync(fixturePath).size;
    const scratch = resolveScratchDirectory(runsDirectory, `t${tasks}`);
    const commands: SingleRunOutput[] = [];

    for (const command of selected) {
      await prepareScratchDatabase(scratch, runsDirectory, fixturePath);
      const result = await runWithEnvironment(
        [options.nodePath, options.install.cliIndex, ...command.args],
        {
          cwd: options.workDirectory,
          environment: measuredEnvironment(scratch, compileCacheDirectory, isCompileCacheDisabled),
        },
      );
      if (result.exitCode !== 0) {
        throw new Error(
          `${command.name} at ${tasks} tasks failed with exit code ${result.exitCode}:\n${result.stderr.trim()}`,
        );
      }
      const databasePath = path.join(scratch, "data", "zinn.sqlite");
      commands.push({
        command: command.name,
        stdoutBytes: result.stdout.byteLength,
        exitCode: result.exitCode,
        databaseBytes: statSync(databasePath).size,
        files: listFiles(scratch),
      });
    }

    console.log(`Timing ${tasks} tasks`);
    const exportPath = path.join(recordDirectory, `t${tasks}.json`);
    const entries: HyperfineEntry[] = selected.map((command) => ({
      name: command.name,
      command: buildCommandLine({
        environment: measuredEnvironment(scratch, compileCacheDirectory, isCompileCacheDisabled),
        argv: [options.nodePath, options.install.cliIndex, ...command.args],
      }),
    }));
    const prepare = joinPrepareCommands([
      buildPrepareCommand({
        databasePath: path.join(scratch, "data", "zinn.sqlite"),
        backupDirectory: path.join(scratch, "backups"),
        fixtureDatabasePath: fixturePath,
      }),
      ...compileCacheResets,
    ]);
    await runHyperfine(
      options.runner,
      buildHyperfineArguments({
        runs: options.parsed.runs,
        warmup: options.parsed.warmup,
        ...(prepare === undefined ? {} : { prepare }),
        exportPath,
        entries,
      }),
      options.workDirectory,
    );
    timingsBySize.set(
      tasks,
      await readHyperfineSummary(
        exportPath,
        selected.map((command) => command.name),
      ),
    );
    sizeRecords.push({ tasks, fixture: spec.name, fixtureBytes, commands });
  }

  const startupScratch = resolveScratchDirectory(runsDirectory, "startup");
  await removeRunDirectory(startupScratch, runsDirectory);
  await mkdir(startupScratch, { recursive: true });
  console.log("Timing startup");
  const startupEntries: HyperfineEntry[] = STARTUP_COMMANDS.map((command) => ({
    name: command.name,
    command: buildCommandLine({
      environment: measuredEnvironment(
        startupScratch,
        compileCacheDirectory,
        isCompileCacheDisabled,
      ),
      argv: command.nodeOnly
        ? [options.nodePath, ...command.args]
        : [options.nodePath, options.install.cliIndex, ...command.args],
    }),
  }));
  const startupExportPath = path.join(recordDirectory, "startup.json");
  const startupPrepare = joinPrepareCommands(compileCacheResets);
  await runHyperfine(
    options.runner,
    buildHyperfineArguments({
      runs: options.parsed.runs,
      warmup: options.parsed.warmup,
      ...(startupPrepare === undefined ? {} : { prepare: startupPrepare }),
      exportPath: startupExportPath,
      entries: startupEntries,
    }),
    options.workDirectory,
  );
  await readHyperfineSummary(
    startupExportPath,
    STARTUP_COMMANDS.map((command) => command.name),
  );

  const compileCache =
    compileCacheDirectory === undefined
      ? { mode: compileCacheMode }
      : {
          mode: compileCacheMode,
          directory: compileCacheDirectory,
          files: existsSync(compileCacheDirectory) ? listFiles(compileCacheDirectory) : [],
        };
  await writeJson(recordDirectory, "outputs.json", {
    version: options.version,
    sizes: sizeRecords,
    compileCache,
  });

  const endedAt = new Date();
  const loadEnd = await readLoadAverages(options.runner);
  await writeMeta(
    recordDirectory,
    await buildMeta({
      mode: "time",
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
      extra: { compileCache: { mode: compileCacheMode, directory: compileCacheDirectory } },
    }),
  );

  for (const record of sizeRecords) {
    const timings = timingsBySize.get(record.tasks);
    if (timings === undefined) {
      throw new Error(`No timings for ${record.tasks} tasks`);
    }
    const outputByName = new Map(record.commands.map((entry) => [entry.command, entry]));
    const rows = selected.map((command) => {
      const timing = timings[command.name];
      const output = outputByName.get(command.name);
      if (timing === undefined || output === undefined) {
        throw new Error(`No measurement for ${command.name} at ${record.tasks} tasks`);
      }
      return {
        command: command.name,
        p50WallSeconds: timing.p50WallSeconds,
        p95WallSeconds: timing.p95WallSeconds,
        medianPeakBytes: timing.medianPeakBytes,
        stdoutBytes: output.stdoutBytes,
      };
    });
    console.log(formatTimingTable(record.tasks, record.fixture, rows).join("\n"));
    console.log("");
  }
  console.log(`Results: ${recordDirectory}`);
}

async function runDisk(options: {
  version: string;
  arguments: readonly string[];
  runner: Runner;
  repositoryRoot: string;
  resultsDirectory: string;
  workDirectory: string;
  install: InstallInfo;
  nodePath: string;
  nodeVersion: string;
}): Promise<void> {
  const fixturesDirectory = path.join(options.workDirectory, "fixtures");
  await mkdir(fixturesDirectory, { recursive: true });

  const sizes: Record<string, number> = {};
  for (const spec of DISK_FIXTURES) {
    sizes[spec.name] = await ensureFixture({
      spec,
      fixturesDirectory,
      workDirectory: options.workDirectory,
      coreIndex: options.install.coreIndex,
      nodePath: options.nodePath,
    });
  }

  const startedAt = new Date();
  const loadStart = await readLoadAverages(options.runner);
  const recordDirectory = await createRecordFolder(
    options.resultsDirectory,
    `disk-${options.version}`,
    startedAt,
  );
  const slopes = computeDiskSlopes(sizes);
  await writeJson(recordDirectory, "disk.json", { fixtures: sizes, ...slopes });

  const endedAt = new Date();
  const loadEnd = await readLoadAverages(options.runner);
  await writeMeta(
    recordDirectory,
    await buildMeta({
      mode: "disk",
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
    }),
  );

  for (const spec of DISK_FIXTURES) {
    console.log(`${spec.name}: ${sizes[spec.name]} bytes`);
  }
  console.log(`perTask: ${slopes.perTask} bytes`);
  console.log(`perComment: ${slopes.perComment} bytes`);
  console.log(`Results: ${recordDirectory}`);
}

async function runHyperfine(runner: Runner, args: readonly string[], cwd: string): Promise<void> {
  // Streamed, so each command's result reaches the terminal or session log as hyperfine prints it.
  const result = await runner.spawn(args, {
    cwd,
    onOutput: (output) => {
      const stream = output.stream === "stdout" ? process.stdout : process.stderr;
      stream.write(`${output.line}\n`);
    },
  }).done;
  if (result.exitCode !== 0) {
    throw new Error(`hyperfine failed with exit code ${result.exitCode}:\n${result.stderr.trim()}`);
  }
}

async function prepareScratchDatabase(
  scratch: string,
  runsDirectory: string,
  fixtureDatabase: string,
): Promise<void> {
  await removeRunDirectory(scratch, runsDirectory);
  await mkdir(path.join(scratch, "data"), { recursive: true });
  await copyFile(fixtureDatabase, path.join(scratch, "data", "zinn.sqlite"));
}

function listFiles(directory: string): FileEntry[] {
  const files: FileEntry[] = [];
  function walk(current: string, relative: string): void {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const entryRelative = relative === "" ? entry.name : `${relative}/${entry.name}`;
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(entryPath, entryRelative);
        continue;
      }
      if (entry.isFile()) {
        files.push({ path: entryRelative, bytes: statSync(entryPath).size });
      }
    }
  }
  walk(directory, "");
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(`measure failed: ${errorMessage(error)}\n`);
  process.exitCode = 1;
}
