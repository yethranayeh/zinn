import { expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { homeEnvironment, TEST_ENVIRONMENT } from "../../../scripts/test-isolation.ts";
import { actorDirectoryMigration } from "../../core/src/migrations/actor-directory";
import { errorDocumentSchema } from "../src/errors";
import { formatShortId } from "../src/presentation/activity-presentation";
import { resultSchemas } from "../src/result-schemas";
import { CLI_PATH, runProcessAsync, withIsolatedZinnDir, withTestDb } from "../test-helpers";

const MINUTE_MS = 60_000;
const SESSION_A = { AI_AGENT: "worker", ZINN_SESSION_ID: "session-a" };
const SESSION_B = { AI_AGENT: "worker", ZINN_SESSION_ID: "session-b" };

type Env = Record<string, string | undefined>;

function runIn(cwd: string, args: Array<string>, env: Env) {
  return runProcessAsync([process.execPath, CLI_PATH, ...args], {
    cwd,
    env: { ...TEST_ENVIRONMENT, ...env },
  });
}

/** A store with tasks APP-1 to APP-3 and OTHER-1, and a work folder outside it */
async function withWorkFolder(
  check: (context: {
    store: string;
    work: string;
    claim: (
      taskKey: string,
      identity: Env,
      options?: { cwd?: string; flags?: Array<string> },
    ) => ReturnType<typeof runIn>;
  }) => Promise<void>,
) {
  await withIsolatedZinnDir(async (root) => {
    const store = join(root, "store");
    const work = join(root, "work");
    mkdirSync(store);
    mkdirSync(join(work, "nested"), { recursive: true });
    const env = { ZINN_DIR: store };

    await runIn(work, ["project", "create", "APP"], env);
    await runIn(work, ["project", "create", "OTHER"], env);
    for (const key of ["APP", "APP", "APP", "OTHER"]) {
      await runIn(work, ["task", "create", key, "--title", "Item"], env);
    }

    await check({
      store,
      work,
      claim: async (taskKey, identity, { cwd = work, flags = [] } = {}) => {
        const args = ["task", "claim", taskKey, "--lease", "30m", ...flags];
        const result = await runIn(cwd, args, { ...env, ...identity });
        expect(result.code, result.stderr).toBe(0);
        return result;
      },
    });
  });
}

function lines(text: string) {
  return text.split("\n").filter((line) => line !== "");
}

function backdateClaims(store: string, milliseconds: number) {
  withTestDb(store, (db) =>
    db.run(
      "UPDATE task_claim SET claimed_at = claimed_at - ?1, renewed_at = renewed_at - ?1, worked_at = worked_at - ?1",
      [milliseconds],
    ),
  );
}

test("ZINN-720: task claim names another session's live claim from the same folder on stderr", async () => {
  await withWorkFolder(async ({ store, claim }) => {
    expect((await claim("APP-1", SESSION_A)).stderr).toBe("");
    backdateClaims(store, 4 * MINUTE_MS);

    const claimed = await claim("APP-2", SESSION_B);
    expect(lines(claimed.stdout)).toHaveLength(1);
    expect(claimed.stdout).toStartWith("APP-2 ");
    expect(claimed.stdout).not.toContain("APP-1");
    expect(lines(claimed.stderr)).toHaveLength(1);
    expect(claimed.stderr).toContain("APP-1");
    expect(claimed.stderr).toContain("4m");
    expect(claimed.stderr).not.toContain("APP-2");

    // Renewing the caller's own claim looks again
    expect((await claim("APP-2", SESSION_B)).stderr).toContain("APP-1");
  });
});

test("ZINN-720: with --json the line stays on stderr and stdout is the task alone", async () => {
  await withWorkFolder(async ({ claim }) => {
    await claim("OTHER-1", SESSION_A);

    const claimed = await claim("APP-1", SESSION_B, { flags: ["--json"] });
    expect(resultSchemas.TaskChange.parse(JSON.parse(claimed.stdout))).toMatchObject({
      key: "APP-1",
      changed: true,
    });
    expect(claimed.stdout).not.toContain("OTHER-1");
    expect(lines(claimed.stderr)).toHaveLength(1);
    expect(claimed.stderr).toContain("OTHER-1");
  });
});

test("ZINN-720: the caller's own, expired and other folders' claims print nothing", async () => {
  await withWorkFolder(async ({ store, work, claim }) => {
    const nested = join(work, "nested");
    await claim("APP-1", SESSION_A);

    expect((await claim("APP-2", SESSION_A)).stderr).toBe("");
    expect((await claim("APP-3", SESSION_B, { cwd: nested })).stderr).toBe("");
    // The claim made in the subfolder is not nearby from its parent either
    expect((await claim("APP-1", SESSION_A)).stderr).toBe("");

    backdateClaims(store, 60 * MINUTE_MS);
    expect((await claim("OTHER-1", SESSION_B)).stderr).toBe("");
  });
});

test("ZINN-720: several matches print one line with their count and the command that lists claims", async () => {
  await withWorkFolder(async ({ claim }) => {
    await claim("APP-1", SESSION_A);
    await claim("OTHER-1", SESSION_A);

    const { stderr } = await claim("APP-2", SESSION_B);
    expect(lines(stderr)).toHaveLength(1);
    expect(stderr).toContain("2");
    expect(stderr).toContain("zinn task list --all-projects --claimed");
    expect(stderr).not.toContain("APP-1");
  });
});

test("ZINN-720, ZINN-750: a nearby claim shows a person's name, and an agent's name and short session ID", async () => {
  await withWorkFolder(async ({ store, claim }) => {
    const identityFile = join(store, "alice.gitconfig");
    writeFileSync(identityFile, "[user]\n\tname = Alice\n");
    await claim("APP-1", { GIT_CONFIG_GLOBAL: identityFile });

    const { stderr } = await claim("APP-2", SESSION_B);
    expect(stderr).toContain("APP-1");
    expect(stderr).toContain("Alice");
    expect(stderr).not.toContain("another session");

    const seenByAlice = await claim("APP-1", { GIT_CONFIG_GLOBAL: identityFile });
    expect(seenByAlice.stderr).toContain("APP-2");
    expect(seenByAlice.stderr).toContain(`worker (agent) ${formatShortId("session-b")}`);
  });
});

test("ZINN-720: other claim commands and a refused claim print no nearby claim", async () => {
  await withWorkFolder(async ({ store, work, claim }) => {
    await claim("APP-1", SESSION_A);
    await claim("APP-2", SESSION_A);
    await claim("APP-3", SESSION_B);
    const env = { ZINN_DIR: store, ...SESSION_B };

    const refused = await runIn(work, ["task", "claim", "APP-1", "--lease", "30m"], env);
    expect(refused.code).toBe(1);
    expect(refused.stderr).not.toContain("APP-2");

    for (const command of [
      ["task", "heartbeat", "APP-3"],
      ["task", "move", "APP-3", "Doing"],
      ["task", "release", "APP-3"],
    ]) {
      const result = await runIn(work, command, env);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
    }
  });
});

test("ZINN-720: hints.nearbySessions [] turns the line off, and an unknown value stops the claim naming the file", async () => {
  await withWorkFolder(async ({ store, work, claim }) => {
    const settingsPath = join(store, "settings.json");
    const writeSetting = (nearbySessions: Array<string>) =>
      writeFileSync(settingsPath, JSON.stringify({ hints: { nearbySessions } }));
    await claim("APP-1", SESSION_A);

    writeSetting([]);
    expect((await claim("APP-2", SESSION_B)).stderr).toBe("");
    writeSetting(["folder"]);
    expect((await claim("APP-2", SESSION_B)).stderr).toContain("APP-1");

    writeSetting(["project"]);
    const refused = await runIn(work, ["task", "claim", "APP-3", "--lease", "30m", "--json"], {
      ZINN_DIR: store,
      ...SESSION_B,
    });
    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe("");
    expect(errorDocumentSchema.parse(JSON.parse(refused.stderr)).error).toMatchObject({
      code: "invalid_input",
      details: { reason: "invalid_settings", settingsPath },
    });
    const claimedTasks = withTestDb(store, (db) =>
      db.query("SELECT count(*) AS count FROM task_claim").get(),
    );
    expect(claimedTasks).toEqual({ count: 2 });
  });
});

/** A home and a repository whose settings files choose the store, for runs without ZINN_DIR */
async function withHome(
  check: (context: {
    home: string;
    repository: string;
    run: (args: Array<string>, identity: Env) => ReturnType<typeof runIn>;
  }) => Promise<void>,
) {
  await withIsolatedZinnDir(async (root) => {
    const home = join(realpathSync(root), "home");
    const repository = join(realpathSync(root), "repository");
    mkdirSync(join(home, ".zinn"), { recursive: true });
    mkdirSync(join(repository, ".git"), { recursive: true });

    await check({
      home,
      repository,
      run: (args, identity) =>
        runIn(repository, args, { ...identity, ...homeEnvironment(home), ZINN_DIR: undefined }),
    });
  });
}

test("ZINN-720: a list in zinn.local.json replaces the global one", async () => {
  await withHome(async ({ home, repository, run }) => {
    const writeSetting = (path: string, nearbySessions: Array<string>) =>
      writeFileSync(path, JSON.stringify({ hints: { nearbySessions } }));
    const globalPath = join(home, ".zinn", "settings.json");
    const localPath = join(repository, "zinn.local.json");
    await run(["project", "create", "APP"], {});
    await run(["task", "create", "APP", "--title", "One"], {});
    await run(["task", "create", "APP", "--title", "Two"], {});
    await run(["task", "claim", "APP-1", "--lease", "30m"], SESSION_A);
    const claimSecond = async () => {
      const result = await run(["task", "claim", "APP-2", "--lease", "30m"], SESSION_B);
      expect(result.code, result.stderr).toBe(0);
      return result.stderr;
    };

    writeSetting(globalPath, []);
    expect(await claimSecond()).toBe("");
    writeSetting(localPath, ["folder"]);
    expect(await claimSecond()).toContain("APP-1");
    writeSetting(globalPath, ["folder"]);
    writeSetting(localPath, []);
    expect(await claimSecond()).toBe("");
  });
});

test("ZINN-720: a database from before activity directories refuses the claim before looking for others", async () => {
  await withHome(async ({ home, run }) => {
    const store = join(home, ".zinn");
    await run(["project", "create", "APP"], {});
    await run(["task", "create", "APP", "--title", "One"], {});
    await run(["task", "create", "APP", "--title", "Two"], {});
    await run(["task", "claim", "APP-1", "--lease", "30m"], SESSION_A);
    withTestDb(store, (db) => {
      db.run("ALTER TABLE activity DROP COLUMN actor_directory");
      db.run(`PRAGMA user_version = ${actorDirectoryMigration.version - 1}`);
    });

    const refused = await run(["task", "claim", "APP-2", "--lease", "30m", "--json"], SESSION_B);
    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe("");
    expect(errorDocumentSchema.parse(JSON.parse(refused.stderr)).error).toMatchObject({
      code: "conflict",
      details: { reason: "older_database" },
    });
    expect(refused.stderr).not.toContain("APP-1");
  });
});
