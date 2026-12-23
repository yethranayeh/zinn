// The notes about held tasks against the kit's stubbed engine. A small store in memory answers `zinn` and the clock is
// the kit's, so no database is touched and no model runs.

import type { On } from "claude-code";
import type { Engine, MockClock, MockSession } from "claude-code/testing";

import { test, expect, mock } from "claude-code/testing";

import { VERSION } from "../hooks/register";

const NEXT_TURN = { options: { heldTaskNotes: "next-turn" } };
const WAKE = { options: { heldTaskNotes: "wake" } };
const SESSION = "b7e1c0de-0000-4000-8000-000000000007";
const START = Date.UTC(2026, 11, 23, 9, 0, 0);
const CHECK_MS = 30_000;
const SETTLE_MS = 10_000;
const HOUR_MS = 60 * 60_000;
const UNKNOWN_OPTION = JSON.stringify({
  error: {
    code: "invalid_input",
    details: { reason: "unknown_option" },
    message: "Unknown option",
  },
});

type World = {
  clock: MockClock;
  session: MockSession;
  runs: Array<{ argv: Array<string>; env: Record<string, string> | undefined }>;
  submitted: Array<{ text: string; wait?: unknown }>;
  id: string;
  status: "busy" | "waiting" | "idle";
  draft: string;
  /** Tasks the CLI lists as claimed by the session, with the claim's expiry. */
  claims: Map<string, number>;
  /** What others changed, oldest first. */
  activity: Array<Record<string, unknown>>;
  /** Rows of this plugin that a resumed transcript already holds. */
  saved: Array<{ role: "user"; text: string; toolUses: []; data: unknown }>;
  isOldCli: boolean;
};

