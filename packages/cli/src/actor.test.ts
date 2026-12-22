import type { Actor } from "@zinn-dev/core";

import { expect, test } from "bun:test";

import packageJson from "../package.json";
import { detectAgent, resolveActor, SESSION_DECLARATIONS } from "./actor";
import { formatShortSessionId } from "./presentation/activity-presentation";

type Env = Record<string, string | undefined>;

function agent(
  name: string | null,
  source: string,
  identity: Partial<Pick<Actor, "sessionId" | "threadId" | "agent" | "model" | "effort">> = {},
): Actor {
  return {
    name,
    email: null,
    kind: "agent",
    source,
    sessionId: null,
    threadId: null,
    agent: null,
    model: null,
    effort: null,
    client: `zinn-cli/${packageJson.version}`,
    ...identity,
  };
}

test("AI_AGENT is recorded as given, ahead of tool markers", () => {
  expect(detectAgent({ AI_AGENT: "claude-code_2-1-280_agent", CLAUDECODE: "1" })).toEqual(
    agent("claude-code_2-1-280_agent", "env:AI_AGENT"),
  );
  expect(detectAgent({ AI_AGENT: "hermes" })).toEqual(agent("hermes", "env:AI_AGENT"));
});

test("AGENT comes before CLAUDECODE, since Amp sets both", () => {
  expect(detectAgent({ AGENT: "amp", CLAUDECODE: "1" })).toEqual(agent("amp", "env:AGENT"));
});

test("tool-specific markers keep their existing names and record their deciding variable", () => {
  const cases: Array<[Env, string, string, Partial<Pick<Actor, "sessionId" | "threadId">>?]> = [
    [{ CLAUDECODE: "1" }, "claude-code", "CLAUDECODE"],
    [{ CODEX_THREAD_ID: "thread" }, "codex", "CODEX_THREAD_ID", { threadId: "thread" }],
    [{ CODEX_SANDBOX: "seatbelt" }, "codex", "CODEX_SANDBOX"],
    [{ OPENCODE: "1" }, "opencode", "OPENCODE"],
    [{ GEMINI_CLI: "1" }, "gemini-cli", "GEMINI_CLI"],
    [{ CLINE_ACTIVE: "true" }, "cline", "CLINE_ACTIVE"],
    [{ CURSOR_AGENT: "1" }, "cursor", "CURSOR_AGENT"],
    [{ COPILOT_AGENT_SESSION_ID: "session" }, "copilot", "COPILOT_AGENT_SESSION_ID"],
    [{ CRUSH: "1" }, "crush", "CRUSH"],
  ];

  for (const [env, name, variable, identity] of cases) {
    expect(detectAgent(env)).toEqual(agent(name, `env:${variable}`, identity));
  }
});

test("numeric and boolean AI_AGENT or AGENT values are flags", () => {
  const flagValues = ["0", "01", "42", "TRUE", "False", "yes", "NO", "on", "OFF"];

  for (const variable of ["AI_AGENT", "AGENT"] as const) {
    for (const value of flagValues) {
      expect(detectAgent({ [variable]: value })).toEqual(agent(null, `env:${variable}`));
    }
  }

  expect(detectAgent({ AI_AGENT: "1", AGENT: "false" })).toEqual(agent(null, "env:AI_AGENT"));
});

test("flag values continue to named markers and do not mask a named AGENT", () => {
  expect(detectAgent({ AGENT: "1", OPENCODE: "1" })).toEqual(agent("opencode", "env:OPENCODE"));
  expect(detectAgent({ AI_AGENT: "opencode", AGENT: "1", OPENCODE: "1" })).toEqual(
    agent("opencode", "env:AI_AGENT"),
  );
  expect(detectAgent({ AI_AGENT: "false", AGENT: "amp", CLAUDECODE: "1" })).toEqual(
    agent("amp", "env:AGENT"),
  );
  expect(detectAgent({ AI_AGENT: "1", AGENT: "no", OPENCODE: "1" })).toEqual(
    agent("opencode", "env:OPENCODE"),
  );
});

test("ZINN declarations carry the six identity fields and trim blank edges", () => {
  expect(
    detectAgent({
      AI_AGENT: "test-agent",
      ZINN_SESSION_ID: "session/1",
      ZINN_THREAD_ID: "thread/2",
      ZINN_AGENT: "Explore",
      ZINN_MODEL: "provider/model",
      ZINN_EFFORT: "0.7",
    }),
  ).toEqual(
    agent("test-agent", "env:AI_AGENT", {
      sessionId: "session/1",
      threadId: "thread/2",
      agent: "Explore",
      model: "provider/model",
      effort: "0.7",
    }),
  );

  expect(
    detectAgent({
      OPENCODE: "1",
      ZINN_SESSION_ID: "  ",
      ZINN_THREAD_ID: "",
      ZINN_AGENT: " \t",
      ZINN_MODEL: "",
      ZINN_EFFORT: "  ",
    }),
  ).toEqual(agent("opencode", "env:OPENCODE"));
});

