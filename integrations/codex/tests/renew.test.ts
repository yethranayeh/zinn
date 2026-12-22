import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import cliPackage from "../../../packages/cli/package.json";
import { openDatabase } from "../../../packages/core/src/sqlite/bun.ts";
import { renewClaims } from "../src/hooks/renew";
import { CODEX_CLIENT } from "../src/shared/cli";
import { cliPath, fixture } from "./helpers";

const RENEWAL_TEST_BUDGET_MS = 10_000;

function renewalFixture() {
  const renewal = fixture();
  const store = renewal.settings.store;
  const cliAs = (session: string | null, thread: string, ...args: Array<string>) => {
    const result = Bun.spawnSync(["node", cliPath, ...args, "--json"], {
      env: {
        ...renewal.env,
        AI_AGENT: "codex",
        ZINN_SESSION_ID: session ?? undefined,
        ZINN_THREAD_ID: thread,
      },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return JSON.parse(result.stdout.toString());
  };
  const age = (key: string, minutes: number) => {
    const task = renewal.cli(["task", "view", key]);
    const db = openDatabase(join(store, "data/zinn.sqlite"), { create: false });
    try {
      db.query("UPDATE task_claim SET renewed_at = ? WHERE task_id = ?").run(
        Date.now() - minutes * 60_000,
        task.id,
      );
    } finally {
      db.close();
    }
    return task.id;
  };
  const history = (key: string) =>
    renewal
      .cli(["task", "view", key, "--history"])
      .activity.filter((row: { action: string }) => row.action === "claim_heartbeat");
  return { ...renewal, store, cliAs, age, history };
}

function tracedRenewalFixture(scenario: string) {
  const began = performance.now();
  const renewal = renewalFixture();
  const { store } = renewal;
  const chat = "renew-root";
  const other = "other-chat";
  const wrapper = join(renewal.directory, "renew-cli.mjs");
  const trace = join(renewal.directory, "renew-calls.jsonl");
  const race = join(renewal.directory, "race.json");
  const stale = join(renewal.directory, "stale.json");
  const settings = { ...renewal.settings, cli: ["node", wrapper] };
  writeFileSync(
    wrapper,
    `import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
const racePath = ${JSON.stringify(race)};
const stalePath = ${JSON.stringify(stale)};
const cli = ${JSON.stringify(cliPath)};
appendFileSync(${JSON.stringify(trace)}, JSON.stringify(args) + "\\n");
if (args[1] === "list" && existsSync(stalePath)) {
    process.stdout.write(readFileSync(stalePath));
} else {
    if (args[1] === "heartbeat" && existsSync(racePath)) {
        const { action, root, taskId } = JSON.parse(readFileSync(racePath, "utf8"));
        unlinkSync(racePath);
        if (action === "limit") {
            const { DatabaseSync } = await import("node:sqlite");
            const db = new DatabaseSync(process.env.ZINN_DIR + "/data/zinn.sqlite");
            db.prepare("UPDATE task_claim SET worked_at = 0 WHERE task_id = ?").run(taskId);
            db.close();
        } else {
            const mutation = action === "release" ? ["release", args[2]] : ["claim", args[2], "--lease", "1h", "--force"];
            const env = { ...process.env, ZINN_SESSION_ID: action === "release" ? root : "takeover-chat" };
            const change = spawnSync(process.execPath, [cli, "task", ...mutation, "--json"], {env});
            if (change.status !== 0) { throw new Error(change.stderr.toString()); }
        }
    }
    if (args[1] === "list" && existsSync(racePath)) {
        const list = spawnSync(process.execPath, [cli, ...args], {env: process.env});
        if (list.status !== 0) { throw new Error(list.stderr.toString()); }
        writeFileSync(stalePath, list.stdout);
        process.stdout.write(list.stdout);
    } else {
        await import(${JSON.stringify(pathToFileURL(cliPath).href)});
    }
}`,
  );

  const signal = new AbortController().signal;
  const renew = (event: string, turn: string, session = chat, agent?: string) =>
    renewClaims(
      {
        hook_event_name: event,
        session_id: session,
        agent_id: agent,
        turn_id: turn,
        cwd: store,
        model: "fixture-model",
        agent_type: agent ? "worker" : undefined,
        ...(event === "PostToolUse" ? { tool_name: "Bash", tool_use_id: "fixture-tool" } : {}),
      },
      settings,
      performance.now() + RENEWAL_TEST_BUDGET_MS,
      signal,
    );
  const count = (...args: Array<string>) =>
    existsSync(trace)
      ? readFileSync(trace, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Array<string>)
          .filter((command) => args.every((arg, index) => command[index] === arg)).length
      : 0;
  const inherited = { ZINN_CLIENT: "fixture/1", CODEX_SESSION_ID: other, CODEX_THREAD_ID: other };
  const previous = Object.entries(inherited).map(([name, value]) => {
    const original = process.env[name];
    process.env[name] = value;
    return [name, original] as const;
  });
  return {
    ...renewal,
    settings,
    chat,
    other,
    renew,
    count,
    race,
    stale,
    cleanup() {
      for (const [name, value] of previous) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
      renewal.cleanup();
      console.info(`Renewal ${scenario} timing (${Math.round(performance.now() - began)} ms)`);
    },
  };
}

test.serial(
  "renewal uses verified tool turns and renews due claims across projects",
  async () => {
    const renewal = tracedRenewalFixture("tool turns and ownership");
    const { store, cliAs, age, history, chat, other, renew, count, settings } = renewal;
    const child = "renew-child";
    try {
      renewal.cli(["project", "create", "MAIN"]);
      renewal.cli(["project", "create", "SIDE"]);
      for (const title of ["Early", "Expired", "Foreign session", "Child thread only"]) {
        renewal.cli(["task", "create", "MAIN", "--title", title]);
      }
      renewal.cli(["task", "create", "SIDE", "--title", "Unmentioned across projects"]);
      writeFileSync(join(store, "settings.json"), JSON.stringify({ defaultProject: "MAIN" }));
      for (const [key, session, thread, minutes] of [
        ["MAIN-1", chat, chat, 5],
        ["MAIN-2", chat, chat, 61],
        ["MAIN-3", other, child, 35],
        ["MAIN-4", null, child, 35],
        ["SIDE-1", chat, chat, 35],
      ] as const) {
        cliAs(session, thread, "task", "claim", key, "--lease", "1h");
        age(key, minutes);
      }

      expect(await renew("Stop", "plain")).toBeNull();
      await renew("PostToolUse", "child-turn", chat, child);
      await renew("PostToolUse", "child-turn", chat, child);
      expect(await renew("Stop", "child-turn")).toBeNull();
      expect(await renew("SubagentStop", "child-turn", chat, "wrong-child")).toBeNull();
      expect(count()).toBe(0);
      expect(await renew("SubagentStop", "child-turn", chat, child)).toBeNull();
      expect(count("task", "list")).toBe(1);
      expect(count("task", "heartbeat")).toBe(2);
      expect(count("--version")).toBe(1);
      await renew("PostToolUse", "child-turn", chat, child);
      expect(await renew("SubagentStop", "child-turn", chat, child)).toBeNull();
      expect(count("task", "list")).toBe(1);
      expect(history("SIDE-1")).toMatchObject([
        {
          actor_kind: "agent",
          actor_session_id: chat,
          actor_thread_id: child,
          actor_agent: "worker",
          actor_client: `zinn-cli/${cliPackage.version} fixture/1 ${CODEX_CLIENT}`,
        },
      ]);
      expect(history("MAIN-4")).toMatchObject([{ actor_session_id: null, actor_thread_id: child }]);
      for (const key of ["MAIN-1", "MAIN-2", "MAIN-3"]) {
        expect(history(key)).toHaveLength(0);
      }
      await renew("PostToolUse", "other-turn", other);
      expect(await renew("Stop", "other-turn", other)).toBeNull();
      expect(history("MAIN-3")).toMatchObject([
        { actor_session_id: other, actor_thread_id: other },
      ]);

      age("SIDE-1", 35);
      const before = count();
      settings.renewClaims = false;
      await renew("PostToolUse", "disabled");
      expect(await renew("Stop", "disabled")).toBeNull();
      expect(count()).toBe(before);
      expect(history("SIDE-1")).toHaveLength(1);
    } finally {
      renewal.cleanup();
    }
  },
  30_000,
);

test.serial.each(["release", "takeover", "limit"] as const)(
  "renewal handles a %s race, stale snapshots and reacquisition",
  async (action) => {
    const renewal = tracedRenewalFixture(action);
    const { cliAs, age, history, chat, renew, count, race, stale } = renewal;
    const key = "MAIN-1";
    try {
      renewal.cli(["project", "create", "MAIN"]);
      renewal.cli(["task", "create", "MAIN", "--title", "Due claim"]);
      cliAs(chat, chat, "task", "claim", key, "--lease", "1h");
      const taskId = age(key, 35);

      // Change the isolated store after listing and before the heartbeat transaction.
      writeFileSync(race, JSON.stringify({ action, root: chat, taskId }));
      await renew("PostToolUse", action);
      expect(await renew("Stop", action)).toMatchObject({
        systemMessage: expect.stringContaining(key),
      });
      expect(count("task", "heartbeat", key)).toBe(1);
      await renew("PostToolUse", `${action}-stale`);
      expect(await renew("Stop", `${action}-stale`)).toBeNull();
      expect(count("task", "heartbeat", key)).toBe(1);
      expect(history(key)).toHaveLength(0);
      rmSync(stale);

      cliAs(action === "takeover" ? "takeover-chat" : chat, chat, "task", "release", key);
      cliAs(chat, chat, "task", "claim", key, "--lease", "1h");
      age(key, 35);
      await renew("PostToolUse", `${action}-reacquired`);
      expect(await renew("Stop", `${action}-reacquired`)).toBeNull();
      expect(history(key)).toHaveLength(1);
    } finally {
      renewal.cleanup();
    }
  },
  30_000,
);

test("an eligible renewal with an expired deadline emits no notice or heartbeat", async () => {
  const renewal = renewalFixture();
  const { cliAs, age, history, settings, store } = renewal;
  const chat = "deadline-chat";
  const turn = { session_id: chat, turn_id: "expired-deadline", cwd: store };
  const tool = { hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "fixture-tool" };
  const stop = { hook_event_name: "Stop" };
  const signal = new AbortController().signal;
  try {
    renewal.cli(["project", "create", "DUE"]);
    renewal.cli(["task", "create", "DUE", "--title", "Due claim"]);
    cliAs(chat, chat, "task", "claim", "DUE-1", "--lease", "1h");
    age("DUE-1", 35);

    await renewClaims(
      { ...turn, ...tool },
      settings,
      performance.now() + RENEWAL_TEST_BUDGET_MS,
      signal,
    );
    expect(
      await renewClaims({ ...turn, ...stop }, settings, performance.now() - 1, signal),
    ).toBeNull();
    expect(history("DUE-1")).toHaveLength(0);

    const nextTurn = { ...turn, turn_id: "within-deadline" };
    await renewClaims(
      { ...nextTurn, ...tool },
      settings,
      performance.now() + RENEWAL_TEST_BUDGET_MS,
      signal,
    );
    await renewClaims(
      { ...nextTurn, ...stop },
      settings,
      performance.now() + RENEWAL_TEST_BUDGET_MS,
      signal,
    );
    expect(history("DUE-1")).toHaveLength(1);
  } finally {
    renewal.cleanup();
  }
}, 30_000);
