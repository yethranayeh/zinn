import { relationTypeSchema, taskPrioritySchema } from "@zinn-dev/core";
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { homeEnvironment, TEST_ENVIRONMENT } from "../../scripts/test-isolation.ts";
import {
  capabilityValidator,
  checkCapabilityConsumer,
  checkCapabilityDiscovery,
  inventory,
} from "./capability-checks";
import { generateCapabilities } from "./src/capabilities";
import { commandAliases } from "./src/routes/aliases";
import { parseRoutes } from "./src/routes/router";
import { routes } from "./src/routes/routes";
import { stubNpx } from "./test-helpers";
import { runCli, runProcessAsync } from "./testing";

const root = mkdtempSync(join(tmpdir(), "zinn-capabilities-"));
const packageDirectory = fileURLToPath(new URL(".", import.meta.url));
const entryPoint = join(packageDirectory, "index.ts");
const manifest = generateCapabilities();
const env = {
  ...TEST_ENVIRONMENT,
  ZINN_DEBUG: undefined,
  DEBUG: undefined,
  FORCE_COLOR: "0",
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
};
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("views words cover every priority and relation type core defines", () => {
  expect(Object.keys(manifest.views.words.priorities).sort()).toEqual(
    [...taskPrioritySchema.options].sort(),
  );
  expect(Object.keys(manifest.views.words.relations).sort()).toEqual(
    [...relationTypeSchema.options].sort(),
  );
});

