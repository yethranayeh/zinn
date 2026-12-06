import { expect, test } from "bun:test";
import { join } from "node:path";

import { readJobs, selectJobs } from "./ci-local.ts";

const repositoryDirectory = join(import.meta.dir, "..");

test("every CI job runs at least one package script, and each script exists", async () => {
  const jobs = readJobs(
    await Bun.file(join(repositoryDirectory, ".github/workflows/test.yml")).text(),
  );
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

test("every change selects the lint job", () => {
  expect(selectJobs([], ["lint", "test"])).toEqual([]);
  expect(selectJobs(["docs/src/pages/index.astro"], ["lint", "test"])).toEqual(["lint"]);
  expect(
    selectJobs(["integrations/firefox/build.ts"], ["lint", "test", "release", "codex"]),
  ).toEqual(["lint", "test", "release"]);
});
