import { expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { homeEnvironment, TEST_ENVIRONMENT } from "../../../scripts/test-isolation.ts";
import { errorDocumentSchema } from "../src/errors";
import { formatShortId } from "../src/presentation/activity-presentation";
import { CLI_PATH, runProcessAsync, withIsolatedZinnDir, withTestDb } from "../test-helpers";

const HOUR_MS = 3_600_000;
const HOLDER_SESSION = "holder-session-1";
const HOLDER = { AI_AGENT: "codex", ZINN_SESSION_ID: HOLDER_SESSION };
const CALLER = { AI_AGENT: "worker", ZINN_SESSION_ID: "caller-session-1" };

type Env = Record<string, string | undefined>;
type Run = (args: Array<string>, identity?: Env) => ReturnType<typeof runProcessAsync>;

/** A store with tasks APP-1 to APP-3. Commands must succeed and run as the caller unless told otherwise. */
async function withTasks(check: (context: { store: string; run: Run }) => Promise<void>) {
  await withIsolatedZinnDir(async (store) => {
    const run: Run = async (args, identity = CALLER) => {
      const result = await runProcessAsync([process.execPath, CLI_PATH, ...args], {
        cwd: store,
        env: { ...TEST_ENVIRONMENT, ZINN_DIR: store, ...identity },
      });
      expect(result.code, result.stderr).toBe(0);
      return result;
    };
    await run(["project", "create", "APP"]);
    for (const title of ["One", "Two", "Three"]) {
      await run(["task", "create", "APP", "--title", title]);
    }
    await check({ store, run });
  });
}

function claim(run: Run, taskKey: string, identity: Env = HOLDER) {
  return run(["task", "claim", taskKey, "--lease", "2h"], identity);
}

function lines(text: string) {
  return text.split("\n").filter((line) => line !== "");
}

function expectHolderLine(line: string | undefined, taskKey: string) {
  expect(line).toContain(taskKey);
  expect(line).toContain(`codex (agent) ${formatShortId(HOLDER_SESSION)}`);
  expect(line).toContain("1h 59m left");
}

function writeSettings(store: string, claimedTasks: unknown) {
  writeFileSync(join(store, "settings.json"), JSON.stringify({ hints: { claimedTasks } }));
}

for (const [name, command] of [
  ["review", (keys: Array<string>) => ["task", "move", ...keys, "Review"]],
  ["done", (keys: Array<string>) => ["task", "move", ...keys, "Done"]],
  ["cancelled", (keys: Array<string>) => ["task", "move", ...keys, "Cancelled"]],
  ["archive", (keys: Array<string>) => ["task", "archive", ...keys]],
] as const) {
  test(`ZINN-750: ${name} prints one line per claim released from someone else`, async () => {
    await withTasks(async ({ run }) => {
      await claim(run, "APP-1");
      await claim(run, "APP-2", CALLER);
      await claim(run, "APP-3");

      const released = await run(command(["APP-1", "APP-2", "APP-3"]));
      expect(lines(released.stdout)).toHaveLength(3);
      const notes = lines(released.stderr);
      expect(notes).toHaveLength(2);
      expectHolderLine(notes[0], "APP-1");
      expectHolderLine(notes[1], "APP-3");

      // Repeating it changes nothing, so only the unchanged notes remain
      const repeated = await run(command(["APP-1", "APP-2", "APP-3"]));
      expect(lines(repeated.stderr)).toHaveLength(3);
      expect(repeated.stderr).not.toContain("codex");
    });
  });
}

test("ZINN-750: the released claims follow the notes about unchanged tasks", async () => {
  await withTasks(async ({ run }) => {
    await run(["task", "move", "APP-2", "Review"]);
    await claim(run, "APP-1");
    const notes = lines((await run(["task", "move", "APP-1", "APP-2", "Review"])).stderr);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("APP-2");
    expectHolderLine(notes[1], "APP-1");
  });
});

test("ZINN-750: comment create, edit and delete name the holder and keep the claim", async () => {
  await withTasks(async ({ run }) => {
    await claim(run, "APP-1");

    for (const args of [
      ["create", "APP-1", "--text", "First"],
      ["edit", "APP-1#1", "--text", "Second"],
      ["delete", "APP-1#1", "--yes"],
    ]) {
      const result = await run(["task", "comment", ...args]);
      const notes = lines(result.stderr);
      expect(notes).toHaveLength(1);
      expectHolderLine(notes[0], "APP-1");
      expect(lines(result.stdout)).toHaveLength(1);
      expect(result.stdout).not.toContain("codex");
    }

    const viewed = JSON.parse((await run(["task", "view", "APP-1", "--json"])).stdout);
    expect(viewed.claim).toMatchObject({ state: "live", actor_session_id: HOLDER_SESSION });
  });
});

test("ZINN-750: the holder's writes, unchanged comments and expired claims print no line", async () => {
  await withTasks(async ({ store, run }) => {
    await claim(run, "APP-1");
    await claim(run, "APP-2");
    await claim(run, "APP-3");
    const comment = (args: Array<string>, identity?: Env) =>
      run(["task", "comment", ...args], identity);

    expect((await comment(["create", "APP-1", "--text", "Mine"], HOLDER)).stderr).toBe("");
    expect((await comment(["edit", "APP-1#1", "--text", "Still"], HOLDER)).stderr).toBe("");
    expect((await comment(["edit", "APP-1#1", "--text", "Still"])).stderr).not.toContain("codex");
    expect((await comment(["delete", "APP-1#1", "--yes"], HOLDER)).stderr).toBe("");
    expect((await run(["task", "move", "APP-1", "Review"], HOLDER)).stderr).toBe("");

    withTestDb(store, (db) =>
      db.run("UPDATE task_claim SET renewed_at = renewed_at - ?", [2 * HOUR_MS]),
    );
    expect((await comment(["create", "APP-2", "--text", "Late"])).stderr).toBe("");
    expect((await run(["task", "move", "APP-2", "Done"])).stderr).toBe("");
    expect((await run(["task", "archive", "APP-3"])).stderr).toBe("");
  });
});

test("ZINN-750: a person's claim is named without another session, and people see the line too", async () => {
  await withTasks(async ({ store, run }) => {
    const identityFile = join(store, "alex.gitconfig");
    writeFileSync(identityFile, "[user]\n\tname = Alex\n");
    const alex = { GIT_CONFIG_GLOBAL: identityFile };
    await claim(run, "APP-1", alex);
    await claim(run, "APP-2");

    for (const args of [
      ["task", "comment", "create", "APP-1", "--text", "Note"],
      ["task", "move", "APP-1", "Review"],
    ]) {
      const { stderr } = await run(args);
      expect(stderr).toContain("by Alex (human) (");
      expect(stderr).not.toContain("session");
    }

    const seenByAlex = await run(["task", "comment", "create", "APP-2", "--text", "Note"], alex);
    expectHolderLine(lines(seenByAlex.stderr)[0], "APP-2");
  });
});

test("ZINN-750: claimedTasks false turns the lines off and changes nothing on stdout or in JSON", async () => {
  const writes = [
    ["task", "comment", "create", "APP-1", "--text", "First"],
    ["task", "comment", "edit", "APP-1#1", "--text", "Second"],
    ["task", "comment", "delete", "APP-1#1", "--yes"],
    ["task", "move", "APP-1", "APP-2", "Review"],
    ["task", "archive", "APP-3"],
  ];
  /** IDs and times differ between stores */
  const withoutRunValues = (stdout: string) =>
    stdout.replace(/"[0-9a-f]{8}-[0-9a-f-]{27}"/g, '"id"').replace(/\b\d{13}\b/g, "time");

  const runWrites = async (claimedTasks: boolean, flags: Array<string>) => {
    const outputs: Array<string> = [];
    await withTasks(async ({ store, run }) => {
      writeSettings(store, claimedTasks);
      await claim(run, "APP-1");
      await claim(run, "APP-3");
      for (const args of writes) {
        const result = await run([...args, ...flags]);
        expect(lines(result.stderr)).toHaveLength(claimedTasks ? 1 : 0);
        outputs.push(withoutRunValues(result.stdout));
      }
    });
    return outputs;
  };

  for (const flags of [[], ["--json"]]) {
    const [on, off] = await Promise.all([runWrites(true, flags), runWrites(false, flags)]);
    expect(on).toEqual(off);
    expect(on.join("\n")).not.toMatch(/releasedClaim|othersClaim/);
  }
});

function relate(source: string, target: string, type: string) {
  return ["task", "relation", "create", source, target, "--type", type, "--yes"];
}

test("ZINN-753: a new blocker and a duplicate name the holder of the source task, also when they replace a link", async () => {
  await withTasks(async ({ run }) => {
    await claim(run, "APP-1");
    const notes: Array<string> = [];

    for (const args of [
      relate("APP-1", "APP-2", "dependency"),
      relate("APP-1", "APP-2", "duplicate"),
      relate("APP-1", "APP-2", "dependency"),
      relate("APP-1", "APP-3", "duplicate"),
    ]) {
      const result = await run(args);
      expect(lines(result.stdout)).toHaveLength(1);
      expect(result.stdout).not.toContain("codex");
      expect(lines(result.stderr)).toHaveLength(1);
      expectHolderLine(lines(result.stderr)[0], "APP-1");
      notes.push(result.stderr);
    }
    // The two links are told apart
    expect(notes[0]).not.toBe(notes[1]);
  });
});

test("ZINN-753: a person's claim on the source task shows their name without a session", async () => {
  await withTasks(async ({ store, run }) => {
    const identityFile = join(store, "alex.gitconfig");
    writeFileSync(identityFile, "[user]\n\tname = Alex\n");
    await claim(run, "APP-1", { GIT_CONFIG_GLOBAL: identityFile });

    for (const type of ["dependency", "duplicate"]) {
      const { stderr } = await run(relate("APP-1", "APP-2", type));
      expect(stderr).toContain("by Alex (human) (");
      expect(stderr).not.toContain("session");
    }
  });
});

test("ZINN-753: other links, removed links and claims that do not count print no line", async () => {
  await withTasks(async ({ store, run }) => {
    await claim(run, "APP-1");
    const expectSilent = async (args: Array<string>, identity?: Env) => {
      expect((await run(args, identity)).stderr, args.join(" ")).toBe("");
    };

    for (const type of ["dependency", "duplicate"]) {
      await expectSilent(relate("APP-1", "APP-2", type), HOLDER);
      // Replaces a link whose source is held with one whose source is not
      await expectSilent(relate("APP-2", "APP-1", type));
    }
    await expectSilent(relate("APP-1", "APP-2", "subtask"));
    await expectSilent(relate("APP-1", "APP-2", "related"));

    await run(relate("APP-1", "APP-2", "dependency"));
    await expectSilent(["task", "relation", "delete", "APP-1", "APP-2", "--type", "dependency"]);

    withTestDb(store, (db) => {
      db.query("UPDATE task_claim SET renewed_at = renewed_at - $age").run({ $age: 3 * HOUR_MS });
    });
    await expectSilent(relate("APP-1", "APP-2", "dependency"));
    await expectSilent(relate("APP-1", "APP-2", "duplicate"));
  });
});

test("ZINN-753: a blocker prints the line unless it is closed or archived, and a duplicate always does", async () => {
  await withTasks(async ({ run }) => {
    await claim(run, "APP-1");

    for (const [close, notesForBlocker] of [
      [["task", "move", "APP-2", "Review"], 1],
      [["task", "move", "APP-2", "Done"], 0],
      [["task", "move", "APP-2", "Cancelled"], 0],
      [["task", "archive", "APP-2"], 0],
    ] as const) {
      await run([...close]);
      const blocked = await run(relate("APP-1", "APP-2", "dependency"));
      expect(lines(blocked.stderr), close.join(" ")).toHaveLength(notesForBlocker);
      const duplicate = await run(relate("APP-1", "APP-2", "duplicate"));
      expectHolderLine(lines(duplicate.stderr)[0], "APP-1");
    }
  });
});

test("ZINN-753: claimedTasks false turns the lines off and changes nothing on stdout or in JSON", async () => {
  await withTasks(async ({ store, run }) => {
    await claim(run, "APP-1");

    for (const type of ["dependency", "duplicate"]) {
      for (const flags of [[], ["--json"]]) {
        const outputs: Array<string> = [];
        for (const claimedTasks of [true, false]) {
          writeSettings(store, claimedTasks);
          const result = await run([...relate("APP-1", "APP-2", type), ...flags]);
          expect(lines(result.stderr)).toHaveLength(claimedTasks ? 1 : 0);
          // Each creation gets its own ID
          outputs.push(result.stdout.replace(/"id": ?"[^"]+"/, '"id"'));
          await run(["task", "relation", "delete", "APP-1", "APP-2", "--type", type]);
        }
        expect(outputs[0]).toBe(outputs[1]!);
        expect(outputs[0]).not.toContain("othersClaim");
      }
    }
  });
});

test("ZINN-750: a value that is not true or false stops the write with an error naming the file", async () => {
  await withTasks(async ({ store, run }) => {
    await claim(run, "APP-1");
    writeSettings(store, "no");
    const refused = await runProcessAsync(
      [process.execPath, CLI_PATH, "task", "move", "APP-1", "Review", "--json"],
      { cwd: store, env: { ...TEST_ENVIRONMENT, ZINN_DIR: store, ...CALLER } },
    );
    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe("");
    expect(errorDocumentSchema.parse(JSON.parse(refused.stderr)).error).toMatchObject({
      code: "invalid_input",
      details: { reason: "invalid_settings", settingsPath: join(store, "settings.json") },
    });
    const claims = withTestDb(store, (db) =>
      db.query("SELECT count(*) AS count FROM task_claim").get(),
    );
    expect(claims).toEqual({ count: 1 });
  });
});

test("ZINN-750: claimedTasks in zinn.local.json overrides the global value", async () => {
  await withIsolatedZinnDir(async (root) => {
    const home = join(realpathSync(root), "home");
    const repository = join(realpathSync(root), "repository");
    mkdirSync(join(home, ".zinn"), { recursive: true });
    mkdirSync(join(repository, ".git"), { recursive: true });
    const run = async (args: Array<string>, identity: Env) => {
      const result = await runProcessAsync([process.execPath, CLI_PATH, ...args], {
        cwd: repository,
        env: { ...TEST_ENVIRONMENT, ...identity, ...homeEnvironment(home), ZINN_DIR: undefined },
      });
      expect(result.code, result.stderr).toBe(0);
      return result.stderr;
    };
    await run(["project", "create", "APP"], CALLER);
    await run(["task", "create", "APP", "--title", "One"], CALLER);
    await run(["task", "claim", "APP-1", "--lease", "2h"], HOLDER);
    const commentAsCaller = () =>
      run(["task", "comment", "create", "APP-1", "--text", "Note"], CALLER);

    writeFileSync(
      join(home, ".zinn", "settings.json"),
      JSON.stringify({ hints: { claimedTasks: false } }),
    );
    expect(await commentAsCaller()).toBe("");
    writeFileSync(
      join(repository, "zinn.local.json"),
      JSON.stringify({ hints: { claimedTasks: true } }),
    );
    expect(await commentAsCaller()).toContain("APP-1");
  });
});
