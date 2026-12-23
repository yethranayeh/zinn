import { expect, test } from "bun:test";

import { TEST_ENVIRONMENT } from "../../../scripts/test-isolation.ts";
import { errorDocumentSchema } from "../src/errors";
import { activitySchema } from "../src/result-schemas";
import { CLI_PATH, runZinn, withIsolatedZinnDir } from "../test-helpers";

const CASE_TIMEOUT_MS = 60_000;
const FOLLOW_TIMEOUT_MS = 15_000;
const WAIT_STEP_MS = 50;

type Env = Record<string, string>;

const main = { AI_AGENT: "worker", ZINN_SESSION_ID: "session-A", ZINN_THREAD_ID: "thread-1" };
const subagent = { ...main, ZINN_THREAD_ID: "thread-2" };
// The same agent and thread ID in another session
const otherSession = { ...main, ZINN_SESSION_ID: "session-B" };
const threadOnly = { AI_AGENT: "worker", ZINN_THREAD_ID: "thread-3" };
const person: Env = {};
const unidentified = { AI_AGENT: "worker" };

/** Who creates each task, by its title */
const creators: Record<string, Env> = {
  main,
  subagent,
  otherSession,
  threadOnly,
  person,
  unidentified: { AI_AGENT: "drifter" },
};

/** Creates one task per actor and returns the ID of the newest event before them */
async function seedActors(dir: string) {
  const run = async (args: Array<string>, env: Env) => {
    const result = await runZinn([...args, "--json"], dir, env);
    expect(result.code, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  };
  await run(["project", "create", "APP"], { AI_AGENT: "setup", ZINN_SESSION_ID: "setup" });
  const [cursor] = await run(["activity", "list", "--limit", "1"], main);
  for (const [title, env] of Object.entries(creators)) {
    await run(["task", "create", "APP", "--title", title], env);
  }

  return cursor.id as string;
}

/** The titles of the created tasks, oldest first */
function titles(events: Array<unknown>) {
  return events.map((event) => activitySchema.parse(event).changes?.title);
}

function parseLines(stdout: string) {
  return stdout
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

async function listTitles(dir: string, args: Array<string>, env: Env) {
  const result = await runZinn(["activity", "list", ...args, "--json"], dir, env);
  expect(result.code, result.stderr).toBe(0);
  return titles(JSON.parse(result.stdout).toReversed());
}

async function waitTitles(dir: string, args: Array<string>, env: Env) {
  const result = await runZinn(["activity", "wait", ...args, "--json"], dir, env);
  expect(result.code, result.stderr).toBe(0);
  return { titles: titles(parseLines(result.stdout)), stderr: result.stderr };
}

/** Follows until the expected number of events is printed, then ends the follower */
async function followTitles(dir: string, args: Array<string>, env: Env, count: number) {
  const follower = Bun.spawn(
    [process.execPath, CLI_PATH, "activity", "list", "--follow", ...args, "--json"],
    { env: { ...TEST_ENVIRONMENT, ...env, ZINN_DIR: dir }, cwd: dir, stdout: "pipe" },
  );
  let stdout = "";
  const reading = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of follower.stdout) {
      stdout += decoder.decode(chunk, { stream: true });
    }
  })();
  const deadline = Date.now() + FOLLOW_TIMEOUT_MS;
  while (stdout.split("\n").length <= count && Date.now() < deadline) {
    await Bun.sleep(WAIT_STEP_MS);
  }
  follower.kill("SIGKILL");
  await follower.exited;
  await reading;
  return titles(parseLines(stdout));
}

async function failure(dir: string, args: Array<string>, env: Env) {
  const result = await runZinn([...args, "--json"], dir, env);
  expect(result.code).toBe(1);
  expect(result.stdout).toBe("");
  return errorDocumentSchema.parse(JSON.parse(result.stderr)).error;
}

test(
  "ZINN-756: --session @me selects the caller's changes in list, --follow and wait",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      const cursor = await seedActors(dir);

      for (const [env, expected] of [
        [main, ["main", "subagent"]],
        [subagent, ["main", "subagent"]],
        [otherSession, ["otherSession"]],
        [threadOnly, ["threadOnly"]],
        [person, ["person"]],
      ] as const) {
        const args = ["--session", "@me"];
        const resumed = [...args, "--starting-after", cursor];
        expect(await listTitles(dir, args, env)).toEqual([...expected]);
        expect(await followTitles(dir, resumed, env, expected.length)).toEqual([...expected]);
        const waited = await waitTitles(dir, resumed, env);
        expect(waited.titles).toEqual([...expected]);
        expect(waited.stderr).toContain("--session=@me");
      }

      const page = await runZinn(
        ["activity", "list", "--session", "@me", "--limit", "1"],
        dir,
        main,
      );
      expect(page.code).toBe(0);
      expect(page.stderr).toContain("--session=@me");
    });
  },
  CASE_TIMEOUT_MS,
);

