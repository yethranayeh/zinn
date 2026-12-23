import type { Ctx } from "./types.ts";

import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import cliPackageJson from "../../../../packages/cli/package.json" with { type: "json" };
import inspectorPackageJson from "../package.json" with { type: "json" };
import { loadKeyMap, parseProjectKeys, parseTaskDetail, runZinn, zinnErrorReason } from "./data.ts";

const CLI_CLIENT = `zinn-cli/${cliPackageJson.version}`;
const INSPECTOR_CLIENT = `zinn-opencode:inspector/${inspectorPackageJson.version}`;
const directory = mkdtempSync(join(tmpdir(), "zinn-panel-data-"));
const store = join(directory, "store");
const cli = resolve(import.meta.dir, "../../../../packages/cli/index.ts");
const originalEnv = { ZINN_CLIENT: process.env["ZINN_CLIENT"], ZINN_DIR: process.env["ZINN_DIR"] };
const spawn = Bun.spawn;
const spawnEnvironments: Array<Record<string, string | undefined>> = [];
let restoreSpawn: (() => void) | undefined;

function setEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}
function lastSpawnEnvironment(): Record<string, string | undefined> {
  expect(spawnEnvironments.length).toBeGreaterThan(0);
  return spawnEnvironments.at(-1) ?? {};
}
async function whoamiClient(): Promise<string> {
  const result = await runZinn(["whoami", "--json"]);
  expect(result.ok).toBe(true);
  if (!result.ok) {
    return "";
  }
  const actor = JSON.parse(result.value) as { actor_client: string };
  return actor.actor_client;
}
beforeAll(() => {
  mkdirSync(store);
  const mock = spyOn(Bun, "spawn").mockImplementation(((
    cmd: Array<string>,
    options: Parameters<typeof Bun.spawn>[1],
  ) => {
    const runsZinn = cmd[0] === "zinn";
    if (runsZinn) {
      spawnEnvironments.push((options?.env ?? {}) as Record<string, string | undefined>);
    }
    if (runsZinn && process.env["ZINN_DATA_TEST_SLEEP"] === "1") {
      return spawn(["sleep", "5"], options);
    }
    return spawn(runsZinn ? [process.execPath, cli, ...cmd.slice(1)] : cmd, options);
  }) as typeof Bun.spawn);
  restoreSpawn = () => mock.mockRestore();
});
beforeEach(() => {
  spawnEnvironments.length = 0;
  setEnvironment("ZINN_DIR", store);
});
afterEach(() => {
  setEnvironment("ZINN_DIR", originalEnv.ZINN_DIR);
  setEnvironment("ZINN_CLIENT", originalEnv.ZINN_CLIENT);
  delete process.env["ZINN_DATA_TEST_MARKER"];
  delete process.env["ZINN_DATA_TEST_SLEEP"];
});
afterAll(() => {
  restoreSpawn?.();
  rmSync(directory, { recursive: true, force: true });
});
test("the inspector declares its client when nothing is inherited", async () => {
  setEnvironment("ZINN_CLIENT", undefined);
  expect((await runZinn(["whoami", "--json"])).ok).toBe(true);
  expect(lastSpawnEnvironment()["ZINN_CLIENT"]).toBe(INSPECTOR_CLIENT);
});
test("the inspector appends its client to an inherited declaration", async () => {
  setEnvironment("ZINN_CLIENT", "rex/0.9");
  expect((await runZinn(["whoami", "--json"])).ok).toBe(true);
  expect(lastSpawnEnvironment()["ZINN_CLIENT"]).toBe(`rex/0.9 ${INSPECTOR_CLIENT}`);
});
test("a whitespace-only declaration leaves only the inspector client", async () => {
  setEnvironment("ZINN_CLIENT", "  \t ");
  expect((await runZinn(["whoami", "--json"])).ok).toBe(true);
  expect(lastSpawnEnvironment()["ZINN_CLIENT"]).toBe(INSPECTOR_CLIENT);
});
test("an inherited declaration is trimmed and other environment variables pass through", async () => {
  setEnvironment("ZINN_CLIENT", "  rex/0.9  ");
  setEnvironment("ZINN_DATA_TEST_MARKER", "kept");
  expect((await runZinn(["whoami", "--json"])).ok).toBe(true);
  const environment = lastSpawnEnvironment();
  expect(environment["ZINN_CLIENT"]).toBe(`rex/0.9 ${INSPECTOR_CLIENT}`);
  expect(environment["ZINN_DATA_TEST_MARKER"]).toBe("kept");
});
test("whoami reports the CLI and inspector clients when nothing is inherited", async () => {
  setEnvironment("ZINN_CLIENT", undefined);
  expect(await whoamiClient()).toBe(`${CLI_CLIENT} ${INSPECTOR_CLIENT}`);
});
test("a read that passes its timeout fails instead of hanging", async () => {
  setEnvironment("ZINN_DATA_TEST_SLEEP", "1");
  const started = Date.now();
  const result = await runZinn(["task", "list", "--json"], 100);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error).toContain("timed out");
  }
  expect(Date.now() - started).toBeLessThan(2_000);
});
test("whoami reports an inherited declaration before the inspector client", async () => {
  setEnvironment("ZINN_CLIENT", "rex/0.9");
  expect(await whoamiClient()).toBe(`${CLI_CLIENT} rex/0.9 ${INSPECTOR_CLIENT}`);
});
test("the error reason is read from the CLI envelope", () => {
  const envelope = JSON.stringify({
    error: {
      code: "conflict",
      details: {
        entity: "task",
        key: "APP-1",
        reason: "claimed",
        claimExpiresAt: 1_795_296_216_313,
      },
      message: "APP-1 is claimed by opencode (session ses_a)",
    },
  });
  expect(zinnErrorReason(envelope)).toBe("claimed");
});
test("a plain failure carries no reason", () => {
  expect(
    zinnErrorReason(
      JSON.stringify({ error: { code: "not_found", message: "APP-1 was not found" } }),
    ),
  ).toBeUndefined();
  expect(zinnErrorReason("not json")).toBeUndefined();
  expect(zinnErrorReason("")).toBeUndefined();
});
test("a refused heartbeat carries its reason on the result", async () => {
  expect((await runZinn(["project", "create", "ERR"])).ok).toBe(true);
  expect((await runZinn(["task", "create", "ERR", "--title", "No claim"])).ok).toBe(true);
  const result = await runZinn(["task", "heartbeat", "ERR-1", "--json"]);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.code).toBe("conflict");
    expect(result.reason).toBe("not_claimed");
  }
});

