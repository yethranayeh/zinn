import type { PresentedActor } from "../src/result-schemas";

import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

import { MIGRATIONS } from "../../core/src/migrations/registry";
import { upgradeSchema } from "../../core/src/migrations/runner";
import { seedBaseline } from "../../core/src/migrations/testing";
import { openDatabase } from "../../core/src/sqlite/bun";
import { runZinn, runZinnAs, withIsolatedZinnDir, withTestDb } from "../test-helpers";

const AGENT = { AI_AGENT: "setup-agent" };
const OS_USER = { USER: userInfo().username, LOGNAME: userInfo().username };

/** Env for a person whose git reads only this configuration and logs each of its runs. */
function personWithGit(directory: string, config: string) {
  const configPath = join(directory, "gitconfig");
  const tracePath = join(directory, "git-trace");
  writeFileSync(configPath, config);
  return {
    env: { ...OS_USER, GIT_CONFIG_GLOBAL: configPath, GIT_TRACE: tracePath },
    gitRuns: () =>
      existsSync(tracePath)
        ? readFileSync(tracePath, "utf8")
            .split("\n")
            .filter((line) => line.includes("trace: built-in: git"))
        : [],
  };
}

/** Env for a person on a machine without git. */
function personWithoutGit(directory: string) {
  const emptyFolder = join(directory, "no-programs");
  mkdirSync(emptyFolder);
  return { ...OS_USER, PATH: emptyFolder };
}

const GIT_PERSON = "[user]\n\tname = Git Person\n\temail = git@example.com\n";

function createOlderDatabase(store: string) {
  mkdirSync(join(store, "data"), { recursive: true });
  const db = openDatabase(join(store, "data", "zinn.sqlite"));
  try {
    seedBaseline(db);
    upgradeSchema(db, MIGRATIONS.slice(0, -1));
  } finally {
    db.close();
  }
}

function recordedActors(store: string, action: string) {
  return withTestDb(store, (db) =>
    db
      .query<{ actor_name: string; actor_email: string | null; actor_source: string }, [string]>(
        "SELECT actor_name, actor_email, actor_source FROM activity WHERE action = ? AND actor_source IS NOT NULL",
      )
      .all(action),
  );
}

/** Arguments for every command that only reads. The store must hold activity after the given event. */
function readArguments(eventId: string): Record<string, Array<string>> {
  return {
    "project list": [],
    "project view": ["APP"],
    "project column list": ["APP"],
    "task list": ["APP"],
    "task search": ["First", "APP"],
    "task next": ["APP"],
    "task view": ["APP-1"],
    "task blame": ["APP-1"],
    "task relation list": ["APP-1"],
    "task comment list": ["APP-1"],
    "task comment view": ["APP-1#1"],
    "label list": [],
    "label view": ["bug"],
    "activity list": [],
    "activity wait": ["--starting-after", eventId],
    "activity view": [eventId],
  };
}

test("ZINN-745: no command that only reads starts git, for a person on a current database", async () => {
  await withIsolatedZinnDir(async (store) => {
    for (const args of [
      ["project", "create", "APP"],
      ["label", "create", "bug", "--color", "red"],
      ["task", "create", "APP", "--title", "First"],
      ["task", "comment", "create", "APP-1", "--text", "Note"],
    ]) {
      const created = await runZinnAs(args, store, AGENT);
      expect(created.code, created.stderr).toBe(0);
    }
    const events = JSON.parse((await runZinn(["activity", "list", "--json"], store)).stdout);
    const commands = readArguments(events.at(-1).id);
    const manifest = JSON.parse((await runZinn(["capabilities", "--json"], store)).stdout) as {
      commands: Array<{ path: Array<string>; effects: { domain: string } }>;
    };
    const readCommands = manifest.commands
      .filter(({ effects }) => effects.domain === "read")
      .map(({ path }) => path.join(" "));
    expect(Object.keys(commands).sort()).toEqual(readCommands.sort());

    const person = personWithGit(store, GIT_PERSON);
    for (const [command, args] of Object.entries(commands)) {
      const result = await runZinnAs([...command.split(" "), ...args], store, person.env);
      expect(result.code, `${command}: ${result.stderr}`).toBe(0);
      expect(person.gitRuns(), command).toEqual([]);
    }

    const written = await runZinnAs(["task", "move", "APP-1", "TODO"], store, person.env);
    expect(written.code, written.stderr).toBe(0);
    expect(person.gitRuns()).toHaveLength(1);
    expect(recordedActors(store, "move")).toEqual([
      { actor_name: "Git Person", actor_email: "git@example.com", actor_source: "git-config" },
    ]);
  });
});