test(
  "ZINN-756: --session takes the ID of an actor that has only a thread",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      await seedActors(dir);

      expect(await listTitles(dir, ["--session", "thread-3"], main)).toEqual(["threadOnly"]);
      // These threads belong to sessions, which are compared first.
      expect(await listTitles(dir, ["--session", "thread-1"], main)).toEqual([]);
      expect(await listTitles(dir, ["--session", "session-A"], person)).toEqual([
        "main",
        "subagent",
      ]);
    });
  },
  CASE_TIMEOUT_MS,
);

test(
  "ZINN-756: --thread @me selects the caller's thread and fails without one",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      const cursor = await seedActors(dir);
      const args = ["--thread", "@me"];

      expect(await listTitles(dir, args, subagent)).toEqual(["subagent"]);
      expect(await listTitles(dir, args, threadOnly)).toEqual(["threadOnly"]);
      // A thread ID alone also matches the other session that uses it, as --thread <id> does.
      expect(await listTitles(dir, args, main)).toEqual(["main", "otherSession"]);
      expect(await listTitles(dir, [...args, "--session", "@me"], main)).toEqual(["main"]);
      const waited = await waitTitles(dir, [...args, "--starting-after", cursor], subagent);
      expect(waited.titles).toEqual(["subagent"]);

      const sessionOnly = { AI_AGENT: "worker", ZINN_SESSION_ID: "session-A" };
      for (const env of [person, sessionOnly]) {
        for (const command of [["list"], ["list", "--follow"], ["wait"]]) {
          const error = await failure(dir, ["activity", ...command, ...args], env);
          expect(error).toMatchObject({
            code: "invalid_input",
            details: { argument: "--thread" },
          });
          expect(error.message).toContain("--session @me");
        }
      }
    });
  },
  CASE_TIMEOUT_MS,
);

test(
  "ZINN-756: an agent without a session or thread cannot use @me, and the error names its flag",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      await seedActors(dir);

      for (const [command, flag] of [
        [["activity", "list"], "--session"],
        [["activity", "list", "--follow"], "--session"],
        [["activity", "wait"], "--session"],
        [["activity", "list"], "--thread"],
        [["task", "list", "APP"], "--claimed-by"],
      ] as const) {
        const error = await failure(dir, [...command, flag, "@me"], unidentified);
        expect(error).toMatchObject({ code: "invalid_input", details: { argument: flag } });
        expect(error.message).toContain(`${flag} @me`);
        expect(error.message).toContain("ZINN_SESSION_ID");
      }
    });
  },
  CASE_TIMEOUT_MS,
);

test(
  "ZINN-754: --session and --exclude-session split the records for each kind of actor",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      const cursor = await seedActors(dir);
      const listIds = async (args: Array<string>, env: Env) => {
        const result = await runZinn(["activity", "list", ...args, "--json"], dir, env);
        expect(result.code, result.stderr).toBe(0);
        return activitySchema
          .array()
          .parse(JSON.parse(result.stdout))
          .map((event) => event.id);
      };
      const allIds = await listIds([], main);

      for (const [env, value, own] of [
        [main, "@me", ["main", "subagent"]],
        [subagent, "@me", ["main", "subagent"]],
        [otherSession, "@me", ["otherSession"]],
        [threadOnly, "@me", ["threadOnly"]],
        [person, "@me", ["person"]],
        [person, "session-A", ["main", "subagent"]],
        [person, "thread-3", ["threadOnly"]],
      ] as const) {
        const args = ["--exclude-session", value];
        const selected = await listIds(["--session", value], env);
        const others = await listIds(args, env);
        expect(selected).toHaveLength(own.length);
        expect([...selected, ...others].toSorted()).toEqual(allIds.toSorted());
        expect(await listIds(["--session", value, ...args], env)).toEqual([]);

        const expected = Object.keys(creators).filter(
          (title) => !(own as ReadonlyArray<string>).includes(title),
        );
        const resumed = [...args, "--starting-after", cursor];
        expect(await followTitles(dir, resumed, env, expected.length)).toEqual(expected);
        const waited = await waitTitles(dir, resumed, env);
        expect(waited.titles).toEqual(expected);
        expect(waited.stderr).toContain(`--exclude-session=${value}`);
      }

      const page = await runZinn(
        ["activity", "list", "--exclude-session", "@me", "--limit", "1"],
        dir,
        main,
      );
      expect(page.code).toBe(0);
      expect(page.stderr).toContain("--exclude-session=@me");
    });
  },
  CASE_TIMEOUT_MS,
);

