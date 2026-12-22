import { expect, test } from "bun:test";

import { readRexSessions, resumeInRex } from "../src/inspector/rex";

const stringArgument = { type: "string" };
const resumeAction = {
  name: "zinn_resume_session",
  args: { properties: { task: stringArgument, session: stringArgument, dir: stringArgument } },
};

test("Rex discovery lists destinations when the installed action accepts a session and store", async () => {
  const calls: Array<Array<string>> = [];
  const sessions = await readRexSessions(undefined, async (argv) => {
    calls.push(argv);
    return argv.includes("actions")
      ? { actions: [{ name: "other" }, resumeAction] }
      : {
          sessions: [
            { session_id: "session:one", label: "Work" },
            { session_id: "session:two", label: "Review" },
          ],
        };
  });
  expect(sessions).toEqual([
    { id: "session:one", label: "Work" },
    { id: "session:two", label: "Review" },
  ]);
  expect(calls).toEqual([
    ["--autostart=false", "--timeout=3s", "actions", "--json"],
    ["--autostart=false", "--timeout=3s", "session", "ls", "--json"],
  ]);
});

test("Rex discovery offers no destination when Rex is unavailable or the action cannot read the selected store", async () => {
  expect(
    await readRexSessions(undefined, async () => {
      throw new Error("Rex is unavailable");
    }),
  ).toEqual([]);
  const calls: Array<Array<string>> = [];
  expect(
    await readRexSessions(undefined, async (argv) => {
      calls.push(argv);
      return {
        actions: [
          {
            ...resumeAction,
            args: { properties: { task: stringArgument, session: stringArgument } },
          },
        ],
      };
    }),
  ).toEqual([]);
  expect(calls).toHaveLength(1);
});

test("opening a claim session sends the exact Rex destination, holder session and selected store by argv", async () => {
  const store = "/tmp/a database";
  const signal = new AbortController().signal;
  const result = await resumeInRex(
    "APP-1",
    "ses_holder",
    "session:two",
    store,
    signal,
    async (argv, timeout, abort) => {
      expect(argv).toEqual([
        "--autostart=false",
        "--timeout=30s",
        "do",
        "--session=session:two",
        "zinn_resume_session",
        "task=APP-1",
        "session=ses_holder",
        `dir=${store}`,
        "--json",
      ]);
      expect(timeout).toBe(30);
      expect(abort).toBe(signal);
      return { resumed: true, focused: true };
    },
  );
  expect(result.opened).toBe(true);
});

test("opening a claim session reports both a declined action and an unconfirmed Rex invocation", async () => {
  const refused = await resumeInRex(
    "APP-1",
    "ses_holder",
    "session:two",
    "/tmp/example",
    undefined,
    async () => ({ resumed: false, reason: "session_not_found" }),
  );
  expect(refused.opened).toBe(false);
  expect(refused.message).toContain("OpenCode");
  const unavailable = await resumeInRex(
    "APP-1",
    "ses_holder",
    "session:two",
    "/tmp/example",
    undefined,
    async () => {
      throw new Error("Fixture invocation failed");
    },
  );
  expect(unavailable.opened).toBe(false);
  expect(unavailable.message).not.toBe("");
});
