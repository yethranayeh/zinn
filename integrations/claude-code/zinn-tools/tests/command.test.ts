// /zinn-task against the kit's stubbed engine. process.run is stubbed, so no store is touched and no model runs.

import type { On } from "claude-code";
import type { Engine } from "claude-code/testing";

import { test, expect, mock } from "claude-code/testing";

import { VERSION } from "../hooks/register";

const ON = { options: { taskCommand: true } };
const SUBMIT = { options: { taskCommand: true, taskCommandSubmit: true } };
const SUBMIT_DELAY_MS = 100; // the plugin's delay, with room to spare

type Zinn = { exitCode: number; stdout: string; stderr?: string } | "throw";
type World = {
  commands: Array<{ name: string; aliases?: ReadonlyArray<string> }>;
  runs: Array<{ argv: Array<string>; env: Record<string, string> | undefined }>;
  submitted: Array<{ text: string; asUser?: unknown }>;
};

function world(on: On, zinn: Zinn): World {
  const w: World = { commands: [], runs: [], submitted: [] };
  on("session.start", async (_$, e) => ({ cwd: e.cwd }));
  on("env.get", async (_$, e) => ({ value: e.name === "ZINN_CLIENT" ? "outer/1" : undefined }));
  on("command.register", async (_$, e) => {
    w.commands.push({ name: e.name, aliases: e.aliases });
    return { value: { command: e.name } } as never;
  });
  // The engine refuses $.prompt.submit from inside command.run, so a submit that reaches here came from a timer.
  on("prompt.submit", async (_$, e) => {
    w.submitted.push({ text: e.text, asUser: (e.origin as { asUser?: unknown }).asUser });
    return { text: e.text };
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
const type = ($: Engine, args: string) =>
  $.command.run({ command: "zinn-task", args } as never) as Promise<{
    text?: string;
    context?: ReadonlyArray<string>;
    isTextDisplayOnly?: true;
  }>;

const TASK = {
  key: "TRY-7",
  title: "Dark mode for the dashboard",
  status: "Active",
  column: "Backlog",
  priority: "high",
  labels: [],
  description: "Make it dark.",
};
const FOUND = JSON.stringify(TASK);
const NOT_FOUND = JSON.stringify({
  error: { code: "not_found", message: 'Task "TRY-99" does not exist' },
});

test("on: /zinn-task is registered with /zt as its short name", ON, async ($, on) => {
  const w = world(on, { exitCode: 0, stdout: FOUND });
  await start($);
  expect(w.commands).toHaveLength(1);
  expect(w.commands[0]!.name).toBe("zinn-task");
  expect(w.commands[0]!.aliases).toEqual(["zt"]);
});

test("off by default: no command and no CLI call", async ($, on) => {
  const w = world(on, { exitCode: 0, stdout: FOUND });
  await start($);
  expect(w.commands).toEqual([]);
  expect(w.runs).toEqual([]);
});

test(
  "the tool option alone does not add the command",
  { options: { taskLookup: true } },
  async ($, on) => {
    const w = world(on, { exitCode: 0, stdout: FOUND });
    await start($);
    expect(w.commands).toEqual([]);
  },
);

test(
  "both options on: the tool and the command are both registered",
  { options: { taskLookup: true, taskCommand: true } },
  async ($, on) => {
    const w = world(on, { exitCode: 0, stdout: FOUND });
    const tools: Array<string> = [];
    on("tool.register", async (_$, e) => {
      tools.push(e.name);
      return { value: { tool: `mcp__zinn-tools__${e.name}` } } as never;
    });
    await start($);
    expect(tools).toEqual(["task"]);
    expect(w.commands.map((c) => c.name)).toEqual(["zinn-task"]);
  },
);

test(
  "no request: the task JSON goes to the model as context, the person sees one line",
  ON,
  async ($, on) => {
    const w = world(on, { exitCode: 0, stdout: FOUND });
    await start($);
    const r = await type($, "TRY-7");
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]!.argv).toEqual(["zinn", "task", "view", "--json", "--", "TRY-7"]);
    expect(w.runs[0]!.env?.["ZINN_CLIENT"]).toBe(`outer/1 zinn-claude-code:tools/${VERSION}`);
    // The person's line is display only. The model reads the JSON as context.
    expect(r.isTextDisplayOnly).toBe(true);
    expect(r.text).toContain("TRY-7");
    expect(r.text).not.toContain("Make it dark.");
    expect(r.context).toHaveLength(1);
    expect(r.context![0]).toContain(FOUND);
    expect(r.context![0]).not.toContain("request");
  },
);

test(
  "a request: it reaches the model in the context beside the task, never the CLI",
  ON,
  async ($, on) => {
    const w = world(on, { exitCode: 0, stdout: FOUND });
    await start($);
    for (const args of ['TRY-7 "let\'s work it"', "TRY-7 let's work it"]) {
      const r = await type($, args);
      expect(r.context![0]).toContain(FOUND);
      expect(r.context![0]).toContain("let's work it");
    }
    expect(w.runs.map((run) => run.argv)).toEqual([
      ["zinn", "task", "view", "--json", "--", "TRY-7"],
      ["zinn", "task", "view", "--json", "--", "TRY-7"],
    ]);
  },
);

test(
  "a bad key: the CLI's message and code shown to the person, no context for the model",
  ON,
  async ($, on) => {
    world(on, { exitCode: 1, stdout: "", stderr: NOT_FOUND });
    await start($);
    const r = await type($, "TRY-99 start");
    expect(r.isTextDisplayOnly).toBe(true);
    expect(r.text).toContain("TRY-99");
    expect(r.text).toContain("not_found");
    expect(r.context).toBeUndefined();
  },
);

test("no key: a usage line and no CLI call", ON, async ($, on) => {
  const w = world(on, { exitCode: 0, stdout: FOUND });
  await start($);
  for (const args of ["", "   "]) {
    const r = await type($, args);
    expect(r.isTextDisplayOnly).toBe(true);
    expect(r.text).toContain("/zinn-task");
    expect(r.context).toBeUndefined();
  }
  expect(w.runs).toEqual([]);
});

test("a key with shell characters is one argv element, never a shell string", ON, async ($, on) => {
  const w = world(on, { exitCode: 1, stdout: "", stderr: NOT_FOUND });
  await start($);
  for (const key of ["TRY-7;rm", "TRY-7'x", 'TRY-7"x', "$(id)", "--help", "`id`"]) {
    await type($, `${key} do it; rm -rf ~`);
  }
  expect(w.runs).toHaveLength(6);
  for (const run of w.runs) {
    expect(run.argv.slice(0, 5)).toEqual(["zinn", "task", "view", "--json", "--"]);
    expect(run.argv).toHaveLength(6);
  }
  expect(w.runs.map((r) => r.argv[5])).toEqual([
    "TRY-7;rm",
    "TRY-7'x",
    'TRY-7"x',
    "$(id)",
    "--help",
    "`id`",
  ]);
});

test("the request never reaches the CLI", ON, async ($, on) => {
  const w = world(on, { exitCode: 0, stdout: FOUND });
  await start($);
  await type($, 'TRY-7 "; rm -rf ~; echo "');
  expect(w.runs[0]!.argv.join(" ")).not.toContain("rm -rf");
  expect(w.runs[0]!.argv).toHaveLength(6);
});

test("zinn does not run: shown to the person, nothing sent to the model", ON, async ($, on) => {
  world(on, "throw");
  await start($);
  const r = await type($, "TRY-7");
  expect(r.text).toContain("zinn did not run");
  expect(r.context).toBeUndefined();
});

test(
  "submit option on, with a request: the request is submitted after the hook returns, the context is still recorded",
  SUBMIT,
  async ($, on) => {
    const w = world(on, { exitCode: 0, stdout: FOUND });
    const clock = mock.clock(on);
    await start($);
    const r = await type($, 'TRY-7 "let\'s work it"');
    // Nothing is submitted while the hook runs or right after it returns.
    expect(w.submitted).toEqual([]);
    expect(r.context).toHaveLength(1);
    expect(r.context![0]).toContain(FOUND);
    expect(r.isTextDisplayOnly).toBe(true);
    await clock.advance(SUBMIT_DELAY_MS);
    expect(w.submitted).toHaveLength(1);
    expect(w.submitted[0]!.text).toBe("let's work it");
    expect(w.submitted[0]!.asUser).toBe(true);
    // The request is sent once: the context does not repeat it.
    expect(r.context![0]).not.toContain("let's work it");
    // The request never reached the CLI.
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]!.argv).toHaveLength(6);
  },
);

