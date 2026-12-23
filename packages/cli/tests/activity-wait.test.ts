import { project } from "@zinn-dev/core";
import { expect, spyOn, test } from "bun:test";
import { renameSync } from "node:fs";
import { join } from "node:path";

import { TEST_ENVIRONMENT } from "../../../scripts/test-isolation.ts";
import { withTestStore } from "../../core/src/testing.js";
import { CliError, errorDocumentSchema } from "../src/errors";
import * as follow from "../src/follow.js";
import * as output from "../src/lib.js";
import { activitySchema } from "../src/result-schemas";
import { parsedRoutes } from "../src/routes/routes.js";
import {
  CLI_PATH,
  readTelemetryRecords,
  runProcessAsync,
  runZinn,
  withIsolatedZinnDir,
  withTestDb,
} from "../test-helpers";

// ZINN-678. Waits run the real bin while other processes commit.

// A wait polls once a second, so every round trip takes about that long.
const CASE_TIMEOUT_MS = 60_000;
const PROCESS_TIMEOUT_MS = 30_000;
// Longer than one poll, so a wait that has started ends within it after a matching commit.
const PROBE_WAIT_MS = 2_500;
const MAX_PROBES = 10;
const actor = { kind: "human", name: "Wait test", email: null } as const;
const UNMATCHED_EVENT_ID = "00000000-0000-7000-8000-0000000000aa";
const WAIT_LIMIT_MS = 120_000;

function environment(dir: string) {
  return { ...TEST_ENVIRONMENT, ZINN_DIR: dir, AI_AGENT: "wait-test" };
}

function startWait(dir: string, args: Array<string>) {
  return runProcessAsync([process.execPath, CLI_PATH, "activity", "wait", ...args], {
    env: environment(dir),
    cwd: dir,
    timeoutMs: PROCESS_TIMEOUT_MS,
  });
}

async function zinn(dir: string, args: Array<string>) {
  const result = await runZinn([...args, "--json"], dir, { AI_AGENT: "wait-test" });
  expect(result.code, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

function createTask(dir: string, title: string, project = "APP") {
  return zinn(dir, ["task", "create", project, "--title", title]);
}

function printedEvents(stdout: string) {
  return stdout
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => activitySchema.parse(JSON.parse(line)));
}

/** The arguments of the continue command that stderr gives */
function continueArguments(stderr: string) {
  const command = stderr.match(/zinn activity wait .*$/m)?.[0];
  expect(command, stderr).toBeDefined();
  return command!.split(" ").slice(3);
}

/**
 * Commits until the wait ends. A wait prints nothing while it waits, so its end is the only sign
 *  that it had started before a commit.
 */
async function untilWaitEnds(
  waiting: ReturnType<typeof startWait>,
  commit: () => Promise<unknown>,
) {
  let ended: Awaited<typeof waiting> | undefined;
  void waiting.then((result) => {
    ended = result;
  });
  for (let attempt = 0; attempt < MAX_PROBES && ended === undefined; attempt++) {
    await commit();
    await Promise.race([waiting, Bun.sleep(PROBE_WAIT_MS)]);
  }
  return waiting;
}

function newestEventId(dir: string) {
  return withTestDb(
    dir,
    (db) =>
      db.query<{ id: string }, []>("SELECT id FROM activity ORDER BY rowid DESC LIMIT 1").get()!.id,
  );
}

test(
  "a wait returns once another process commits a match, prints it and gives the command for the next match",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      await zinn(dir, ["project", "create", "APP"]);
      await zinn(dir, ["project", "create", "OTH"]);
      const waiting = startWait(dir, ["--project", "APP", "--changed", "column=Review", "--json"]);
      const moved = new Set<string>();
      const ended = await untilWaitEnds(waiting, async () => {
        const other = await createTask(dir, "Other project", "OTH");
        await zinn(dir, ["task", "move", other.key, "Review"]);
        const selected = await createTask(dir, "Moved to Review");
        await zinn(dir, ["task", "edit", selected.key, "--priority", "high"]);
        await zinn(dir, ["task", "move", selected.key, "Review"]);
        moved.add(selected.id);
      });

      expect(ended.code, ended.stderr).toBe(0);
      const printed = printedEvents(ended.stdout);
      expect(printed).toHaveLength(1);
      expect(printed[0]).toMatchObject({
        action: "move",
        task_key: expect.stringMatching(/^APP-/),
      });
      expect(moved.has(printed[0]!.entity_id)).toBe(true);
      expect(continueArguments(ended.stderr)).toEqual([
        "--project=APP",
        "--changed=column=Review",
        "--json",
        "--starting-after",
        printed[0]!.id,
      ]);
    });
  },
  CASE_TIMEOUT_MS,
);