test("the selected session and thread always come from one declarer", () => {
  expect(
    detectAgent({
      AI_AGENT: "test-agent",
      ZINN_SESSION_ID: "zinn-session",
      ZINN_THREAD_ID: "zinn-thread",
      CLAUDE_CODE_SESSION_ID: "claude-session",
      CODEX_SESSION_ID: "codex-session",
      CODEX_THREAD_ID: "codex-thread",
    }),
  ).toEqual(
    agent("test-agent", "env:AI_AGENT", { sessionId: "zinn-session", threadId: "zinn-thread" }),
  );

  expect(
    detectAgent({
      CLAUDECODE: "1",
      CLAUDE_CODE_SESSION_ID: "claude-session",
      CODEX_SESSION_ID: "codex-session",
      CODEX_THREAD_ID: "codex-thread",
    }),
  ).toEqual(agent("claude-code", "env:CLAUDECODE", { sessionId: "claude-session" }));

  expect(
    detectAgent({ CODEX_SESSION_ID: "parent-session", CODEX_THREAD_ID: "child-thread" }),
  ).toEqual(
    agent("codex", "env:CODEX_THREAD_ID", {
      sessionId: "parent-session",
      threadId: "child-thread",
    }),
  );
});

test("a partial ZINN pair wins as a pair instead of borrowing a native value", () => {
  expect(
    detectAgent({
      CLAUDECODE: "1",
      ZINN_SESSION_ID: "zinn-session",
      ZINN_THREAD_ID: "",
      CLAUDE_CODE_SESSION_ID: "claude-session",
      CODEX_SESSION_ID: "codex-session",
      CODEX_THREAD_ID: "codex-thread",
    }),
  ).toEqual(agent("claude-code", "env:CLAUDECODE", { sessionId: "zinn-session" }));

  expect(
    detectAgent({
      OPENCODE: "1",
      ZINN_THREAD_ID: "zinn-thread",
      CODEX_SESSION_ID: "codex-session",
    }),
  ).toEqual(agent("opencode", "env:OPENCODE", { threadId: "zinn-thread" }));

  expect(
    detectAgent({
      CLAUDECODE: "1",
      ZINN_SESSION_ID: " ",
      ZINN_THREAD_ID: "\t",
      CLAUDE_CODE_SESSION_ID: "claude-session",
      CODEX_THREAD_ID: "outer-thread",
    }),
  ).toEqual(agent("claude-code", "env:CLAUDECODE", { sessionId: "claude-session" }));
});

test("deferred native session values stay unset while Copilot remains a marker", () => {
  expect(
    detectAgent({
      COPILOT_AGENT_SESSION_ID: "copilot-session",
      HERMES_SESSION_ID: "hermes-session",
      CLAUDE_CODE_CHILD_SESSION: "1",
    }),
  ).toEqual(agent("copilot", "env:COPILOT_AGENT_SESSION_ID"));
});

// ZINN-290: OpenCode's main shell carries the root ID and a subagent's shell its own ID.
test("OPENCODE_SESSION_ID is a thread without a session, after the other declarers", () => {
  expect(detectAgent({ OPENCODE: "1", OPENCODE_SESSION_ID: " ses_root " })).toEqual(
    agent("opencode", "env:OPENCODE", { threadId: "ses_root" }),
  );
  expect(
    detectAgent({
      OPENCODE: "1",
      OPENCODE_SESSION_ID: "ses_child",
      ZINN_SESSION_ID: "plugin-root",
    }),
  ).toEqual(agent("opencode", "env:OPENCODE", { sessionId: "plugin-root" }));
  expect(
    detectAgent({
      CLAUDECODE: "1",
      CLAUDE_CODE_SESSION_ID: "claude-root",
      OPENCODE_SESSION_ID: "ses_inner",
    }),
  ).toEqual(agent("claude-code", "env:CLAUDECODE", { sessionId: "claude-root" }));
});

// ZINN-320: CLAUDE_EFFORT reports a value even for models that take no effort.
test("CLAUDE_EFFORT is not read as the effort", () => {
  expect(detectAgent({ CLAUDECODE: "1", CLAUDE_EFFORT: "high" })).toEqual(
    agent("claude-code", "env:CLAUDECODE"),
  );
  expect(detectAgent({ CLAUDECODE: "1", CLAUDE_EFFORT: "high", ZINN_EFFORT: "low" })?.effort).toBe(
    "low",
  );
});