test("submit option on, with no request: nothing is submitted", SUBMIT, async ($, on) => {
  const w = world(on, { exitCode: 0, stdout: FOUND });
  const clock = mock.clock(on);
  await start($);
  const r = await type($, "TRY-7");
  await clock.advance(SUBMIT_DELAY_MS * 10);
  expect(w.submitted).toEqual([]);
  expect(r.context).toHaveLength(1);
});

test("submit option on, bad key or no key: nothing is submitted", SUBMIT, async ($, on) => {
  const w = world(on, { exitCode: 1, stdout: "", stderr: NOT_FOUND });
  const clock = mock.clock(on);
  await start($);
  await type($, "TRY-99 start");
  await type($, "");
  await clock.advance(SUBMIT_DELAY_MS * 10);
  expect(w.submitted).toEqual([]);
});

test(
  "submit option off, with a request: nothing is submitted and the request is in the context",
  ON,
  async ($, on) => {
    const w = world(on, { exitCode: 0, stdout: FOUND });
    const clock = mock.clock(on);
    await start($);
    const r = await type($, "TRY-7 let's work it");
    await clock.advance(SUBMIT_DELAY_MS * 10);
    expect(w.submitted).toEqual([]);
    expect(r.context![0]).toContain("let's work it");
  },
);

test(
  "the submit option alone adds no command",
  { options: { taskCommandSubmit: true } },
  async ($, on) => {
    const w = world(on, { exitCode: 0, stdout: FOUND });
    await start($);
    expect(w.commands).toEqual([]);
  },
);
