/** The profile mode: where a command spends its time, from Node's CPU profiler. */

import type { Runner } from "../runner.ts";
import type { ProfileArguments } from "./args.ts";
import type { CommandSpec } from "./commands.ts";
import type { CpuProfile, StageTimes } from "./profile-stages.ts";
import type { InstallInfo } from "./setup.ts";

import { readFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { createRecordFolder, writeJson, writeMeta } from "../record.ts";
import { selectCommands } from "./commands.ts";
import { measuredEnvironment, runWithEnvironment } from "./exec.ts";
import { buildPrepareCommand } from "./hyperfine.ts";
import { buildMeta } from "./meta.ts";
import { removeRunDirectory, resolveScratchDirectory } from "./paths.ts";
import { measureStages, PROFILE_STAGES } from "./profile-stages.ts";
import { formatProfileTable } from "./report.ts";
import { ensureFixture, fixtureDatabasePath, fixtureSpec } from "./setup.ts";
import { median } from "./stats.ts";
import { readLoadAverages } from "./system.ts";

/** Node's default of 1000 takes too few samples of a run this short. */
const SAMPLING_INTERVAL_MICROSECONDS = 100;
const MICROSECONDS_PER_MILLISECOND = 1_000;
const PROFILES_FOLDER = "profiles";

export type ProfiledRun = {
  /** The same command without the profiler, run just before. */
  plainWallMs: number;
  profiledWallMs: number;
  profileMs: number;
  stagesMs: StageTimes;
};

export type ProfileSummary = {
  plainWallMs: number;
  profiledWallMs: number;
  profileMs: number;
  /** Each stage's part of the profiled time over all runs. They add up to 1. */
  shares: StageTimes;
};

export function summarizeProfiledRuns(runs: ReadonlyArray<ProfiledRun>): ProfileSummary {
  const profiledTotal = runs.reduce((total, run) => total + run.profileMs, 0);
  const shares = Object.fromEntries(
    PROFILE_STAGES.map((stage) => [
      stage,
      runs.reduce((total, run) => total + run.stagesMs[stage], 0) / profiledTotal,
    ]),
  ) as StageTimes;
  return {
    plainWallMs: median(runs.map((run) => run.plainWallMs)),
    profiledWallMs: median(runs.map((run) => run.profiledWallMs)),
    profileMs: median(runs.map((run) => run.profileMs)),
    shares,
  };
}

export async function runProfile(options: {
  parsed: ProfileArguments;
  version: string;
  arguments: ReadonlyArray<string>;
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
  for (const tasks of options.parsed.sizes) {
    await ensureFixture({
      spec: fixtureSpec(tasks, true),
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
    `profile-${options.version}`,
    startedAt,
  );
  const profilesDirectory = path.join(recordDirectory, PROFILES_FOLDER);
  await mkdir(profilesDirectory);

  const scratch = resolveScratchDirectory(runsDirectory, "profile");
  const databasePath = fixtureDatabasePath(runsDirectory, "profile");
  const environment = measuredEnvironment(scratch);

  async function runOnce(
    command: CommandSpec,
    prepare: string,
    nodeArguments: ReadonlyArray<string>,
  ): Promise<number> {
    const prepared = await options.runner.capture(["/bin/sh", "-c", prepare]);
    if (prepared.exitCode !== 0) {
      throw new Error(`Copying the fixture failed:\n${prepared.stderr.trim()}`);
    }
    const start = performance.now();
    const result = await runWithEnvironment(
      [options.nodePath, ...nodeArguments, options.install.cliIndex, ...command.args],
      { cwd: options.workDirectory, environment },
    );
    const wallMs = performance.now() - start;
    if (result.exitCode !== 0) {
      throw new Error(
        `${command.name} failed with exit code ${result.exitCode}:\n${result.stderr.trim()}`,
      );
    }
    return wallMs;
  }

  const sizes = [];
  for (const tasks of options.parsed.sizes) {
    await removeRunDirectory(scratch, runsDirectory);
    await mkdir(path.dirname(databasePath), { recursive: true });
    const prepare = buildPrepareCommand({
      databasePath,
      backupDirectory: path.join(scratch, "backups"),
      fixtureDatabasePath: fixtureDatabasePath(fixturesDirectory, fixtureSpec(tasks, true).name),
    });

    const commands = [];
    for (const command of selectCommands(options.parsed.commands)) {
      console.log(`Profiling ${command.name} at ${tasks} tasks`);
      for (let count = 0; count < options.parsed.warmup; count++) {
        await runOnce(command, prepare, []);
      }
      const runs: Array<ProfiledRun> = [];
      for (let count = 1; count <= options.parsed.runs; count++) {
        const plainWallMs = await runOnce(command, prepare, []);
        const profileName = `${command.name}-t${tasks}-${count}.cpuprofile`;
        const profiledWallMs = await runOnce(command, prepare, [
          "--cpu-prof",
          `--cpu-prof-interval=${SAMPLING_INTERVAL_MICROSECONDS}`,
          `--cpu-prof-dir=${profilesDirectory}`,
          `--cpu-prof-name=${profileName}`,
        ]);
        const profile = JSON.parse(
          await readFile(path.join(profilesDirectory, profileName), "utf8"),
        ) as CpuProfile;
        runs.push({
          plainWallMs,
          profiledWallMs,
          profileMs: (profile.endTime - profile.startTime) / MICROSECONDS_PER_MILLISECOND,
          stagesMs: measureStages(profile, (filePath) => readFileSync(filePath, "utf8")),
        });
      }
      commands.push({ command: command.name, ...summarizeProfiledRuns(runs), runs });
    }
    sizes.push({ tasks, commands });
  }
  await writeJson(recordDirectory, "profile.json", {
    version: options.version,
    samplingIntervalMicroseconds: SAMPLING_INTERVAL_MICROSECONDS,
    sizes,
  });

  const endedAt = new Date();
  const loadEnd = await readLoadAverages(options.runner);
  await writeMeta(
    recordDirectory,
    await buildMeta({
      mode: "profile",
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

  for (const size of sizes) {
    console.log(formatProfileTable(size.tasks, size.commands).join("\n"));
    console.log("");
  }
  console.log(`Results: ${recordDirectory}`);
}