test("the emitted contract covers every route and finite result, including itself", async () => {
  const actual = await checkCapabilityDiscovery({
    runtime: process.execPath,
    entryPoint,
    packageDirectory,
    directory: join(root, "discovery"),
    env,
    expected: manifest,
  });
  expect(actual.views).toEqual({
    version: "1.2",
    taskDetail: {
      sections: [
        {
          id: "task",
          rank: 0,
          items: [
            { role: "key", rank: 0 },
            { role: "status", rank: 0 },
            { role: "column", rank: 0 },
            { role: "priority", rank: 1 },
            { role: "title", rank: 0 },
            { role: "due", rank: 2 },
            { role: "claim", rank: 1 },
            { role: "claimSession", rank: 3, label: "Holder's session" },
            { role: "labels", rank: 1 },
          ],
        },
        { id: "description", rank: 1, heading: "Description", short: "firstParagraph" },
        { id: "relations", rank: 1, heading: "Relations", short: "keys" },
        { id: "comments", rank: 2, heading: "Comments", short: "countAndLatest" },
        { id: "history", rank: 3, heading: "History", onRequest: true },
        {
          id: "times",
          rank: 3,
          items: [
            { role: "createdAt", rank: 3, label: "Task created at" },
            { role: "updatedAt", rank: 3, label: "Task updated at" },
          ],
        },
      ],
    },
    taskRow: {
      items: [
        { role: "key", rank: 0 },
        { role: "status", rank: 0 },
        { role: "column", rank: 1 },
        { role: "priority", rank: 1 },
        { role: "title", rank: 0 },
        { role: "due", rank: 2 },
        { role: "claim", rank: 1 },
        { role: "labels", rank: 2 },
      ],
    },
    words: {
      relations: {
        dependency: { outgoing: "Depends on", incoming: "Depended on by" },
        subtask: { outgoing: "Parent", incoming: "Subtask" },
        duplicate: { outgoing: "Duplicate of", incoming: "Duplicated by" },
        related: "Related to",
      },
      priorities: {
        urgent: { word: "Urgent", initial: "U" },
        high: { word: "High", initial: "H" },
        medium: { word: "Medium", initial: "M" },
        low: { word: "Low", initial: "L" },
      },
    },
    glyphs: {
      claimHolder: {
        thisSession: { glyph: "◆", words: "this session" },
        otherHolder: { glyph: "◇", words: "another holder" },
        unknownOwnership: { glyph: "?", words: "Claimed" },
      },
    },
  });
  // ZINN-648: task rows reuse the task detail's roles, and the detail block reads as views 1.1 published it.
  const detailRoles = new Set(actual.views.taskDetail.sections[0].items.map(({ role }) => role));
  expect(actual.views.taskRow.items.filter(({ role }) => !detailRoles.has(role))).toEqual([]);
  expect(actual.views.taskDetail).toEqual(manifest.views.taskDetail);
  const commands = new Map(actual.commands.map((command) => [command.path.join(" "), command]));
  expect(commands.size).toBe(actual.commands.length);
  expect(commands.size).toBe(parseRoutes(routes).length);
  const activityInput = commands.get("activity list")!.input;
  expect(activityInput.options["task-id"]).toMatchObject({
    type: "string",
    value: { kind: "task-id" },
  });
  expect(activityInput.options["show-deleted"]).toMatchObject({ type: "boolean" });
  expect(activityInput.options["project-id"]).toMatchObject({
    type: "string",
    value: { kind: "project-id" },
  });
  expect(activityInput.options.project).toMatchObject({
    type: "string",
    value: { kind: "project-key" },
  });
  expect(activityInput.options.changed).toMatchObject({
    type: "string",
    multiple: true,
    value: { kind: "activity-change", name: "field[=value]" },
  });
  expect(activityInput.options.action).toMatchObject({
    type: "string",
    multiple: true,
    value: { kind: "activity-action" },
  });
  expect(activityInput.constraints).toContainEqual({
    kind: "exclusive",
    members: ["option:project", "option:project-id", "option:task", "option:task-id"],
  });
  expect(activityInput.constraints).toContainEqual({
    kind: "requiresAny",
    input: "option:show-deleted",
    members: ["option:project", "option:task"],
  });
  const taskListInput = commands.get("task list")!.input;
  expect(taskListInput.options["starting-after"]).toMatchObject({
    type: "string",
    value: { kind: "task-cursor", name: "cursor" },
  });
  const projectAliasCommands = [...commands.entries()].filter(([, descriptor]) =>
    descriptor.input.forms.some((form) =>
      form.positionals.some((positional) => positional.optionAlias === "project"),
    ),
  );
  expect(projectAliasCommands.map(([path]) => path).sort()).toEqual([
    "project column list",
    "task create",
    "task list",
    "task next",
    "task search",
  ]);
  for (const [, descriptor] of projectAliasCommands) {
    expect(descriptor.input.forms[0]!.positionals.at(-1)).toMatchObject({
      name: "project-key",
      min: 0,
      max: 1,
      optionAlias: "project",
    });
    expect(descriptor.input.options).not.toHaveProperty("project");
    const help = await runCli([...descriptor.path, "--help"], {
      cwd: packageDirectory,
      env: { ...env, ZINN_DIR: root },
    });
    expect(help.code).toBe(0);
    const [usage, aliases] = help.stdout.split("\n\n");
    expect(usage).toContain("<project-key>");
    expect(usage).not.toContain("--project");
    expect(aliases).toContain("--project");
    expect(aliases).toContain("<project-key>");
  }
  for (const command of ["task list", "task search"]) {
    const { options, constraints } = commands.get(command)!.input;
    expect(options.claimed).toMatchObject({ type: "boolean" });
    expect(options.unclaimed).toMatchObject({ type: "boolean" });
    expect(options.unclaimed?.multiple).not.toBe(true);
    expect(options["claimed-by"]).toMatchObject({
      type: "string",
      value: { kind: "text", name: "id|@me" },
    });
    expect(options["claimed-by"]?.multiple).not.toBe(true);
    const claimExclusions = constraints
      .filter((constraint) => constraint.kind === "exclusive")
      .filter((constraint) =>
        constraint.members.some((member) =>
          ["option:claimed", "option:claimed-by", "option:unclaimed"].includes(member),
        ),
      )
      .map((constraint) => [...constraint.members].sort());
    expect(claimExclusions).toEqual(
      expect.arrayContaining([
        ["option:claimed", "option:unclaimed"],
        ["option:claimed-by", "option:unclaimed"],
      ]),
    );
    expect(claimExclusions).toHaveLength(2);
  }
  expect(commands.get("skill install")!.effects.external).toEqual(["files", "network"]);
  expect(commands.get("skill uninstall")!.effects.external).toEqual(["files", "network"]);
  for (const [path, name] of [
    ["task create", "description"],
    ["task edit", "description"],
    ["task comment create", "text"],
    ["task comment edit", "text"],
  ] as const) {
    const descriptor = commands.get(path)!;
    const file = `${name}-file`;
    expect(descriptor.input.options[name]?.aliases).toEqual(["body"]);
    expect(descriptor.input.options).not.toHaveProperty("body");
    expect(descriptor.input.options[file]?.aliases).toEqual(["body-file"]);
    expect(descriptor.input.options).not.toHaveProperty("body-file");
    const help = await runCli([...descriptor.path, "--help"], {
      cwd: packageDirectory,
      env: { ...env, ZINN_DIR: root },
    });
    expect(help.code).toBe(0);
    const [usage, aliases] = help.stdout.split("\n\n");
    expect(usage).toContain(`--${name}`);
    expect(usage).not.toContain("--body");
    expect(usage).toContain(`--${file}`);
    expect(usage).not.toContain("--body-file");
    expect(aliases).toContain("--body");
    expect(aliases).toContain(`--${name}`);
    expect(aliases).toContain("--body-file");
    expect(aliases).toContain(`--${file}`);
    expect(aliases).toContain(`zinn ${descriptor.aliases[0]!.join(" ")}`);
  }
  const wait = commands.get("activity wait")!;
  expect(wait.input.options.timeout?.aliases).toEqual(["for"]);
  expect(wait.input.options).not.toHaveProperty("for");
  const waitHelp = await runCli([...wait.path, "--help"], {
    cwd: packageDirectory,
    env: { ...env, ZINN_DIR: root },
  });
  expect(waitHelp.code).toBe(0);
  const [waitUsage, waitAliases] = waitHelp.stdout.split("\n\n");
  expect(waitUsage).toContain("--timeout");
  expect(waitUsage).not.toContain("--for");
  expect(waitAliases).toContain("--for");
  expect(waitAliases).toContain("--timeout");
  const validator = capabilityValidator(actual);
  for (const route of parseRoutes(routes)) {
    const command = commands.get(route.command);
    expect(command).toBeDefined();
    const words = route.command.split(" ");
    const name = words.pop()!;
    expect(command!.aliases).toEqual(
      (commandAliases[name] ?? []).map((alias) => [...words, alias]),
    );
    if (command!.aliases.length === 0) {
      expect(route.help).not.toMatch(/^Alias:/m);
    }
    expect(command!.effects.external, route.command).toEqual(route.effects.external);
    expect(command!.results.length).toBeGreaterThan(0);
    for (const result of command!.results) {
      expect(
        validator.getSchema(`results#${result.schemaRef.slice("#/schemas".length)}`),
      ).toBeDefined();
    }
  }
  // ZINN-134: only doctor reports findings with exit code 1.
  for (const command of actual.commands) {
    for (const result of command.results) {
      if (command.path.join(" ") === "doctor") {
        expect(result.findingsExitCode).toBe(1);
      } else {
        expect(result).not.toHaveProperty("findingsExitCode");
      }
    }
  }
  const validate = validator.getSchema("results#/definitions/Capabilities")!;
  expect(validate({ ...actual, manifestVersion: 2 })).toBe(false);
  const canonicalArgv = actual.invocation.canonicalArgv;
  expect(
    validate({
      ...actual,
      invocation: { ...actual.invocation, canonicalArgv: [...canonicalArgv].reverse() },
    }),
  ).toBe(false);
  expect(
    validate({
      ...actual,
      invocation: {
        ...actual.invocation,
        canonicalArgv: canonicalArgv.map(() => canonicalArgv[0]),
      },
    }),
  ).toBe(false);
  expect(
    validate({ ...actual, commands: [{ ...actual.commands[0], run: "implementation" }] }),
  ).toBe(false);
  const { error, views, ...remaining } = actual;
  expect(validate({ ...remaining, views })).toBe(false);
  expect(validate({ ...remaining, error })).toBe(false);
  expect(validate({ ...actual, views: { ...views, extra: true } })).toBe(false);
  expect(
    validate({
      ...actual,
      views: {
        ...views,
        taskDetail: { sections: [{ ...views.taskDetail.sections[0], rank: -1 }] },
      },
    }),
  ).toBe(false);
  expect(
    validate({ ...actual, views: { ...views, taskRow: { items: [{ role: "key", rank: -1 }] } } }),
  ).toBe(false);
  expect(validate({ ...actual, views: { ...views, taskRow: { items: [] } } })).toBe(false);
  const { taskRow, ...viewsWithoutRows } = views;
  expect(validate({ ...actual, views: viewsWithoutRows })).toBe(false);
}, 15000);

