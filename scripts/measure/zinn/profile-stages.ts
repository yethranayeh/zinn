/** Sorts the samples of one V8 CPU profile into the stages of a Zinn command. */

import { fileURLToPath } from "node:url";

/** Every stage, in the order a report prints them. Together they cover the whole profile. */
export const PROFILE_STAGES = [
  "node",
  "modules",
  "cli",
  "core",
  "libraries",
  "sqlite",
  "subprocess",
  "gc",
  "idle",
  "native",
] as const;
export type ProfileStage = (typeof PROFILE_STAGES)[number];
export type StageTimes = Record<ProfileStage, number>;

type CallFrame = {
  functionName: string;
  url: string;
  /** Zero-based, as V8 writes it. */
  lineNumber: number;
  columnNumber: number;
};

export type CpuProfile = {
  nodes: Array<{ id: number; callFrame: CallFrame; children?: Array<number> }>;
  /** Microseconds, like every time in the profile. */
  startTime: number;
  endTime: number;
  samples: Array<number>;
  timeDeltas: Array<number>;
};

type SourceStage = "cli" | "core" | "libraries" | "sqlite";

type SourceFile = {
  path: string;
  /** Where each bundled module starts, in line order. Empty for a file that is not a bundle. */
  modules: Array<{ line: number; path: string }>;
  /** The bundler's helper that runs a module's setup code on first use. */
  setupHelperLine: number | undefined;
};

const MICROSECONDS_PER_MILLISECOND = 1_000;
const BUNDLED_MODULE_PATTERN = /^\/\/ ((?:node_modules|src)\/\S+\.(?:[cm]?js|json))$/;
const SETUP_HELPER_PATTERN = /^var __esm = /;
const PACKAGE_PATTERN = /^.*node_modules\/((?:@[^/]+\/)?[^/]+)\/(.*)$/;
const CLI_ENTRY_PATTERN = /@zinn-dev\/cli\/index\.js$/;
const SUBPROCESS_FUNCTIONS = new Set(["spawnSync", "execFileSync", "spawn"]);

/** Returns the milliseconds each stage took. They add up to the length of the profile. */
export function measureStages(
  profile: CpuProfile,
  readSource: (filePath: string) => string,
): StageTimes {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parents = new Map<number, number>();
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) {
      parents.set(child, node.id);
    }
  }

  const readFile = createSourceReader(readSource);
  const stageByNode = new Map<number, ProfileStage>();
  function stageOf(id: number): ProfileStage {
    const known = stageByNode.get(id);
    if (known !== undefined) {
      return known;
    }
    const stack: Array<CallFrame> = [];
    for (let current: number | undefined = id; current !== undefined;) {
      const node = nodes.get(current);
      if (node === undefined) {
        throw new Error(`The profile has no node ${current}`);
      }
      stack.push(node.callFrame);
      current = parents.get(current);
    }
    const stage = classifyStack(stack, readFile);
    stageByNode.set(id, stage);
    return stage;
  }

  const times = Object.fromEntries(PROFILE_STAGES.map((stage) => [stage, 0])) as StageTimes;
  // The time before the first sample belongs to Node's own start.
  times.node += (profile.timeDeltas[0] ?? 0) / MICROSECONDS_PER_MILLISECOND;
  let elapsed = profile.timeDeltas[0] ?? 0;
  const duration = profile.endTime - profile.startTime;
  profile.samples.forEach((id, index) => {
    // A sample stands for the time until the next one.
    const delta = profile.timeDeltas[index + 1] ?? duration - elapsed;
    elapsed += delta;
    times[stageOf(id)] += delta / MICROSECONDS_PER_MILLISECOND;
  });
  return times;
}

/** Decides the stage from a call stack, innermost frame first. */
function classifyStack(
  stack: ReadonlyArray<CallFrame>,
  readFile: (url: string) => SourceFile | undefined,
): ProfileStage {
  switch (stack[0]!.functionName) {
    case "(garbage collector)":
      return "gc";
    case "(idle)":
      return "idle";
    case "(program)":
      return "native";
  }
  const startsSubprocess = stack.some(
    (frame) => frame.url === "node:child_process" && SUBPROCESS_FUNCTIONS.has(frame.functionName),
  );
  if (startsSubprocess) {
    return "subprocess";
  }

  // Node and native frames count for the packaged code that called them.
  let source: SourceStage | undefined;
  let isLoading = false;
  for (const frame of stack) {
    const file = readFile(frame.url);
    if (file === undefined) {
      // Below packaged code, a loader frame only means that the loader started that code.
      isLoading ||= source === undefined && isModuleLoader(frame);
      continue;
    }
    isLoading ||= isModuleSetup(frame, file);
    source ??= sourceStage(frame, file);
  }
  if (isLoading) {
    return "modules";
  }
  return source ?? "node";
}

function isModuleLoader(frame: CallFrame): boolean {
  return (
    frame.url.startsWith("node:internal/modules/") ||
    frame.functionName === "compileForInternalLoader"
  );
}

/** Top-level module code, except in the entry point, which also runs the command. */
function isModuleSetup(frame: CallFrame, file: SourceFile): boolean {
  if (frame.lineNumber === file.setupHelperLine) {
    return true;
  }
  const isTopLevel =
    frame.functionName === "" && frame.lineNumber === 0 && frame.columnNumber === 0;
  return isTopLevel && !CLI_ENTRY_PATTERN.test(file.path);
}

function sourceStage(frame: CallFrame, file: SourceFile): SourceStage | undefined {
  const isBundle = file.modules.length > 0;
  const module = file.modules.findLast((entry) => entry.line <= frame.lineNumber);
  if (isBundle && module === undefined) {
    // The bundler's own helpers sit above the first module.
    return undefined;
  }
  const match = PACKAGE_PATTERN.exec(module?.path ?? file.path);
  if (match === null || match[1] === "@zinn-dev/cli") {
    return "cli";
  }
  if (match[1] !== "@zinn-dev/core") {
    return "libraries";
  }
  return match[2] === "src/sqlite/node.js" ? "sqlite" : "core";
}

function createSourceReader(
  readSource: (filePath: string) => string,
): (url: string) => SourceFile | undefined {
  const files = new Map<string, SourceFile>();
  return (url) => {
    if (!url.startsWith("file:")) {
      return undefined;
    }
    const known = files.get(url);
    if (known !== undefined) {
      return known;
    }
    const filePath = fileURLToPath(url);
    const lines = readSource(filePath).split("\n");
    const setupHelperLine = lines.findIndex((line) => SETUP_HELPER_PATTERN.test(line));
    const file: SourceFile = {
      path: filePath,
      modules: lines.flatMap((line, index) => {
        const match = BUNDLED_MODULE_PATTERN.exec(line);
        return match === null ? [] : [{ line: index, path: match[1]! }];
      }),
      setupHelperLine: setupHelperLine === -1 ? undefined : setupHelperLine,
    };
    files.set(url, file);
    return file;
  };
}
