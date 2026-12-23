import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { TEST_ENVIRONMENT } from "../../../../scripts/test-isolation.ts";
import {
  ACTIVITY_MARK_TTL_MS,
  PROBE_RECHECK_MS,
  isRecentActivity,
  probeSessions,
  readActivityMarks,
  readDeletedKey,
  sessionRunning,
  shouldProbe,
} from "./session.ts";
type Context = Parameters<typeof probeSessions>[0];
const directory = mkdtempSync(join(tmpdir(), "zinn-panel-session-"));
const store = join(directory, "store");
const bin = join(directory, "bin");
const executable = join(bin, "zinn");
const cli = resolve(import.meta.dir, "../../../../packages/cli/index.ts");
const spawn = Bun.spawn;
let restoreSpawn: (() => void) | undefined;
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const wrapper = `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(cli)} "$@"\n`;
/** The marks one read finds for the given sessions and keys, or the failure. */
async function marks(sessions: Array<string>, keys: Array<string>) {
  const read = await readActivityMarks(sessions, keys);
  return read.ok ? Object.fromEntries(read.value) : { failed: read.error };
}
function command(session: string, args: Array<string>) {
  const result = Bun.spawnSync([process.execPath, cli, ...args, "--json"], {
    env: { ...TEST_ENVIRONMENT, ZINN_DIR: store, ZINN_SESSION_ID: session, ZINN_AGENT: "opencode" },
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return JSON.parse(result.stdout.toString());
}
beforeAll(() => {
  mkdirSync(bin);
  mkdirSync(store);
  writeFileSync(executable, wrapper);
  chmodSync(executable, 0o755);
  const mock = spyOn(Bun, "spawn").mockImplementation(((
    cmd: Array<string>,
    options: Parameters<typeof Bun.spawn>[1],
  ) => {
    return spawn(cmd[0] === "zinn" ? [executable, ...cmd.slice(1)] : cmd, {
      ...options,
      env: { ...TEST_ENVIRONMENT, ZINN_DIR: store },
    });
  }) as typeof Bun.spawn);
  restoreSpawn = () => mock.mockRestore();
  command("ses_root", ["project", "create", "PANEL"]);
  command("ses_child", ["task", "create", "PANEL", "--title", "Child session work"]);
  command("ses_other", [
    "task",
    "create",
    "PANEL",
    "--title",
    "Other session work",
    "--description",
    "meta.session: ses_root",
  ]);
});
afterEach(() => {
  writeFileSync(executable, wrapper);
});
afterAll(() => {
  restoreSpawn?.();
  rmSync(directory, { recursive: true, force: true });
});
test("native activity associates a task without description metadata with its session", async () => {
  expect(await marks(["ses_child"], ["PANEL-1"])).toEqual({ "PANEL-1": expect.any(Number) });
  expect(await marks(["ses_root"], ["PANEL-1"])).toEqual({});
  expect(await marks(["SES_CHILD"], ["PANEL-1"])).toEqual({});
});
test("a misleading description footer does not associate another session's task", async () => {
  expect(await marks(["ses_root"], ["PANEL-2"])).toEqual({});
  expect(await marks(["ses_other"], ["PANEL-2"])).toEqual({ "PANEL-2": expect.any(Number) });
});
test("a later native write associates an already existing task", async () => {
  expect(await marks(["ses_later"], ["PANEL-1"])).toEqual({});
  command("ses_later", ["task", "comment", "create", "PANEL-1", "--text", "Verified the result"]);
  expect(await marks(["ses_later"], ["PANEL-1"])).toEqual({ "PANEL-1": expect.any(Number) });
});
test("session-family attribution includes a child's native writes and excludes unrelated sessions", async () => {
  const context = {
    data: {
      session: { root: () => "ses_root", family: () => ["ses_root", "ses_child", "ses_child", ""] },
    },
  } as unknown as Context;
  const sessions = probeSessions(context, "ses_root");
  expect(sessions).toEqual(["ses_root", "ses_child"]);
  expect(await marks(sessions, ["PANEL-1", "PANEL-2"])).toEqual({ "PANEL-1": expect.any(Number) });
});
test("missing family APIs retain the open session", () => {
  const context = { data: { session: {} } } as unknown as Context;
  expect(probeSessions(context, "ses_open")).toEqual(["ses_open"]);
});
test("a read that is not an activity list fails, and other sessions' activity marks nothing", async () => {
  for (const payload of ["null", "{}", "not json"]) {
    writeFileSync(executable, `#!/bin/sh\nprintf '%s' ${quote(payload)}\n`);
    expect(await marks(["ses_root"], ["PANEL-1"])).toEqual({ failed: expect.any(String) });
  }
  const other = [{ task_key: "PANEL-1", actor_session_id: "ses_other", created_at: Date.now() }];
  writeFileSync(executable, `#!/bin/sh\nprintf '%s' ${quote(JSON.stringify(other))}\n`);
  expect(await marks(["ses_root"], ["PANEL-1"])).toEqual({});
});
test("a failed CLI read is a failure, not an empty result", async () => {
  writeFileSync(
    executable,
    '#!/bin/sh\nprintf \'%s\' \'{"error":{"code":"invalid_input"}}\' >&2\nexit 2\n',
  );
  expect(await marks(["ses_root"], ["PANEL-1"])).toEqual({ failed: expect.any(String) });
});
test("a round with a 200-session family and five visible keys starts one activity read (ZOC-94)", async () => {
  const recorded = join(directory, "round-calls.log");
  writeFileSync(recorded, "");
  writeFileSync(
    executable,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> ${quote(recorded)}\nprintf '%s' '[]'\n`,
  );
  const family = Array.from({ length: 200 }, (_, index) => `ses_family_${index}`);
  const keys = ["PANEL-1", "PANEL-2", "PANEL-3", "PANEL-4", "PANEL-5"];
  expect(await marks(family, keys)).toEqual({});
  const calls = (await Bun.file(recorded).text()).trim().split("\n");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.startsWith("activity list")).toBe(true);
});
test("filtering by task key finds the same events as --task, whatever the key's case (ZOC-94)", async () => {
  const session = "ses_parity";
  command(session, ["project", "create", "PARITY"]);
  command(session, ["task", "create", "PARITY", "--title", "Parity subject"]);
  command(session, ["task", "create", "PARITY", "--title", "Parity neighbour"]);
  command(session, ["task", "edit", "PARITY-1", "--title", "Parity subject edited"]);
  command(session, ["task", "move", "PARITY-1", "Done"]);
  command(session, ["task", "comment", "create", "PARITY-1", "--text", "Parity comment"]);
  command(session, ["task", "claim", "PARITY-1", "--lease", "1h"]);
  command(session, ["task", "heartbeat", "PARITY-1"]);
  command(session, ["task", "release", "PARITY-1"]);
  command(session, ["task", "archive", "PARITY-1"]);
  command(session, ["task", "unarchive", "PARITY-1"]);
  command(session, ["task", "edit", "PARITY-2", "--title", "Parity neighbour edited"]);
  const byTask = command(session, ["activity", "list", "--task", "parity-1"]) as Array<{
    id: string;
    action: string;
    created_at: number;
  }>;
  const window = command(session, [
    "activity",
    "list",
    "--since",
    String(Date.now() - ACTIVITY_MARK_TTL_MS),
  ]) as Array<{ id: string; task_key: string | null }>;
  expect(window.filter((row) => row.task_key === "PARITY-1").map((row) => row.id)).toEqual(
    byTask.map((row) => row.id),
  );
  expect(new Set(byTask.map((row) => row.action))).toEqual(
    new Set([
      "create",
      "edit",
      "move",
      "comment_create",
      "claim",
      "claim_heartbeat",
      "claim_release",
      "archive",
      "unarchive",
    ]),
  );
  const newest = Math.max(...byTask.map((row) => row.created_at));
  expect(await marks([session], ["parity-1"])).toEqual({ "parity-1": newest });
  expect(await marks([session], ["PARITY-1"])).toEqual({ "PARITY-1": newest });
});
function runningContext(input: {
  busy?: boolean;
  tabs?: boolean;
  status?: string;
  permissions?: number;
  forms?: number;
}) {
  return {
    ui: {
      tabs: {
        enabled: () => input.tabs ?? true,
        list: () => (input.busy === undefined ? [] : [{ sessionID: "ses_root", busy: input.busy }]),
      },
    },
    data: {
      session: {
        status: () => input.status ?? "idle",
        permission: { list: () => Array(input.permissions ?? 0) },
        form: { list: () => Array(input.forms ?? 0) },
      },
    },
  } as unknown as Context;
}
test("animation follows the host tab independently from task attribution", () => {
  expect(sessionRunning(runningContext({ busy: true }), "ses_root")).toBe(true);
  expect(sessionRunning(runningContext({ busy: false, status: "running" }), "ses_root")).toBe(
    false,
  );
  expect(sessionRunning(runningContext({ tabs: false, status: "running" }), "ses_root")).toBe(true);
  expect(
    sessionRunning(runningContext({ tabs: false, status: "running", permissions: 1 }), "ses_root"),
  ).toBe(false);
  expect(
    sessionRunning(runningContext({ tabs: false, status: "running", forms: 1 }), "ses_root"),
  ).toBe(false);
});

test("native OpenCode thread activity marks root and child tasks without an identity plugin", async () => {
  const create = (id: string, title: string, overrides: Record<string, string> = {}) => {
    const result = Bun.spawnSync(
      [process.execPath, cli, "task", "create", "PANEL", "--title", title, "--json"],
      {
        env: {
          ...TEST_ENVIRONMENT,
          ZINN_DIR: store,
          OPENCODE: "1",
          OPENCODE_SESSION_ID: id,
          ...overrides,
        },
      },
    );
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return JSON.parse(result.stdout.toString()).key as string;
  };
  const root = create("ses_native_root", "Native root activity");
  const child = create("ses_native_child", "Native child activity");
  const override = create("ses_native_other", "Explicit identity wins", {
    ZINN_SESSION_ID: "ses_explicit_root",
    ZINN_THREAD_ID: "ses_explicit_child",
  });
  const family = ["ses_native_root", "ses_native_child"];
  expect(await marks(family, [root, child, "PANEL-2"])).toEqual({
    [root]: expect.any(Number),
    [child]: expect.any(Number),
  });
  expect(await marks(["ses_native_other"], [override])).toEqual({});
  expect(await marks(["ses_explicit_root"], [override])).toEqual({
    [override]: expect.any(Number),
  });
  expect(await marks(["ses_explicit_child"], [override])).toEqual({
    [override]: expect.any(Number),
  });
});

test("a round reads the mark window without task, session, thread or limit filters", async () => {
  const recorded = join(directory, "probe-args.jsonl");
  writeFileSync(
    executable,
    `#!${process.execPath}
import {appendFileSync} from "node:fs";
const args=process.argv.slice(2);
appendFileSync(${JSON.stringify(recorded)}, JSON.stringify(args)+"\\n");
console.log(JSON.stringify([{task_key:"PANEL-1",actor_thread_id:"ses_native",actor_session_id:"ses_different",created_at:Date.now()}]));
`,
  );
  const before = Date.now();
  expect(await marks(["ses_native"], ["PANEL-1"])).toEqual({ "PANEL-1": expect.any(Number) });
  const after = Date.now();
  const calls = (await Bun.file(recorded).text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Array<string>);
  expect(calls).toHaveLength(1);
  const args = calls[0]!;
  expect(args.slice(0, 2)).toEqual(["activity", "list"]);
  expect(args).toContain("--json");
  const since = Number(args[args.indexOf("--since") + 1]);
  expect(since).toBeGreaterThanOrEqual(before - ACTIVITY_MARK_TTL_MS);
  expect(since).toBeLessThanOrEqual(after - ACTIVITY_MARK_TTL_MS);
  for (const filter of ["--task", "--session", "--thread", "--limit"]) {
    expect(args).not.toContain(filter);
  }
});

test("the read returns each key's newest activity time", async () => {
  const record = (createdAt: number) =>
    `#!/bin/sh\nprintf '%s' ${quote(JSON.stringify([{ task_key: "PANEL-1", actor_session_id: "ses_root", created_at: createdAt }]))}\n`;
  const recent = Date.now() - 5 * 60_000;
  const stale = Date.now() - 15 * 60_000;
  writeFileSync(executable, record(recent));
  expect(await marks(["ses_root"], ["PANEL-1"])).toEqual({ "PANEL-1": recent });
  writeFileSync(executable, record(stale));
  expect(await marks(["ses_root"], ["PANEL-1"])).toEqual({ "PANEL-1": stale });
  expect(isRecentActivity(recent)).toBe(true);
  expect(isRecentActivity(stale)).toBe(false);
});

test("the newer of session and thread activity supplies the activity time", async () => {
  const stale = Date.now() - 15 * 60_000;
  const recent = Date.now() - 5 * 60_000;
  const rows = [
    { task_key: "PANEL-1", actor_thread_id: "ses_root", created_at: recent },
    { task_key: "PANEL-1", actor_session_id: "ses_root", created_at: stale },
  ];
  writeFileSync(executable, `#!/bin/sh\nprintf '%s' ${quote(JSON.stringify(rows))}\n`);
  expect(await marks(["ses_root"], ["PANEL-1"])).toEqual({ "PANEL-1": recent });
});

test("the family's newest activity time wins across sessions", async () => {
  const older = Date.now() - 20 * 60_000;
  const newer = Date.now() - 4 * 60_000;
  const rows = [
    { task_key: "PANEL-1", actor_session_id: "ses_older", created_at: older },
    { task_key: "PANEL-1", actor_session_id: "ses_newer", created_at: newer },
    { task_key: "PANEL-2", actor_session_id: "ses_older", created_at: older },
  ];
  writeFileSync(executable, `#!/bin/sh\nprintf '%s' ${quote(JSON.stringify(rows))}\n`);
  expect(await marks(["ses_older", "ses_newer"], ["PANEL-1", "PANEL-2"])).toEqual({
    "PANEL-1": newer,
    "PANEL-2": older,
  });
});

test("the mark window includes activity exactly at the threshold", () => {
  const now = 1_800_000_000_000;
  expect(isRecentActivity(now, now)).toBe(true);
  expect(isRecentActivity(now - ACTIVITY_MARK_TTL_MS, now)).toBe(true);
  expect(isRecentActivity(now - ACTIVITY_MARK_TTL_MS - 1, now)).toBe(false);
  expect(isRecentActivity(null, now)).toBe(false);
});

test("the probe gate needs a forced read, a zinn command or the recheck window", () => {
  const quiet = { force: false, zinnCommands: 2, lastProbeZinn: 2, msSinceProbe: 0 };
  expect(shouldProbe({ ...quiet, force: true })).toBe(true);
  expect(shouldProbe({ ...quiet, zinnCommands: 3 })).toBe(true);
  expect(shouldProbe({ ...quiet, msSinceProbe: PROBE_RECHECK_MS })).toBe(true);
  expect(shouldProbe({ ...quiet, msSinceProbe: PROBE_RECHECK_MS - 1 })).toBe(false);
  expect(shouldProbe(quiet)).toBe(false);
});

test("a deleted key is read from the task's delete activity", async () => {
  const record = {
    entity_type: "task",
    task_key: "PANEL-9",
    action: "delete",
    changes: { key: "PANEL-9" },
  };
  writeFileSync(executable, `#!/bin/sh\nprintf '%s' ${quote(JSON.stringify([record]))}\n`);
  expect(await readDeletedKey("PANEL-9")).toEqual({ ok: true, value: true });
  expect(await readDeletedKey("panel-9")).toEqual({ ok: true, value: true });
});
test("a key without a delete record is not reported deleted", async () => {
  writeFileSync(executable, `#!/bin/sh\nprintf '%s' '[]'\n`);
  expect(await readDeletedKey("PANEL-9")).toEqual({ ok: true, value: false });
  const other = {
    entity_type: "task",
    task_key: "PANEL-8",
    action: "delete",
    changes: { key: "PANEL-8" },
  };
  writeFileSync(executable, `#!/bin/sh\nprintf '%s' ${quote(JSON.stringify([other]))}\n`);
  expect(await readDeletedKey("PANEL-9")).toEqual({ ok: true, value: false });
});
test("a failed delete lookup is a failure, not a deleted verdict", async () => {
  writeFileSync(
    executable,
    '#!/bin/sh\nprintf \'%s\' \'{"error":{"code":"invalid_input"}}\' >&2\nexit 2\n',
  );
  for (const payload of ["failed", "invalid"]) {
    if (payload === "invalid") {
      writeFileSync(executable, `#!/bin/sh\nprintf '%s' 'not json'\n`);
    }
    const read = await readDeletedKey("PANEL-9");
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.error.length).toBeGreaterThan(0);
    }
  }
});