test("discovery is deterministic across settings, stores, cwd, locale and debug environments", async () => {
  const directory = join(root, "environments");
  const home = join(directory, "home");
  const codebase = join(directory, "codebase");
  const blocked = join(directory, "blocked");
  mkdirSync(join(home, ".zinn"), { recursive: true });
  mkdirSync(join(codebase, ".git"), { recursive: true });
  mkdirSync(blocked);
  writeFileSync(join(home, ".zinn/settings.json"), "{");
  writeFileSync(join(codebase, "zinn.local.json"), "{");
  const invalidStore = join(directory, "invalid-store");
  mkdirSync(invalidStore);
  writeFileSync(join(invalidStore, "settings.json"), "{");
  chmodSync(blocked, 0o500);
  try {
    const before = inventory(directory);
    for (const [index, store] of [
      undefined,
      join(directory, "missing"),
      invalidStore,
      blocked,
      "/dev/null/unavailable",
    ].entries()) {
      const result = await runCli(["--json", "capabilities"], {
        cwd: index % 2 === 0 ? codebase : home,
        env: {
          ...env,
          ...homeEnvironment(home),
          ZINN_DIR: store,
          LANG: index % 2 === 0 ? "tr_TR.UTF-8" : "C",
          LC_ALL: index % 2 === 0 ? "tr_TR.UTF-8" : "C",
          ZINN_DEBUG: "1",
          DEBUG: "1",
          AI_AGENT: `user-${index}`,
          FORCE_COLOR: "1",
        },
      });
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(manifest);
    }
    expect(inventory(directory)).toEqual(before);
  } finally {
    chmodSync(blocked, 0o700);
  }
});