test("empty or unrelated variables are not agents", () => {
  expect(detectAgent({})).toBeNull();
  expect(detectAgent({ AI_AGENT: "  ", AGENT: "", HOME: "/home/someone" })).toBeNull();
  expect(detectAgent({ ZINN_SESSION_ID: "session", ZINN_MODEL: "model" })).toBeNull();
});

test("human fallback keeps explicit null identity fields and accepts declared metadata", () => {
  const fallback = resolveActor({})!;
  expect(fallback.kind).toBe("human");
  expect(typeof fallback.name).toBe("string");
  expect(fallback.name?.length).toBeGreaterThan(0);
  expect(["git-config", "os-user"]).toContain(fallback.source as string);
  expect(fallback.sessionId).toBeNull();
  expect(fallback.threadId).toBeNull();
  expect(fallback.agent).toBeNull();
  expect(fallback.model).toBeNull();
  expect(fallback.effort).toBeNull();

  const declared = resolveActor({
    ZINN_SESSION_ID: "human-session",
    ZINN_THREAD_ID: "human-thread",
    ZINN_AGENT: "general",
    ZINN_MODEL: "provider/model",
    ZINN_EFFORT: "medium",
  })!;
  expect(declared.kind).toBe("human");
  expect(declared.source).toBe(fallback.source);
  expect(declared.sessionId).toBe("human-session");
  expect(declared.threadId).toBe("human-thread");
  expect(declared.agent).toBe("general");
  expect(declared.model).toBe("provider/model");
  expect(declared.effort).toBe("medium");
});

test("every CLI actor supplies its version and preserves the trimmed client declaration", () => {
  const ownClient = `zinn-cli/${packageJson.version}`;
  for (const env of [{}, { OPENCODE: "1" }, { AGENT: "1" }]) {
    for (const declared of [
      undefined,
      "",
      " \n\t ",
      "  rex/0.9  zinn-opencode:panel/0.3.0\t(custom ui)  ",
    ]) {
      const client = resolveActor({ ...env, ZINN_CLIENT: declared })!.client;
      expect(client).toBe(declared?.trim() ? `${ownClient} ${declared.trim()}` : ownClient);
    }
  }
});

test("every CLI actor records the process working directory", () => {
  for (const env of [{}, { OPENCODE: "1" }]) {
    expect(resolveActor(env)!.directory).toBe(process.cwd());
    expect(resolveActor(env, "/work/app")!.directory).toBe("/work/app");
    expect(detectAgent(env)?.directory).toBeUndefined();
  }
});

// Made-up IDs in each host's format, as if two sessions started in the same second.
const SAME_SECOND_SAMPLES: Record<string, [string, string]> = {
  // Random UUIDv4
  CLAUDE_CODE_SESSION_ID: [
    "3f2a9c41-7b8e-4d2a-9f61-0c5e8b7a1d34",
    "a81d0e57-2c94-4b6f-8e13-5d7f9a2c6b08",
  ],
  // UUIDv7, whose first 48 bits are a millisecond timestamp
  CODEX_SESSION_ID: [
    "019b4a3c-5e10-7a4d-8c21-6f3e9b0d47a2",
    "019b4a3c-5f02-7e19-b5c8-2a7d41f0c93e",
  ],
  CODEX_THREAD_ID: ["019b4a3c-6a71-7c02-9d4e-81b5f6a3e270", "019b4a3c-6b05-75f8-a3c9-4e0d72b18f6c"],
  // ses_, 12 hexadecimal characters of time, then 14 random base62 characters
  OPENCODE_SESSION_ID: ["ses_d6a1f2c34ffeKq7RzT2mVx9LbN", "ses_d6a1f2c36ffdH3wPd8YsQe4JcU"],
};

test("ZINN-748: two IDs a host starts in the same second keep different short forms", () => {
  const hostVariables = SESSION_DECLARATIONS.flatMap(({ session, thread }) => [session, thread])
    .filter((variable) => variable !== null)
    .filter((variable) => !variable.startsWith("ZINN_"));
  expect(hostVariables.length).toBeGreaterThan(0);

  for (const variable of hostVariables) {
    const samples = SAME_SECOND_SAMPLES[variable];
    expect(samples, `${variable} needs two sample IDs in its host's format`).toBeDefined();
    const [first, second] = samples!;
    expect(formatShortSessionId(first), variable).not.toBe(formatShortSessionId(second));
  }
});
