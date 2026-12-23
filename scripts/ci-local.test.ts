import { expect, test } from "bun:test";
import { join } from "node:path";

import { CI_ONLY_JOBS, formatResults, readJobs, selectJobs } from "./ci-local.ts";

const repositoryDirectory = join(import.meta.dir, "..");
const workflowPath = join(repositoryDirectory, ".github/workflows/test.yml");

test("every CI job runs at least one package script, and each script exists", async () => {
  const jobs = readJobs(await Bun.file(workflowPath).text());
  const { scripts } = (await Bun.file(join(repositoryDirectory, "package.json")).json()) as {
    scripts: Record<string, string>;
  };

  expect(jobs.length).toBeGreaterThan(0);
  for (const job of jobs) {
    expect(job.commands.length).toBeGreaterThan(0);
    for (const command of job.commands) {
      expect(Object.keys(scripts)).toContain(command.slice("bun run ".length));
    }
  }
});

test("the jobs left out of a local run exist, and only they run on Windows or wait for a release push", async () => {
  const { jobs } = Bun.YAML.parse(await Bun.file(workflowPath).text()) as {
    jobs: Record<string, { "runs-on": string; needs?: string }>;
  };
  const special = Object.entries(jobs)
    .filter(
      ([name, job]) =>
        name === "release-push" ||
        job.needs === "release-push" ||
        job["runs-on"] !== "ubuntu-latest",
    )
    .map(([name]) => name);

  expect(special).toEqual(CI_ONLY_JOBS);
});

test("a job keeps its bun run scripts without CI arguments and records its systems", () => {
  const workflow = `
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        shard: [1, 2]
    steps:
      - uses: actions/checkout@v4
      - run: bun install
      - run: |
          bun --eval 'console.log(1)'
      - run: bun run test --shard=\${{ matrix.shard }}/2 --timings=scripts/test-timings.json
  codex:
    runs-on: \${{ matrix.os }}
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
    steps:
      - run: bun run codex:typecheck
      - run: bun run codex:test
`;

  expect(readJobs(workflow)).toEqual([
    { name: "test", commands: ["bun run test"], systems: ["ubuntu-latest"] },
    {
      name: "codex",
      commands: ["bun run codex:typecheck", "bun run codex:test"],
      systems: ["ubuntu-latest", "windows-latest"],
    },
  ]);
});

test.each([
  { files: [], jobs: [] },
  { files: ["docs/src/pages/index.astro"], jobs: [] },
  { files: ["integrations/codex/src/panel.ts"], jobs: ["test", "release", "codex"] },
  { files: ["integrations/firefox/build.ts", "docs/README.md"], jobs: ["test", "release"] },
  {
    files: ["integrations/rex/zinn.lua", "integrations/opencode/inspector/pkg/data.ts"],
    jobs: ["test", "release", "opencode", "rex"],
  },
  {
    files: ["docs/README.md", "packages/core/src/db.ts"],
    jobs: ["test", "release", "stress", "opencode", "rex", "codex"],
  },
  { files: ["scripts/test.ts"], jobs: ["test", "release", "stress", "opencode", "rex", "codex"] },
])("changed files $files select the jobs $jobs", ({ files, jobs }) => {
  const jobNames = ["test", "release", "stress", "opencode", "rex", "codex"];

  expect(selectJobs(files, jobNames)).toEqual([...jobs]);
});

test("a skipped job names why it did not run", () => {
  const job = { name: "opencode", commands: ["bun run opencode:test"], systems: ["ubuntu-latest"] };
  expect(formatResults([{ job, outcome: "skipped", seconds: 0 }])).toEqual([
    "  opencode  skipped  no changed file affects it",
  ]);
  expect(
    formatResults([{ job, outcome: "skipped", seconds: 0, skipReason: "metered network" }]),
  ).toEqual(["  opencode  skipped  metered network"]);
});

test("every change selects the lint job", () => {
  expect(selectJobs([], ["lint", "test"])).toEqual([]);
  expect(selectJobs(["docs/src/pages/index.astro"], ["lint", "test"])).toEqual(["lint"]);
  expect(
    selectJobs(["integrations/firefox/build.ts"], ["lint", "test", "release", "codex"]),
  ).toEqual(["lint", "test", "release"]);
});