test(
  "a wait after an event prints at once every match committed after it, oldest first, and none from before it",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      await zinn(dir, ["project", "create", "APP"]);
      await createTask(dir, "Before the cursor");
      const cursor = newestEventId(dir);
      const first = await createTask(dir, "After the cursor");
      await zinn(dir, ["task", "edit", first.key, "--priority", "high"]);
      const second = await createTask(dir, "Also after the cursor");

      const [json, text] = await Promise.all([
        startWait(dir, ["--starting-after", cursor, "--action", "create", "--json"]),
        startWait(dir, ["--starting-after", cursor.replaceAll("-", ""), "--action", "create"]),
      ]);

      expect(json.code, json.stderr).toBe(0);
      expect(printedEvents(json.stdout).map((event) => event.entity_id)).toEqual([
        first.id,
        second.id,
      ]);
      expect(continueArguments(json.stderr).at(-1)).toBe(printedEvents(json.stdout).at(-1)!.id);
      expect(text.code, text.stderr).toBe(0);
      expect(text.stdout).toContain(first.key);
      expect(text.stdout).toContain(second.key);
      expect(text.stdout).not.toContain("Before the cursor");
    });
  },
  CASE_TIMEOUT_MS,
);

test(
  "a commit between two waits is not lost when the second wait uses the given command",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      await zinn(dir, ["project", "create", "APP"]);
      const firstWait = startWait(dir, ["--action", "create", "--json"]);
      const created = new Set<string>();
      const firstEnded = await untilWaitEnds(firstWait, async () => {
        created.add((await createTask(dir, "First")).id);
      });
      const firstPrinted = printedEvents(firstEnded.stdout);
      expect(firstPrinted).toHaveLength(1);
      expect(created.has(firstPrinted[0]!.entity_id)).toBe(true);

      // Committed while no wait runs, as when an agent acts on what it got.
      const between = await createTask(dir, "Between the waits");
      const secondEnded = await startWait(dir, continueArguments(firstEnded.stderr));

      expect(secondEnded.code, secondEnded.stderr).toBe(0);
      expect(printedEvents(secondEnded.stdout).map((event) => event.entity_id)).toEqual([
        between.id,
      ]);
    });
  },
  CASE_TIMEOUT_MS,
);

test(
  "timeout and its alias accept both value forms and continue with the canonical spelling",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      await zinn(dir, ["project", "create", "APP"]);
      const cursor = newestEventId(dir);
      const first = await createTask(dir, "After the cursor");
      for (const name of ["--timeout", "--for"]) {
        for (const valueForm of ["next", "joined"]) {
          for (const duration of ["1m", "24h"]) {
            const option = valueForm === "next" ? [name, duration] : [`${name}=${duration}`];
            const result = await startWait(dir, [
              "--starting-after",
              cursor,
              "--action",
              "create",
              ...option,
              "--json",
            ]);
            expect(result.code, result.stderr).toBe(0);
            expect(printedEvents(result.stdout).map((event) => event.entity_id)).toEqual([
              first.id,
            ]);
            expect(continueArguments(result.stderr)).toEqual([
              "--action=create",
              `--timeout=${duration}`,
              "--json",
              "--starting-after",
              printedEvents(result.stdout)[0]!.id,
            ]);
            const record = readTelemetryRecords(dir).at(-1);
            expect(record.options).toContainEqual({ name, valueForm });
          }
        }
      }

      const firstWait = await startWait(dir, ["--starting-after", cursor, "--for=2m", "--json"]);
      const second = await createTask(dir, "Between waits");
      const continued = await startWait(dir, continueArguments(firstWait.stderr));
      expect(continued.code, continued.stderr).toBe(0);
      expect(printedEvents(continued.stdout).map((event) => event.entity_id)).toEqual([second.id]);
    });
  },
  CASE_TIMEOUT_MS,
);

