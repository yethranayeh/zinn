/** Runs locally the CI jobs that the changes since origin/main can affect, one after another, and prints a summary. */
import { availableParallelism, loadavg } from "node:os";
import { join } from "node:path";

import { ALLOW_METERED_VARIABLE, shouldSkipDownloads } from "./network-cost.ts";

const WORKFLOW_PATH = ".github/workflows/test.yml";
const BASE_REF = "origin/main";
// Formatting and lint cover the whole repository, so every change runs this job.
const LINT_JOB = "lint";
// The website's own checks have no CI job.
const WEBSITE_DIRECTORY = "docs/";
const INTEGRATIONS_DIRECTORY = "integrations/";
// Every change inside an integration runs these jobs besides the integration's own job.
const INTEGRATION_SHARED_JOBS = ["test", "release"];
// A step's `bun run <script>`, without the arguments that only CI needs (shards, timings, runner paths).
const RUN_SCRIPT_PATTERN = /^bun run ([\w:-]+)/;
/** Jobs without a local run: one decides whether the push is a release, the others repeat jobs on Windows. */
export const CI_ONLY_JOBS = [
  "release-push",
  "test-windows",
  "node-sqlite-windows",
  "codex-windows",
];
// Jobs that download packages: the OpenCode package test installs from npm.
const DOWNLOADING_JOBS = new Set(["opencode"]);
const METERED_SKIP_REASON = `metered network, set ${ALLOW_METERED_VARIABLE}=1 to run it`;

export type Job = { name: string; commands: Array<string>; systems: Array<string> };
type WorkflowJob = {
  "runs-on": string;
  strategy?: { matrix?: { os?: Array<string> } };
  steps: Array<{ run?: string }>;
};
type JobResult = {
  job: Job;
  outcome: "passed" | "failed" | "skipped";
  seconds: number;
  failedCommand?: string;
  skipReason?: string;
};

/** Each workflow job that can run locally, with the package scripts its steps run and the systems CI runs it on. */
export function readJobs(workflowText: string): Array<Job> {
  const workflow = Bun.YAML.parse(workflowText) as { jobs: Record<string, WorkflowJob> };
  const localJobs = Object.entries(workflow.jobs).filter(([name]) => !CI_ONLY_JOBS.includes(name));
  return localJobs.map(([name, job]) => ({
    name,
    commands: job.steps.flatMap((step) => {
      const match = RUN_SCRIPT_PATTERN.exec(step.run?.trim() ?? "");
      return match === null ? [] : [`bun run ${match[1]}`];
    }),
    systems: job.strategy?.matrix?.os ?? [job["runs-on"]],
  }));
}

/**
 * Workflow jobs affected by changed files, in workflow order:
 * - Every file affects the lint job.
 * - Any file outside the website and integrations affects every job.
 */
export function selectJobs(changedFiles: ReadonlyArray<string>, jobNames: ReadonlyArray<string>) {
  const selected = new Set<string>();
  for (const path of changedFiles) {
    selected.add(LINT_JOB);

    if (path.startsWith(WEBSITE_DIRECTORY)) {
      continue;
    }

    if (!path.startsWith(INTEGRATIONS_DIRECTORY)) {
      return [...jobNames];
    }

    const integration = path.slice(INTEGRATIONS_DIRECTORY.length).split("/")[0]!;
    for (const name of [...INTEGRATION_SHARED_JOBS, integration]) {
      selected.add(name);
    }
  }

  return jobNames.filter((name) => selected.has(name));
}