// The --json result of each command that runs another program, given the stub npx.
const anotherProgramResults: Record<string, unknown> = {
  "skill install": { source: expect.stringContaining(join("skills", "zinn")) },
  "skill uninstall": { removed: [] },
};

test.each(
  parseRoutes(routes)
    .filter((route) => route.effects.storage === "none")
    .map((route) => [route.command, route.effects.external] as const),
)(
  "%s bypasses settings, storage policy, SQLite and Bun process APIs",
  async (command, external) => {
    // A command with effects outside Zinn reaches them through another program, so it keeps process APIs and gets a stub npx.
    const runsAnotherProgram = external.length > 0;
    const directory = join(root, `intercepted-${command}`);
    mkdirSync(directory);
    const preload = join(directory, "guard.ts");
    const coreSource = fileURLToPath(new URL("../core/src/", import.meta.url));
    writeFileSync(
      preload,
      `
    import { mock } from "bun:test";
    const { settingsFileSourceSchema, settingsFileStateSchema } = await import(${JSON.stringify(join(coreSource, "settings.ts"))});
    const forbidden = () => { throw new Error("Forbidden discovery access"); };
    mock.module(${JSON.stringify(join(coreSource, "db.ts"))}, () => ({ configureDatabase: forbidden, decideDatabaseOpen: forbidden, assertWritable: forbidden, getDb: forbidden, hasSchemaVersion: forbidden, writeTransaction: forbidden, readSnapshot: forbidden, closeDb: forbidden }));
    mock.module(${JSON.stringify(join(coreSource, "settings.ts"))}, () => ({ settingsFileSourceSchema, settingsFileStateSchema, resolveSettings: forbidden, chooseDefaultProject: forbidden, inspectSettings: forbidden }));
    mock.module("bun:sqlite", () => ({ Database: class { constructor() { forbidden(); } } }));
    ${runsAnotherProgram ? "" : "Bun.spawn = Bun.spawnSync = "}Bun.connect = forbidden;
  `,
    );
    // The stub sits outside the inventoried folder, so its argument file does not count as a write.
    const stubEnv = runsAnotherProgram ? stubNpx(mkdtempSync(join(root, "stub-"))).env : {};
    const before = inventory(directory);
    const result = await runProcessAsync(
      [process.execPath, "--preload", preload, entryPoint, ...command.split(" "), "--json"],
      {
        cwd: directory,
        env: {
          ...env,
          ...stubEnv,
          ...homeEnvironment(directory),
          ZINN_DIR: join(directory, "forbidden-store"),
          OPENCODE: "1",
        },
      },
    );
    expect(result.code, result.stderr).toBe(0);
    if (command === "capabilities") {
      expect(JSON.parse(result.stdout)).toEqual(manifest);
    } else if (runsAnotherProgram) {
      expect(JSON.parse(result.stdout)).toEqual(anotherProgramResults[command]);
    } else if (command === "skill status") {
      expect(JSON.parse(result.stdout)).toEqual({
        bundled: {
          path: expect.stringContaining(join("skills", "zinn")),
          reviewedVersion: expect.any(String),
        },
        copies: [],
      });
    } else {
      expect(JSON.parse(result.stdout)).toMatchObject({
        actor_name: "opencode",
        actor_source: "env:OPENCODE",
      });
    }
    expect(inventory(directory)).toEqual(before);
    const normalCommand = await runProcessAsync(
      [process.execPath, "--preload", preload, entryPoint, "task", "list", "--json"],
      {
        cwd: directory,
        env: {
          ...env,
          ...homeEnvironment(directory),
          ZINN_DIR: join(directory, "forbidden-store"),
        },
      },
    );
    expect(normalCommand.code).toBe(1);
    expect(JSON.parse(normalCommand.stderr).error.code).toBe("internal");
  },
);