function world(on: On): World {
  const w: World = {
    clock: mock.clock(on, { now: START }),
    session: mock.session(on),
    runs: [],
    submitted: [],
    id: SESSION,
    status: "idle",
    draft: "",
    claims: new Map(),
    activity: [],
    saved: [],
    isOldCli: false,
  };
  mock.env(on, { ZINN_CLIENT: "outer/1" });
  on("session.start", async (_$, e) => ({ cwd: e.cwd }));
  on("session.id", async () => ({ value: w.id }));
  on("session.info", async () => ({
    value: { transcriptPath: "", state: { status: w.status } } as never,
  }));
  on("session.messages", async () => ({ value: w.saved as never }));
  on("prompt.read", async () => ({ value: { text: w.draft, cursor: 0 } }));
  on("prompt.submit", async (_$, e) => {
    if (e.origin.kind === "plugin") {
      w.submitted.push({ text: e.text, wait: e.wait });
    }
    return { text: e.text };
  });
  on("tool.call", async () => ({ result: { stdout: "", stderr: "" } as never, text: "" }));
  on("process.run", async (_$, e) => {
    const argv = [...e.argv];
    w.runs.push({ argv, env: e.init?.env });
    const isActivity = argv[1] === "activity";
    const isRefused = isActivity && w.isOldCli;
    const since = Number(argv[argv.indexOf("--since") + 1]);
    const rows = isActivity
      ? w.activity.filter((row) => (row["created_at"] as number) >= since).toReversed()
      : [...w.claims].map(([key, expiresAt]) => ({
          id: `id-${key}`,
          key,
          claim: { claimed_at: START, expires_at: expiresAt },
        }));
    return {
      value: {
        exitCode: isRefused ? 1 : 0,
        stdout: isRefused ? "" : JSON.stringify(rows),
        stderr: isRefused ? UNKNOWN_OPTION : "",
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    };
  });
  return w;
}

let nextId = 0;
/** Someone else changes MDR-1 now. */
function otherChanges(w: World, action = "order", changes: unknown = null): string {
  nextId += 1;
  const id = `01a2a495-0000-7000-8000-${String(nextId).padStart(12, "0")}`;
  w.activity.push({
    id,
    created_at: w.clock.now(),
    actor_name: "Alex",
    actor_kind: "human",
    entity_type: "task",
    entity_id: "id-MDR-1",
    action,
    changes,
  });
  return id;
}

async function start($: Engine, w: World): Promise<void> {
  await $.session.start({ cwd: "/tmp", surface: null, isInteractive: true } as never);
  await w.clock.settle();
}

async function bash($: Engine, w: World, command: string): Promise<void> {
  await $.tool.call({ tool: "Bash", command } as never);
  await w.clock.settle();
}

async function claim($: Engine, w: World, lease = HOUR_MS): Promise<void> {
  w.claims.set("MDR-1", w.clock.now() + lease);
  await bash($, w, "zinn task claim MDR-1 --lease 1h");
}

const prompt = ($: Engine) =>
  $.prompt.submit({ text: "go on", wait: false, origin: { kind: "composer" } } as never);

/** The notes added to the conversation without starting a turn. */
const notes = (w: World): Array<string> =>
  w.session
    .appended()
    .filter((row) => row.message.type === "user" && row.door === "note")
    .map((row) => (row.message.content[0] as unknown as { text: string }).text);

test("off by default: nothing is read", async ($, on) => {
  const w = world(on);
  await start($, w);
  await claim($, w);
  otherChanges(w);
  await prompt($);
  await w.clock.advance(HOUR_MS);
  expect(w.runs).toEqual([]);
});

for (const [name, options] of [
  ["next-turn", NEXT_TURN],
  ["wake", WAKE],
] as const) {
  test(
    `${name}: holding nothing, one read at the start and none after it`,
    options,
    async ($, on) => {
      const w = world(on);
      await start($, w);
      w.status = "busy";
      await prompt($);
      await bash($, w, "zinn task view MDR-1");
      await w.clock.advance(HOUR_MS);
      expect(w.runs).toHaveLength(1);
      expect(w.runs[0]!.argv).toContain(SESSION);
      expect(w.runs[0]!.env?.["ZINN_CLIENT"]).toBe(`outer/1 zinn-claude-code:held/${VERSION}`);
    },
  );

  test(
    `${name}: an older CLI is asked once and the feature stays quiet`,
    options,
    async ($, on) => {
      const w = world(on);
      w.isOldCli = true;
      await start($, w);
      w.status = "busy";
      await claim($, w);
      const count = w.runs.length;
      otherChanges(w);
      await w.clock.advance(HOUR_MS);
      await claim($, w);
      await prompt($);
      expect(w.runs.filter((run) => run.argv[1] === "activity")).toHaveLength(1);
      expect(w.runs).toHaveLength(count);
      expect([...notes(w), ...w.submitted]).toEqual([]);
    },
  );

  test(`${name}: once the agent released the task, nothing is read`, options, async ($, on) => {
    const w = world(on);
    await start($, w);
    w.status = "busy";
    await claim($, w);
    w.claims.clear();
    await bash($, w, "zinn task release MDR-1");
    const count = w.runs.length;
    await w.clock.advance(HOUR_MS);
    expect(w.runs).toHaveLength(count);
  });
}

test("the read leaves out this session by its ID", NEXT_TURN, async ($, on) => {
  const w = world(on);
  await start($, w);
  await claim($, w);
  const { argv } = w.runs.findLast((run) => run.argv[1] === "activity")!;
  expect(argv[argv.indexOf("--exclude-session") + 1]).toBe(SESSION);
});

test(
  "next-turn, working: several changes become one note, told once, and no turn starts",
  NEXT_TURN,
  async ($, on) => {
    const w = world(on);
    await start($, w);
    w.status = "busy";
    await claim($, w);
    const ids = [otherChanges(w), otherChanges(w)];
    await w.clock.advance(CHECK_MS);
    await w.clock.advance(CHECK_MS * 4);
    expect(notes(w)).toHaveLength(1);
    for (const id of ids) {
      expect(notes(w)[0]).toContain(id.slice(-8));
    }
    expect(w.submitted).toEqual([]);
  },
);

test(
  "next-turn, idle: nothing is read until the next prompt, which gets the note",
  NEXT_TURN,
  async ($, on) => {
    const w = world(on);
    await start($, w);
    await claim($, w);
    const count = w.runs.length;
    otherChanges(w);
    await w.clock.advance(HOUR_MS / 2);
    expect(w.runs).toHaveLength(count);
    await prompt($);
    expect(notes(w)).toHaveLength(1);
  },
);

test("wake, idle: several quick changes start one turn", WAKE, async ($, on) => {
  const w = world(on);
  await start($, w);
  await claim($, w);
  await w.clock.advance(CHECK_MS - 1000);
  otherChanges(w);
  await w.clock.advance(1000);
  expect(w.submitted).toEqual([]);
  otherChanges(w);
  await w.clock.advance(SETTLE_MS);
  expect(w.submitted).toHaveLength(1);
  expect(w.submitted[0]!.text.match(/\(activity /g)).toHaveLength(2);
  await w.clock.advance(HOUR_MS / 2);
  expect(w.submitted).toHaveLength(1);
  expect(notes(w)).toEqual([]);
});

test("wake, working: the note enters the running turn", WAKE, async ($, on) => {
  const w = world(on);
  await start($, w);
  w.status = "busy";
  await claim($, w);
  otherChanges(w);
  await w.clock.advance(CHECK_MS);
  expect(w.submitted).toHaveLength(1);
  expect(w.submitted[0]!.wait).toBe(false);
});

test(
  "wake, with text in the prompt: the note waits for the person's message",
  WAKE,
  async ($, on) => {
    const w = world(on);
    w.draft = "half a sent";
    await start($, w);
    await claim($, w);
    otherChanges(w);
    await w.clock.advance(CHECK_MS + SETTLE_MS);
    expect(w.submitted).toEqual([]);
    expect(notes(w)).toHaveLength(1);
  },
);

test("wake, idle: the checks get rarer, down to one in ten minutes", WAKE, async ($, on) => {
  const w = world(on);
  await start($, w);
  await claim($, w, 24 * HOUR_MS);
  await w.clock.advance(HOUR_MS);
  const count = w.runs.length;
  await w.clock.advance(HOUR_MS);
  expect(w.runs.length - count).toBe(6);
});

test(
  "a takeover is told as a task you held, and nothing is read after it",
  NEXT_TURN,
  async ($, on) => {
    const w = world(on);
    await start($, w);
    w.status = "busy";
    await claim($, w);
    await w.clock.advance(1000);
    otherChanges(w, "claim_take", { replaced: { actor_session_id: SESSION } });
    await w.clock.advance(CHECK_MS);
    expect(notes(w)).toHaveLength(1);
    expect(notes(w)[0]).toContain("which you held");
    const count = w.runs.length;
    await w.clock.advance(HOUR_MS);
    expect(w.runs).toHaveLength(count);
  },
);

test("a change just before the agent releases the task is still told", NEXT_TURN, async ($, on) => {
  const w = world(on);
  await start($, w);
  w.status = "busy";
  await claim($, w);
  otherChanges(w);
  w.claims.clear();
  await bash($, w, "zinn task move MDR-1 Review");
  expect(notes(w)).toHaveLength(1);
  expect(notes(w)[0]).toContain("which you held");
});

test(
  "nothing is read after the claim ran out, until a comment by the agent revives it",
  NEXT_TURN,
  async ($, on) => {
    const w = world(on);
    await start($, w);
    w.status = "busy";
    await claim($, w, CHECK_MS);
    w.claims.clear();
    await w.clock.advance(CHECK_MS);
    const count = w.runs.length;
    await w.clock.advance(HOUR_MS);
    expect(w.runs).toHaveLength(count);
    w.claims.set("MDR-1", w.clock.now() + HOUR_MS);
    await bash($, w, "zinn task comment create MDR-1 --text back");
    otherChanges(w);
    await w.clock.advance(CHECK_MS);
    expect(notes(w)).toHaveLength(1);
  },
);

test("a renewed claim is looked up once, not on every check", NEXT_TURN, async ($, on) => {
  const w = world(on);
  await start($, w);
  w.status = "busy";
  await claim($, w, CHECK_MS);
  w.claims.set("MDR-1", w.clock.now() + 2 * HOUR_MS);
  const lists = () => w.runs.filter((run) => run.argv[1] === "task").length;
  const count = lists();
  await w.clock.advance(HOUR_MS);
  expect(lists()).toBe(count + 1);
});

test(
  "a resumed session is told what it missed while it was closed, and nothing twice",
  NEXT_TURN,
  async ($, on) => {
    const w = world(on);
    w.claims.set("MDR-1", START + HOUR_MS);
    const known = otherChanges(w);
    const missed = otherChanges(w);
    w.saved.push({ role: "user", text: "", toolUses: [], data: { ids: [known] } });
    await start($, w);
    expect(notes(w)).toHaveLength(1);
    expect(notes(w)[0]).toContain(missed.slice(-8));
    expect(notes(w)[0]).not.toContain(known.slice(-8));
  },
);

test("/clear: the new conversation holds nothing, so nothing is read", WAKE, async ($, on) => {
  const w = world(on);
  await start($, w);
  await claim($, w);
  w.id = "b7e1c0de-0000-4000-8000-000000000008";
  w.claims.clear();
  await w.clock.advance(CHECK_MS);
  const count = w.runs.length;
  otherChanges(w);
  await w.clock.advance(HOUR_MS);
  expect(w.runs).toHaveLength(count);
  expect(w.submitted).toEqual([]);
});