function git(args: Array<string>) {
  const result = Bun.spawnSync(["git", ...args], { stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`);
  }

  return result.stdout.toString().trim();
}

function lines(text: string) {
  return text === "" ? [] : text.split("\n");
}

async function runJob(job: Job): Promise<JobResult> {
  const startedAt = performance.now();
  for (const command of job.commands) {
    console.log(`\n== ${job.name}: ${command}`);
    const child = Bun.spawn(command.split(" "), {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    const exitCode = await child.exited;

    if (exitCode !== 0) {
      const seconds = (performance.now() - startedAt) / 1000;
      return { job, outcome: "failed", seconds, failedCommand: `${command} (exit ${exitCode})` };
    }
  }
  return { job, outcome: "passed", seconds: (performance.now() - startedAt) / 1000 };
}

export function formatResults(results: Array<JobResult>) {
  const width = Math.max(...results.map((result) => result.job.name.length));
  return results.map(({ job, outcome, seconds, failedCommand, skipReason }) => {
    const name = job.name.padEnd(width);
    if (outcome === "skipped") {
      return `  ${name}  skipped  ${skipReason ?? "no changed file affects it"}`;
    }
    const detail = failedCommand === undefined ? job.commands.join(", ") : `at ${failedCommand}`;
    return `  ${name}  ${outcome.padEnd(7)}  ${seconds.toFixed(1).padStart(6)} s  ${detail}  (CI: ${job.systems.join(", ")})`;
  });
}

async function main() {
  const repositoryDirectory = join(import.meta.dir, "..");
  process.chdir(repositoryDirectory);
  const jobs = readJobs(await Bun.file(WORKFLOW_PATH).text());
  const jobNames = jobs.map((job) => job.name);
  const requested = process.argv.slice(2);
  const unknown = requested.filter((name) => !jobNames.includes(name));
  if (unknown.length > 0) {
    console.error(
      `Unknown job: ${unknown.join(", ")}. The jobs in ${WORKFLOW_PATH} are ${jobNames.join(", ")}.`,
    );
    process.exitCode = 1;
    return;
  }

  const base = git(["merge-base", BASE_REF, "HEAD"]);
  const commits = Number(git(["rev-list", "--count", `${BASE_REF}..HEAD`]));
  const uncommitted = lines(git(["status", "--porcelain"])).length > 0;
  const changedFiles = [
    ...lines(git(["diff", "--name-only", base])),
    ...lines(git(["ls-files", "--others", "--exclude-standard"])),
  ];
  const selected = requested.length > 0 ? requested : selectJobs(changedFiles, jobNames);
  const changes = `${commits} ${commits === 1 ? "commit" : "commits"} since ${BASE_REF} (${base.slice(0, 7)})${uncommitted ? " and uncommitted changes" : ""}`;
  if (selected.length === 0) {
    console.log(`Local CI: ${changes}. No changed file affects a CI job, so nothing ran.`);
    return;
  }

  const isSkippingDownloads =
    selected.some((name) => DOWNLOADING_JOBS.has(name)) && shouldSkipDownloads();
  const loadAtStart = loadavg()[0]!;
  const results: Array<JobResult> = [];
  for (const job of jobs) {
    const isMeteredSkip = isSkippingDownloads && DOWNLOADING_JOBS.has(job.name);
    if (!selected.includes(job.name)) {
      results.push({ job, outcome: "skipped", seconds: 0 });
    } else if (isMeteredSkip) {
      results.push({ job, outcome: "skipped", seconds: 0, skipReason: METERED_SKIP_REASON });
    } else {
      results.push(await runJob(job));
    }
  }
  const meteredSkips = results.filter((result) => result.skipReason === METERED_SKIP_REASON).length;
  const failed = results.filter((result) => result.outcome === "failed").length;
  const ran = requested.length > 0 ? "the requested jobs" : "the jobs these changes affect";
  console.log(
    [
      "",
      `Local CI ${failed > 0 ? `failed: ${failed} of ${selected.length} jobs` : "passed"}, ${ran}: ${changes}.${meteredSkips > 0 ? ` ${meteredSkips} of them did not run on this metered network.` : ""}`,
      ...formatResults(results),
      `Ran on ${process.platform}, load average ${loadAtStart.toFixed(1)} at start and ${loadavg()[0]!.toFixed(1)} at end, ${availableParallelism()} CPUs. CI runs each job on the systems in parentheses, and repeats test, test:node and codex on Windows when a push releases a package.`,
    ].join("\n"),
  );
  process.exitCode = failed > 0 ? 1 : 0;
}

if (import.meta.main) {
  await main();
}
