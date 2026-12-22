import { expect, test } from "bun:test";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { TEST_ENVIRONMENT } from "../../scripts/test-isolation.ts";
import { withIsolatedZinnDir } from "./test-helpers";
import { runCli, runCliInTerminal, runProcessAsync } from "./testing";

const LARGER_THAN_PIPE_BUFFER = 200_000;
// A line one byte short of the PTY buffer boundary puts its newline across that boundary.
const PTY_BUFFER_SIZE = 1024;
const LINE_BEFORE_PTY_BOUNDARY = "x".repeat(PTY_BUFFER_SIZE - 1);
const CHILD_EXIT_CODE = 7;
const HANDSHAKE_TIMEOUT_MS = 3_000;
// Leaves a fresh runtime room to print its first line while other test files load the machine.
const CHILD_TIMEOUT_MS = 4_000;
const LONG_CHILD_DELAY_MS = 60_000;
const DESCENDANT_TIMEOUT_MS = 500;
const DESCENDANT_SLEEP_SECONDS = 30;
// Far below the descendants' sleep, and above the timeout plus scheduling slack.
const DESCENDANT_RETURN_LIMIT_MS = 10_000;
const node = Bun.which("node");
if (node === null) {
  throw new Error("Node is required to check the CLI test harness on both runtimes.");
}

test.each([
  { name: "Bun", runtime: process.execPath },
  { name: "Node", runtime: node },
])(
  "$name harness captures both pipes, exit status, arguments, cwd and environment",
  async ({ runtime }) => {
    await withIsolatedZinnDir(async (directory) => {
      const cliPath = join(directory, "fixture.mjs");
      writeFileSync(
        cliPath,
        `
      console.log(JSON.stringify({ cwd: process.cwd(), value: process.env.ZINN_TEST_VALUE, args: process.argv.slice(2) }));
      process.stdout.write("o".repeat(${LARGER_THAN_PIPE_BUFFER}));
      process.stderr.write("e".repeat(${LARGER_THAN_PIPE_BUFFER}));
      process.exitCode = ${CHILD_EXIT_CODE};
    `,
      );

      const result = await runCli(["first", "two words"], {
        runtime,
        cliPath,
        cwd: directory,
        env: { ...TEST_ENVIRONMENT, ZINN_TEST_VALUE: "selected" },
      });

      const firstLine = result.stdout.indexOf("\n");
      expect(JSON.parse(result.stdout.slice(0, firstLine))).toEqual({
        cwd: realpathSync(directory),
        value: "selected",
        args: ["first", "two words"],
      });
      expect(result.stdout.slice(firstLine + 1)).toBe("o".repeat(LARGER_THAN_PIPE_BUFFER));
      expect(result.stderr).toBe("e".repeat(LARGER_THAN_PIPE_BUFFER));
      expect(result.code).toBe(CHILD_EXIT_CODE);
    });
  },
);

test("a terminal run keeps LF output when a newline crosses the PTY buffer boundary", async () => {
  await withIsolatedZinnDir(async (directory) => {
    const cliPath = join(directory, "fixture.mjs");
    writeFileSync(
      cliPath,
      `process.stdout.write(("x".repeat(${PTY_BUFFER_SIZE - 1}) + "\\n").repeat(Number(process.argv[2])));\n`,
    );

    for (const repetitions of [1, 2, 3]) {
      const result = await runCliInTerminal([String(repetitions)], {
        runtime: process.execPath,
        cliPath,
        cwd: directory,
        env: TEST_ENVIRONMENT,
        columns: 20,
      });
      expect(result.code).toBe(0);
      expect(result.output).toBe(`${LINE_BEFORE_PTY_BOUNDARY}\n`.repeat(repetitions));
    }
  });
});

test("a CLI child can wait for the parent to release it without blocking the parent", async () => {
  await withIsolatedZinnDir(async (directory) => {
    const cliPath = join(directory, "fixture.mjs");
    writeFileSync(
      cliPath,
      `
      import { existsSync } from "node:fs";
      const POLL_INTERVAL_MS = 10;
      while (!existsSync("release")) {
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      }
    `,
    );
    const execution = runCli([], {
      cliPath,
      cwd: directory,
      env: TEST_ENVIRONMENT,
      timeoutMs: HANDSHAKE_TIMEOUT_MS,
    });
    writeFileSync(join(directory, "release"), "");

    expect((await execution).code).toBe(0);
  });
});

test("the CLI process timeout terminates a child before it completes its work", async () => {
  await withIsolatedZinnDir(async (directory) => {
    const cliPath = join(directory, "fixture.mjs");
    writeFileSync(
      cliPath,
      `
      import { writeFileSync } from "node:fs";
      console.log("started");
      await new Promise((resolve) => setTimeout(resolve, ${LONG_CHILD_DELAY_MS}));
      writeFileSync("completed", "");
    `,
    );

    const result = await runCli([], {
      cliPath,
      cwd: directory,
      env: TEST_ENVIRONMENT,
      timeoutMs: CHILD_TIMEOUT_MS,
    });

    expect(result.stdout).toContain("started");
    expect(result.stderr).toBe("");
    expect(result.code).not.toBe(0);
    expect(existsSync(join(directory, "completed"))).toBe(false);
  });
});

test.skipIf(process.platform === "win32")(
  "the process timeout also ends descendants that keep the output pipes open",
  async () => {
    await withIsolatedZinnDir(async (directory) => {
      const startedAt = performance.now();
      const result = await runProcessAsync(
        ["/bin/sh", "-c", `sleep ${DESCENDANT_SLEEP_SECONDS} & sleep ${DESCENDANT_SLEEP_SECONDS}`],
        { cwd: directory, env: TEST_ENVIRONMENT, timeoutMs: DESCENDANT_TIMEOUT_MS },
      );

      expect(performance.now() - startedAt).toBeLessThan(DESCENDANT_RETURN_LIMIT_MS);
      expect(result.code).toBeNull();
    });
  },
);