test(
  "invalid durations for either timeout spelling and follow's own flags are refused",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      await zinn(dir, ["project", "create", "APP"]);
      for (const name of ["--timeout", "--for"]) {
        for (const value of ["0m", "25h", "1441m", "30s", "1.5h", "m", "comment", "claim"]) {
          const result = await startWait(dir, [name, value, "--json"]);
          expect(result.code).toBe(1);
          expect(result.stdout).toBe("");
          const { error } = errorDocumentSchema.parse(JSON.parse(result.stderr));
          expect(error.code).toBe("invalid_input");
          expect(error.details?.argument).toBe("--timeout");
          if (["30s", "1.5h", "m", "comment", "claim"].includes(value)) {
            expect(error.message).toContain("--timeout");
            expect(error.message).toContain("--action");
            expect(error.message).toContain("comment_create");
          }
        }
      }

      for (const flags of [
        ["--timeout", "2m", "--for=2m"],
        ["--for=2m", "--timeout", "2m"],
      ]) {
        const result = await startWait(dir, [...flags, "--json"]);
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        const { error } = errorDocumentSchema.parse(JSON.parse(result.stderr));
        expect(error.code).toBe("invalid_input");
        expect(error.details?.argument).toBe("--timeout");
        expect(error.message).toContain("--for");
        expect(error.message).toContain("--timeout");
      }

      for (const flag of [["--follow"], ["--limit", "1"]]) {
        const result = await startWait(dir, [...flag, "--json"]);
        expect(result.code).toBe(1);
        expect(errorDocumentSchema.parse(JSON.parse(result.stderr)).error.code).toBe(
          "invalid_input",
        );
      }
    });
  },
  CASE_TIMEOUT_MS,
);

test("a timeout fails with timed_out and gives the command to continue from the newest event", async () => {
  const polls = withTestStore((directory) => {
    project.create({ key: "APP" }, actor);
    let poll!: Parameters<typeof follow.followUntilStopped>[0];
    const loop = spyOn(follow, "followUntilStopped").mockImplementation((run) => {
      poll = run;
      return Promise.resolve();
    });
    const originalMode = output.getOutputMode();
    output.setOutputMode("json");
    try {
      const waiting = parsedRoutes
        .find((route) => route.command === "activity wait")!
        .run(["--action", "delete", "--for", "2m"]);
      const signal = new AbortController().signal;
      const beforeLimit = poll(signal);

      // A commit that does not match, then the time limit passes.
      withTestDb(directory, (db) =>
        db.run(
          "INSERT INTO activity (id, created_at, actor_kind, entity_type, entity_id, action) VALUES (?, ?, 'human', 'task', ?, 'edit')",
          [UNMATCHED_EVENT_ID, Date.now(), "11111111-1234-7000-8000-123456abcdef"],
        ),
      );
      const clock = spyOn(Date, "now").mockReturnValue(Date.now() + WAIT_LIMIT_MS);
      try {
        return [waiting, beforeLimit, poll(signal)] as const;
      } finally {
        clock.mockRestore();
      }
    } finally {
      output.setOutputMode(originalMode);
      loop.mockRestore();
    }
  });

  await polls[0];
  expect(await polls[1]).toBeUndefined();
  const failure = await Promise.resolve(polls[2]).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(CliError);
  const timedOut = failure as CliError;
  expect(timedOut.code).toBe("timed_out");
  expect(timedOut.exitCode).toBeUndefined();
  expect(timedOut.help).toContain(
    `zinn activity wait --action=delete --timeout=2m --json --starting-after ${UNMATCHED_EVENT_ID}`,
  );
});

// ZINN-683
for (const [stop, change, isSkipped] of [
  [
    "a schema change",
    (directory: string) =>
      withTestDb(directory, (db) => db.run("CREATE TABLE added_by_another_build (id TEXT)")),
    false,
  ],
  [
    "a replaced database file",
    (directory: string) =>
      renameSync(join(directory, "data", "zinn.sqlite"), join(directory, "data", "moved.sqlite")),
    // Windows does not let an open database file be renamed
    process.platform === "win32",
  ],
] as const) {
  test.skipIf(isSkipped)(
    `a wait stopped by ${stop} fails with conflict and gives the command to continue from the newest event`,
    async () => {
      const stopped = withTestStore((directory) => {
        project.create({ key: "APP" }, actor);
        let poll!: Parameters<typeof follow.followUntilStopped>[0];
        const loop = spyOn(follow, "followUntilStopped").mockImplementation((run) => {
          poll = run;
          return Promise.resolve();
        });
        const originalMode = output.getOutputMode();
        output.setOutputMode("json");
        try {
          const waiting = parsedRoutes
            .find((route) => route.command === "activity wait")!
            .run(["--action", "delete"]);
          const newest = newestEventId(directory);
          change(directory);
          return { waiting, newest, polled: poll(new AbortController().signal) };
        } finally {
          output.setOutputMode(originalMode);
          loop.mockRestore();
        }
      });

      await stopped.waiting;
      const failure = await Promise.resolve(stopped.polled).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(CliError);
      const conflict = failure as CliError;
      expect(conflict.code).toBe("conflict");
      expect(conflict.exitCode).toBeUndefined();
      expect(conflict.help).toContain(
        `zinn activity wait --action=delete --json --starting-after ${stopped.newest}`,
      );
    },
  );
}