/** Reads the first line a command prints, then ends the command */
async function firstLine(command: Bun.Subprocess<"ignore", "pipe", "ignore">) {
  const timer = setTimeout(() => command.kill("SIGKILL"), FOLLOW_TIMEOUT_MS);
  const decoder = new TextDecoder();
  let stdout = "";
  try {
    for await (const chunk of command.stdout) {
      stdout += decoder.decode(chunk, { stream: true });
      if (stdout.includes("\n")) {
        break;
      }
    }
  } finally {
    clearTimeout(timer);
    command.kill("SIGKILL");
    await command.exited;
  }

  return activitySchema.parse(parseLines(stdout)[0]);
}

test(
  "ZINN-754: with --exclude-session @me, wait and --follow first print the other session's change",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      const run = async (args: Array<string>, env: Env) => {
        const result = await runZinn([...args, "--json"], dir, env);
        expect(result.code, result.stderr).toBe(0);
        return JSON.parse(result.stdout);
      };
      await run(["project", "create", "APP"], main);
      await run(["task", "create", "APP", "--title", "Held"], main);
      await run(["task", "claim", "APP-1", "--lease", "30m"], main);
      const [cursor] = await run(["activity", "list", "--limit", "1"], main);

      const args = ["--task", "APP-1", "--exclude-session", "@me", "--starting-after", cursor.id];
      const firstLines = [
        ["activity", "wait"],
        ["activity", "list", "--follow"],
      ].map((command) =>
        firstLine(
          Bun.spawn([process.execPath, CLI_PATH, ...command, ...args, "--json"], {
            env: { ...TEST_ENVIRONMENT, ...main, ZINN_DIR: dir },
            cwd: dir,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "ignore",
          }),
        ),
      );

      await run(["task", "comment", "create", "APP-1", "--text", "Own comment"], main);
      await run(["task", "edit", "APP-1", "--title", "Own edit"], main);
      await run(["task", "heartbeat", "APP-1"], main);
      await run(["task", "comment", "create", "APP-1", "--text", "Other comment"], otherSession);

      for (const event of await Promise.all(firstLines)) {
        expect(event).toMatchObject({ action: "comment_create", actor_session_id: "session-B" });
      }

      const recorded = await run(["activity", "list", "--task", "APP-1", "--limit", "4"], main);
      expect(
        recorded.map((event: unknown) => {
          const { action, actor_session_id } = activitySchema.parse(event);
          return [action, actor_session_id];
        }),
      ).toEqual([
        ["comment_create", "session-B"],
        ["claim_heartbeat", "session-A"],
        ["edit", "session-A"],
        ["comment_create", "session-A"],
      ]);
    });
  },
  CASE_TIMEOUT_MS,
);

test(
  "ZINN-754: --exclude-session @me fails as --session @me does, naming its own flag",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      await seedActors(dir);

      for (const command of [["list"], ["list", "--follow"], ["wait"]]) {
        const error = await failure(
          dir,
          ["activity", ...command, "--exclude-session", "@me"],
          unidentified,
        );
        const sessionError = await failure(
          dir,
          ["activity", ...command, "--session", "@me"],
          unidentified,
        );
        expect(error).toEqual({
          ...sessionError,
          message: sessionError.message.replace("--session", "--exclude-session"),
          details: { ...sessionError.details, argument: "--exclude-session" },
        });
      }

      const repeated = ["--exclude-session", "session-A", "--exclude-session", "session-B"];
      const error = await failure(dir, ["activity", "list", ...repeated], main);
      expect(error).toMatchObject({
        code: "invalid_input",
        details: { argument: "--exclude-session" },
      });
    });
  },
  CASE_TIMEOUT_MS,
);
