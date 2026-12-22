// The plugin against the kit's stubbed engine. process.run is stubbed, so no store is touched and no model runs.

import type { On } from "claude-code";
import type { Engine } from "claude-code/testing";

import { test, expect } from "claude-code/testing";

import { VERSION } from "../hooks/register";

const TOOL = "mcp__zinn-tools__task";
const ON = { options: { taskLookup: true } };

type Zinn = { exitCode: number; stdout: string; stderr?: string } | "throw";
type World = {
  registered: Array<{ name: string; isDeferred?: unknown }>;
  runs: Array<{ argv: Array<string>; env: Record<string, string> | undefined }>;
};

function world(on: On, zinn: Zinn): World {
  const w: World = { registered: [], runs: [] };
  on("session.start", async (_$, e) => ({ cwd: e.cwd }));
  on("env.get", async (_$, e) => ({ value: e.name === "ZINN_CLIENT" ? "outer/1" : undefined }));
  on("tool.register", async (_$, e) => {
    w.registered.push({ name: e.name, isDeferred: e.isDeferred });
    return { value: { tool: `mcp__zinn-tools__${e.name}` } } as never;
  });
  on("process.run", async (_$, e) => {
    w.runs.push({ argv: [...e.argv], env: e.init?.env });
    if (zinn === "throw") {
      // A test hook that throws is skipped, so $.process.run rejects as it does when zinn is not on PATH.
      throw new Error("spawn zinn ENOENT");
    }
    return {
      value: {
        exitCode: zinn.exitCode,
        stdout: zinn.stdout,
        stderr: zinn.stderr ?? "",
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    };
  });
  return w;
}

const start = ($: Engine) =>
  $.session.start({ cwd: "/tmp", surface: null, isInteractive: false } as never);
const lookUp = ($: Engine, key: string) =>
  $.tool.run({ tool: TOOL, key } as never) as Promise<{ result?: unknown; deny?: string }>;

const FOUND = JSON.stringify({
  key: "TRY-7",
  title: "Dark mode for the dashboard",
  status: "Active",
  column: "Backlog",
  priority: "high",
  labels: [],
  description: "Make it dark.",
});

test("on: the tool is registered in front of tool search", ON, async ($, on) => {
  const w = world(on, { exitCode: 0, stdout: FOUND });
  await start($);
  expect(w.registered).toEqual([{ name: "task", isDeferred: false }]);
});

test("off by default: no tool and no CLI call", async ($, on) => {
  const w = world(on, { exitCode: 0, stdout: FOUND });
  await start($);
  expect(w.registered).toEqual([]);
  expect(w.runs).toEqual([]);
});

test(
  "a found task: one argv call with the client chain, the task as the result",
  ON,
  async ($, on) => {
    const w = world(on, { exitCode: 0, stdout: FOUND });
    await start($);
    const r = await lookUp($, "TRY-7");
    expect(r.deny).toBeUndefined();
    expect(String(r.result)).toContain("TRY-7: Dark mode for the dashboard");
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]!.argv).toEqual(["zinn", "task", "view", "--json", "--", "TRY-7"]);
    expect(w.runs[0]!.env?.["ZINN_CLIENT"]).toBe(`outer/1 zinn-claude-code:tools/${VERSION}`);
  },
);

test("a missing task: a tool error with the CLI code", ON, async ($, on) => {
  const stderr = JSON.stringify({
    error: {
      code: "not_found",
      details: { entity: "task" },
      message: 'Task "TRY-99" does not exist',
    },
  });
  world(on, { exitCode: 1, stdout: "", stderr });
  await start($);
  const r = await lookUp($, "TRY-99");
  expect(r.deny).toContain("not_found");
});

test("another CLI error: a tool error with that code", ON, async ($, on) => {
  world(on, {
    exitCode: 1,
    stdout: "",
    stderr: JSON.stringify({ error: { code: "storage", message: "database is locked" } }),
  });
  await start($);
  const r = await lookUp($, "TRY-7");
  expect(r.deny).toContain("storage");
});

test("zinn does not run: a tool error that says so", ON, async ($, on) => {
  world(on, "throw");
  await start($);
  const r = await lookUp($, "TRY-7");
  expect(r.deny).toContain("zinn did not run");
});

test("an empty key is refused without a CLI call", ON, async ($, on) => {
  const w = world(on, { exitCode: 0, stdout: FOUND });
  await start($);
  const r = await lookUp($, "  ");
  expect(r.deny).toBeDefined();
  expect(w.runs).toEqual([]);
});