test("ZINN-745: a read that upgrades the database records the person, with one git run", async () => {
  await withIsolatedZinnDir(async (store) => {
    createOlderDatabase(store);
    const person = personWithGit(store, GIT_PERSON);

    const opened = await runZinnAs(["task", "list", "APP"], store, person.env);
    expect(opened.code, opened.stderr).toBe(0);
    expect(recordedActors(store, "upgrade")).toEqual([
      { actor_name: "Git Person", actor_email: "git@example.com", actor_source: "git-config" },
    ]);
    expect(person.gitRuns()).toHaveLength(1);
  });
});

test("ZINN-745: readers that arrive together on an older database record one upgrade", async () => {
  await withIsolatedZinnDir(async (store) => {
    createOlderDatabase(store);
    const person = personWithGit(store, GIT_PERSON);

    const readers = await Promise.all(
      Array.from({ length: 6 }, () => runZinnAs(["task", "list", "APP"], store, person.env)),
    );
    for (const reader of readers) {
      expect(reader.code, reader.stderr).toBe(0);
    }
    expect(recordedActors(store, "upgrade")).toHaveLength(1);
  });
});

test("ZINN-745: without git, reads, writes and upgrades work and record the system username", async () => {
  await withIsolatedZinnDir(async (store) => {
    createOlderDatabase(store);
    const env = personWithoutGit(store);
    const systemUser = {
      actor_name: userInfo().username,
      actor_email: null,
      actor_source: "os-user",
    };

    const read = await runZinnAs(["task", "list", "APP"], store, env);
    expect(read.code, read.stderr).toBe(0);
    expect(recordedActors(store, "upgrade")).toEqual([systemUser]);

    const written = await runZinnAs(["task", "move", "APP-1", "Done"], store, env);
    expect(written.code, written.stderr).toBe(0);
    expect(recordedActors(store, "move")).toEqual([systemUser]);

    const identity = await runZinnAs(["whoami", "--json"], store, env);
    expect(identity.code, identity.stderr).toBe(0);
    expect(JSON.parse(identity.stdout)).toMatchObject(systemUser);
  });
});

const SYSTEM_USER = { actor_name: userInfo().username, actor_email: null, actor_source: "os-user" };
const CONFIGURATIONS: Array<{ name: string; config: string; actor: Partial<PresentedActor> }> = [
  {
    name: "repeated values, where the last wins",
    config: "[user]\nname = Old\nemail = old@example.com\nname = New\nemail = new@example.com\n",
    actor: { actor_name: "New", actor_email: "new@example.com", actor_source: "git-config" },
  },
  {
    name: "an email before the name, and mixed-case keys",
    config: "[User]\nEmail = mixed@example.com\nNAME = Mixed Case\n",
    actor: { actor_name: "Mixed Case", actor_email: "mixed@example.com" },
  },
  {
    name: "a name without an email",
    config: "[user]\nname = Only Name\n",
    actor: { actor_name: "Only Name", actor_email: null, actor_source: "git-config" },
  },
  {
    name: "an email without a name",
    config: "[user]\nemail = a@example.com\n",
    actor: SYSTEM_USER,
  },
  {
    name: "a blank name",
    config: '[user]\nname = "  "\nemail = a@example.com\n',
    actor: SYSTEM_USER,
  },
  {
    name: "a name that was set, then emptied",
    config: "[user]\nname = Old\nname =\n",
    actor: SYSTEM_USER,
  },
  { name: "a name key without a value", config: "[user]\nname\n", actor: SYSTEM_USER },
  {
    name: "a name that holds a line break and looks like another key",
    config: '[user]\nname = "First\\nuser.email\\nfake@example.com"\nemail = real@example.com\n',
    actor: { actor_name: "First\nuser.email\nfake@example.com", actor_email: "real@example.com" },
  },
  {
    name: "look-alike keys",
    config:
      '[user "work"]\nname = Wrong\n[user]\nname = Right\nnameSuffix = Wrong\nsigningKey = Wrong\n',
    actor: { actor_name: "Right", actor_email: null },
  },
  { name: "a file git cannot parse", config: "[user\nname = Broken\n", actor: SYSTEM_USER },
];

test.each(CONFIGURATIONS)("ZINN-745: git identity with $name", async ({ config, actor }) => {
  await withIsolatedZinnDir(async (store) => {
    const person = personWithGit(store, config);
    const identity = await runZinnAs(["whoami", "--json"], store, person.env);
    expect(identity.code, identity.stderr).toBe(0);
    expect(JSON.parse(identity.stdout)).toMatchObject(actor);
  });
});