test("a refused expected edit carries its changed fields", async () => {
  expect((await runZinn(["project", "create", "STALE"])).ok).toBe(true);
  expect((await runZinn(["task", "create", "STALE", "--title", "Before"])).ok).toBe(true);
  expect((await runZinn(["task", "edit", "STALE-1", "--title", "Current"])).ok).toBe(true);
  const result = await runZinn([
    "task",
    "edit",
    "STALE-1",
    "--title=After",
    "--expect-title=Before",
    "--json",
  ]);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.code).toBe("conflict");
    expect(result.reason).toBe("value_changed");
    expect(result.changedFields).toEqual(["title"]);
  }
});

test("a board read retries while the plugin RPC is still starting", async () => {
  const unavailable = { type: "rpc.unavailable", message: "RPC is unavailable: zinn.snapshot" };
  const snapshot = { tasks: [], active: [], total: 0, columns: [], readAt: 1, error: "" };
  let calls = 0;
  const ctx = {
    location: { directory: "/app" },
    data: {
      session: { get: () => undefined },
      location: { default: () => ({ directory: "/app" }) },
    },
    client: {
      rpc: () => ({
        snapshot: async () => {
          calls += 1;
          if (calls === 1) {
            throw unavailable;
          }
          return snapshot;
        },
      }),
    },
  } as unknown as Ctx;

  const result = await loadKeyMap(ctx, "ses_a");

  expect(calls).toBe(2);
  expect(result.map?.size).toBe(0);
  expect(result.readAt).toBe(1);
  expect(result.error).toBe("");
});

test("project list keys are upper-cased and malformed input is skipped", () => {
  const keys = parseProjectKeys(
    JSON.stringify([
      {
        id: "p1",
        key: "DEMO",
        name: "Demo",
        description: null,
        taskCounts: { active: 0, archived: 0 },
      },
      { id: "p2", key: "zinn", name: "Zinn" },
      { id: "p3", key: 42 },
      { key: "" },
      null,
      "nope",
    ]),
  );
  expect([...keys].sort()).toEqual(["DEMO", "ZINN"]);
  expect(parseProjectKeys("not json").size).toBe(0);
  expect(parseProjectKeys(JSON.stringify({ key: "DEMO" })).size).toBe(0);
});

test("task detail reads an empty stored priority as none and keeps each relation's column", () => {
  const parsed = parseTaskDetail(
    JSON.stringify({
      key: "APP-1",
      title: "Detail",
      priority: "",
      relations: [
        {
          type: "related",
          direction: null,
          task: { key: "APP-2", title: "Other", status: "Archived", column: "Done" },
        },
      ],
      comments: [{ key: "APP-1#1", text: "Hello", created_at: 1 }],
    }),
  );
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) {
    return;
  }
  expect(parsed.value.priority).toBeNull();
  expect(parsed.value.relations[0]).toMatchObject({
    direction: null,
    task: { column: "Done", columnCategory: null, status: "Archived" },
  });
  expect(parsed.value.comments.map((comment) => comment.key)).toEqual(["APP-1#1"]);
});

test("task detail keeps the column category for the task and its relations", () => {
  const parsed = parseTaskDetail(
    JSON.stringify({
      key: "APP-1",
      title: "Detail",
      column: "Shipped",
      column_category: "done",
      relations: [
        {
          type: "related",
          direction: null,
          task: {
            key: "APP-2",
            title: "Other",
            status: "Active",
            column: "Doing",
            column_category: "in_progress",
          },
        },
      ],
    }),
  );
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) {
    return;
  }
  expect(parsed.value.columnCategory).toBe("done");
  expect(parsed.value.relations[0]?.task.columnCategory).toBe("in_progress");
});