test("a manifest consumer constructs argv and validates list, history, cardinality and order forms", async () => {
  const directory = join(root, "consumer");
  mkdirSync(directory);
  mkdirSync(join(directory, "store"));
  const result = await runCli(["capabilities", "--json"], {
    cwd: directory,
    env: { ...env, ZINN_DIR: join(directory, "store") },
  });
  expect(result.code, result.stderr).toBe(0);
  await checkCapabilityConsumer(JSON.parse(result.stdout), (args) =>
    runCli(args, {
      cwd: directory,
      env: { ...env, ZINN_DIR: join(directory, "store") },
    }),
  );
}, 15000);

test("text summary, help precedence and invalid invocations preserve the CLI contract", async () => {
  const directory = join(root, "invocations");
  mkdirSync(directory);
  const options = { cwd: directory, env: { ...env, ZINN_DIR: "/dev/null/unavailable" } };
  const text = await runCli(["capabilities"], options);
  expect(text.code, text.stderr).toBe(0);
  expect(text.stdout).toContain(manifest.cli.name);
  expect(text.stdout).toContain(manifest.cli.version);
  expect(text.stdout).toContain("zinn capabilities --json");
  const debug = await runCli(["capabilities", "--json"], {
    ...options,
    env: { ...options.env, ZINN_DEBUG: "1" },
  });
  expect(debug.code, debug.stderr).toBe(0);
  const parsedGroups = debug.stderr
    .split("\n")
    .filter((line) => line.startsWith("::router.parseRoutes["));
  expect(parsedGroups.length).toBeGreaterThan(0);
  expect(new Set(parsedGroups).size).toBe(parsedGroups.length);
  const help = await runCli(["capabilities", "--help", "--json", "--unknown"], options);
  expect(help.code, help.stderr).toBe(0);
  expect(help.stdout).toContain("Usage:");
  for (const args of [["extra"], ["--unknown"], ["--json"], ["--", "--json"]]) {
    const result = await runCli(["capabilities", "--json", ...args], options);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr).error.code).toBe("invalid_input");
  }
});

test("text discovery does not generate result schemas", async () => {
  const directory = join(root, "summary");
  mkdirSync(directory);
  const preload = join(directory, "guard.ts");
  const schemas = fileURLToPath(new URL("./src/result-schemas.ts", import.meta.url));
  writeFileSync(
    preload,
    `
    import { mock } from "bun:test";
    const schemas = await import(${JSON.stringify(schemas)});
    mock.module(${JSON.stringify(schemas)}, () => ({
      ...schemas,
      generateResultSchemas() { throw new Error("Unexpected schema generation"); },
    }));
  `,
  );
  const invoke = (args: Array<string>) =>
    runProcessAsync([process.execPath, "--preload", preload, entryPoint, "capabilities", ...args], {
      cwd: directory,
      env: { ...env, ZINN_DIR: join(directory, "store") },
    });
  const text = await invoke([]);
  expect(text.code, text.stderr).toBe(0);
  expect(text.stdout).toContain(manifest.cli.name);
  const json = await invoke(["--json"]);
  expect(json.code).toBe(1);
  expect(JSON.parse(json.stderr).error.code).toBe("internal");
});
