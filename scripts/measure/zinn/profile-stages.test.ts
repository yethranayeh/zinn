import type { CpuProfile, StageTimes } from "./profile-stages.ts";

import { expect, test } from "bun:test";

import { measureStages, PROFILE_STAGES } from "./profile-stages.ts";
import { summarizeProfiledRuns } from "./profile.ts";

type Frame = [functionName: string, url: string, line?: number, column?: number];

const INSTALL = "file:///install/node_modules/@zinn-dev/cli";
const ENTRY: Frame = ["", `${INSTALL}/index.js`, 0, 0];
const BUNDLE = `${INSTALL}/src/cli.js`;

/** Line numbers in a profile are zero-based, so they match the indexes here. */
const BUNDLE_LINES = [
  "var __esm = (fn, res, err) => () => {",
  "// node_modules/zod/v4/core/parse.js",
  "function parse() {}",
  "// node_modules/@zinn-dev/core/src/sqlite/node.js",
  "function exec() {}",
  "// node_modules/@zinn-dev/core/src/operations/task.js",
  "function listTasks() {}",
  "// src/cli.js",
  "function runCommandLine() {}",
];
const SETUP_HELPER: Frame = ["", BUNDLE, 0, 10];
const PARSE: Frame = ["parse", BUNDLE, 2];
const EXEC: Frame = ["exec", BUNDLE, 4];
const LIST_TASKS: Frame = ["listTasks", BUNDLE, 6];
const RUN: Frame = ["runCommandLine", BUNDLE, 8];

/** Builds a profile with one sample of one millisecond per stack, outermost frame first. */
function profileOf(stacks: Array<Array<Frame>>): CpuProfile {
  const root = { functionName: "(root)", url: "", lineNumber: -1, columnNumber: -1 };
  const nodes: CpuProfile["nodes"] = [{ id: 1, callFrame: root, children: [] }];
  const samples = stacks.map((stack) => {
    let parent = nodes[0]!;
    for (const [functionName, url, lineNumber = 0, columnNumber = 1] of stack) {
      const callFrame = { functionName, url, lineNumber, columnNumber };
      const node = { id: nodes.length + 1, callFrame, children: [] };
      parent.children!.push(node.id);
      nodes.push(node);
      parent = node;
    }
    return parent.id;
  });
  return {
    nodes,
    samples,
    startTime: 0,
    endTime: stacks.length * 1_000,
    timeDeltas: stacks.map((_, index) => (index === 0 ? 0 : 1_000)),
  };
}

/** Only cli.js is a bundle. */
function readSource(filePath: string): string {
  return filePath.endsWith("/src/cli.js") ? BUNDLE_LINES.join("\n") : "";
}

function stageOfStack(stack: Array<Frame>): string {
  const times = measureStages(profileOf([stack]), readSource);
  return PROFILE_STAGES.filter((stage) => times[stage] > 0).join(" ");
}

test("bundled code counts for the package its module came from", () => {
  expect(stageOfStack([RUN])).toBe("cli");
  expect(stageOfStack([RUN, LIST_TASKS])).toBe("core");
  expect(stageOfStack([RUN, LIST_TASKS, EXEC])).toBe("sqlite");
  expect(stageOfStack([RUN, LIST_TASKS, PARSE])).toBe("libraries");
});

test("separate files count for the package that holds them", () => {
  const core = "file:///install/node_modules/.pnpm/core/node_modules/@zinn-dev/core/src";
  expect(stageOfStack([["run", `${INSTALL}/src/lib.js`, 5]])).toBe("cli");
  expect(stageOfStack([["list", `${core}/operations/task.js`, 5]])).toBe("core");
  expect(stageOfStack([["all", `${core}/sqlite/node.js`, 5]])).toBe("sqlite");
});

test("Node and native frames count for the code that called them", () => {
  expect(stageOfStack([RUN, ["writeSync", "node:fs"], ["writeString", ""]])).toBe("cli");
  expect(stageOfStack([["bootstrap", "node:internal/bootstrap/node"]])).toBe("node");
});

test("loading and setting up modules is one stage, and running the command is not", () => {
  const loader: Frame = ["run", "node:internal/modules/esm/module_job"];
  expect(stageOfStack([loader])).toBe("modules");
  expect(stageOfStack([RUN, loader])).toBe("modules");
  expect(stageOfStack([RUN, SETUP_HELPER, PARSE])).toBe("modules");
  expect(stageOfStack([loader, ["", BUNDLE, 0, 0], PARSE])).toBe("modules");
  expect(stageOfStack([loader, ENTRY, RUN])).toBe("cli");
});

test("waiting for another program, garbage collection and idle time are kept apart", () => {
  const spawn: Frame = ["execFileSync", "node:child_process"];
  expect(stageOfStack([RUN, spawn, ["spawnSync", "node:internal/child_process"]])).toBe(
    "subprocess",
  );
  expect(stageOfStack([["(garbage collector)", ""]])).toBe("gc");
  expect(stageOfStack([["(idle)", ""]])).toBe("idle");
  expect(stageOfStack([["(program)", ""]])).toBe("native");
});

test("the stages add up to the profile, and the time before the first sample is Node's", () => {
  const profile = profileOf([[RUN], [RUN, EXEC], [RUN]]);
  profile.timeDeltas[0] = 2_000;
  profile.endTime += 2_500;
  const times = measureStages(profile, readSource);
  expect(times).toMatchObject({ node: 2, cli: 2.5, sqlite: 1 });
  expect(Object.values(times).reduce((total, time) => total + time, 0)).toBeCloseTo(5.5);
});

test("the summary's shares weigh every run by its length and add up to one", () => {
  const empty = Object.fromEntries(PROFILE_STAGES.map((stage) => [stage, 0])) as StageTimes;
  const summary = summarizeProfiledRuns([
    { plainWallMs: 20, profiledWallMs: 30, profileMs: 10, stagesMs: { ...empty, cli: 10 } },
    { plainWallMs: 40, profiledWallMs: 50, profileMs: 30, stagesMs: { ...empty, core: 30 } },
  ]);
  expect(summary).toMatchObject({ plainWallMs: 30, profiledWallMs: 40, profileMs: 20 });
  expect(summary.shares).toEqual({ ...empty, cli: 0.25, core: 0.75 });
});
