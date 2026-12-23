import { readOutputFileName } from "@zinn-dev/core";
import { beforeAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { readNodeMinimum } from "../../scripts/package-fixture.ts";
import { homeEnvironment, TEST_ENVIRONMENT } from "../../scripts/test-isolation.ts";
import packageJson from "./package.json";
import { errorDocumentSchema } from "./src/errors";
import { views } from "./src/views";
import {
  backupFiles,
  createOlderDatabase,
  databaseSnapshot,
  withIsolatedZinnDir,
  withoutTelemetry,
} from "./test-helpers";
import { runCli, runCliInTerminal } from "./testing";

const packageDirectory = fileURLToPath(new URL(".", import.meta.url));
const repositoryDirectory = fileURLToPath(new URL("../..", import.meta.url));
const outputDirectory = join(packageDirectory, "dist");
const coreOutputDirectory = fileURLToPath(new URL("../core/dist", import.meta.url));
const CLI_PATH = join(outputDirectory, "index.js");
const BUILD_CHECK_TIMEOUT_MS = 30_000;
const LARGER_THAN_PIPE_BUFFER = 200_000;
// Well under the 10-second sleeps the hooks below start, so waiting on either fails the check.
const HOOK_COMMAND_LIMIT_MS = 5_000;

function runBuilt(
  runtime: string,
  args: Array<string>,
  directory: string,
  env: Record<string, string> = {},
) {
  return runCli(args, {
    runtime,
    cliPath: CLI_PATH,
    env: { ...TEST_ENVIRONMENT, ZINN_DIR: directory, ...env },
  });
}

beforeAll(() => {
  const minimum = readNodeMinimum(repositoryDirectory);
  const node = Bun.spawnSync(["node", "--version"], { env: TEST_ENVIRONMENT });
  const version = node.stdout.toString().trim();
  if (node.exitCode !== 0 || !Bun.semver.satisfies(version, `>=${minimum.version}`)) {
    throw new Error(
      `CLI build tests require Node.js >=${minimum.version} on PATH; found ${version || "no usable Node.js"}.`,
    );
  }

  // A development build refreshes both outputs, including old release identity.
  for (const directory of [outputDirectory, coreOutputDirectory]) {
    mkdirSync(join(directory, "src"), { recursive: true });
    writeFileSync(
      join(directory, "src/release-identity.js"),
      'export const RELEASE_MODE = "published";',
    );
  }

  const result = Bun.spawnSync(["bun", "run", "--cwd", packageDirectory, "build"], {
    env: TEST_ENVIRONMENT,
  });
  expect(result.exitCode, result.stderr.toString() + result.stdout.toString()).toBe(0);
  for (const directory of [outputDirectory, coreOutputDirectory]) {
    const identityUrl = pathToFileURL(join(directory, "src/release-identity.js")).href;
    const identity = Bun.spawnSync(
      ["bun", "--eval", `console.log((await import(${JSON.stringify(identityUrl)})).RELEASE_MODE)`],
      { env: TEST_ENVIRONMENT },
    );
    expect(identity.exitCode, identity.stderr.toString()).toBe(0);
    expect(identity.stdout.toString().trim()).toBe("source");
  }
}, BUILD_CHECK_TIMEOUT_MS);

for (const runtime of ["node", "bun"]) {
  test(`${runtime}: ZINN-346: built parser refusals expose reasons without internal routes`, async () => {
    await withIsolatedZinnDir(async (directory) => {
      for (const args of [
        ["project", "create", "APP"],
        // The unquoted-column hint needs a multi-word column.
        ["project", "column", "create", "APP", "In Progress", "--category", "in_progress"],
        ["task", "create", "APP", "--title", "Example"],
      ]) {
        const result = await runBuilt(runtime, [...args, "--json"], directory);
        expect(result.code, result.stderr).toBe(0);
      }
      const cases = [
        { args: ["task"], reason: "missing_command" },
        { args: ["task", "nonsense"], reason: "unknown_command" },
        { args: ["task", "view"], reason: "missing_argument" },
        { args: ["task", "create", "APP", "--title"], reason: "missing_argument" },
        { args: ["task", "create", "APP"], reason: "missing_argument" },
        { args: ["task", "view", "APP-1", "extra"], reason: "unexpected_argument" },
        { args: ["task", "edit", "APP-1", "--description", "- bullet"], reason: "dash_value" },
        { args: ["task", "edit", "APP-1", "--status", "Review"], reason: "unknown_option" },
        { args: ["task", "view", "-later"], reason: "unknown_option" },
        {
          args: ["task", "move", "APP-1", "In", "Progress"],
          reason: "unquoted_column",
          code: "not_found",
        },
      ];
      for (const { args, reason, code = "invalid_input" } of cases) {
        const result = await runBuilt(runtime, [...args, "--json"], directory);
        expect(result.code, result.stderr).toBe(1);
        expect(result.stdout).toBe("");
        const error = errorDocumentSchema.parse(JSON.parse(result.stderr)).error;
        expect(error).toMatchObject({ code, details: { reason } });
      }
    });
  });

  test(`${runtime}: built task commands accept --body as their text option`, async () => {
    await withIsolatedZinnDir(async (directory) => {
      const run = async (args: Array<string>) => {
        const result = await runBuilt(runtime, [...args, "--json"], directory);
        expect(result.code, result.stderr).toBe(0);
        return JSON.parse(result.stdout);
      };
      await run(["project", "create", "APP"]);
      expect(
        (await run(["task", "create", "APP", "--title", "Example", "--body", "Created"]))
          .description,
      ).toBe("Created");
      expect((await run(["task", "edit", "APP-1", "--body=Edited"])).description).toBe("Edited");
      expect((await run(["task", "comment", "create", "APP-1", "--body", "Noted"])).text).toBe(
        "Noted",
      );
      expect((await run(["task", "comment", "edit", "APP-1#1", "--body=Revised"])).text).toBe(
        "Revised",
      );
    });
  });

  test(`${runtime}: ZINN-711: built --fields narrows results and refuses unknown names`, async () => {
    await withIsolatedZinnDir(async (directory) => {
      for (const args of [
        ["project", "create", "APP"],
        ["task", "create", "APP", "--title", "Example"],
      ]) {
        expect((await runBuilt(runtime, [...args, "--json"], directory)).code).toBe(0);
      }
      const narrowed = await runBuilt(
        runtime,
        ["--fields", "title,key", "task", "list", "APP", "--json"],
        directory,
      );
      expect(narrowed.code, narrowed.stderr).toBe(0);
      expect(JSON.parse(narrowed.stdout)).toEqual([{ key: "APP-1", title: "Example" }]);

      const refused = await runBuilt(
        runtime,
        ["task", "create", "APP", "--title", "Never", "--json", "--fields=nope"],
        directory,
      );
      expect(refused.code).toBe(1);
      expect(refused.stdout).toBe("");
      expect(errorDocumentSchema.parse(JSON.parse(refused.stderr)).error).toMatchObject({
        code: "invalid_input",
        details: { argument: "--fields", reason: "unknown_field" },
      });
      const listed = await runBuilt(runtime, ["task", "list", "APP", "--json"], directory);
      expect(JSON.parse(listed.stdout)).toHaveLength(1);
    });
  });

  test(`${runtime}: built whoami reports declared identity without creating storage`, async () => {
    await withIsolatedZinnDir(async (directory) => {
      const declarations = {
        CODEX_SESSION_ID: "session",
        CODEX_THREAD_ID: "thread",
        ZINN_MODEL: "model",
      };
      const result = await runBuilt(runtime, ["whoami", "--json"], directory, declarations);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toEqual({
        actor_name: "codex",
        actor_email: null,
        actor_kind: "agent",
        actor_source: "env:CODEX_THREAD_ID",
        actor_session_id: "session",
        actor_thread_id: "thread",
        actor_agent: null,
        actor_model: "model",
        actor_effort: null,
        actor_client: `zinn-cli/${packageJson.version}`,
        actor_directory: process.cwd(),
      });
      const text = await runBuilt(runtime, ["whoami"], directory, declarations);
      expect(text.code).toBe(0);
      expect(text.stderr).toBe("");
      for (const fact of ["codex", "env:CODEX_THREAD_ID", "session", "thread", "model"]) {
        expect(text.stdout).toContain(fact);
      }
      expect(readdirSync(directory)).toEqual([]);
    });
  });

  test(`${runtime}: built project activity selectors preserve deleted identities and full records`, async () => {
    await withIsolatedZinnDir(async (directory) => {
      const run = async (args: Array<string>) => {
        const result = await runBuilt(runtime, args, directory, { NODE_NO_WARNINGS: "1" });
        expect(result.code, result.stderr).toBe(0);
        if (args.includes("--limit")) {
          expect(result.stderr).toContain("--starting-after");
        } else {
          expect(result.stderr).toBe("");
        }
        return JSON.parse(result.stdout);
      };
      await run(["project", "create", "APP", "--json"]);
      const projectId = (await run(["activity", "list", "--json"]))[0].entity_id;
      await run(["task", "create", "APP", "--title", "Original", "--json"]);
      const first = await run(["activity", "list", "--project", "APP", "--json"]);
      expect(first).toEqual(await run(["activity", "list", "--json"]));
      await run(["project", "delete", "APP", "--yes", "--json"]);
      const deleted = await run([
        "activity",
        "list",
        "--project-id",
        projectId.replaceAll("-", "").toUpperCase(),
        "--json",
      ]);
      expect(deleted.slice(1)).toEqual(first);
      expect(deleted[0]).toMatchObject({
        entity_type: "project",
        entity_id: projectId,
        action: "delete",
      });
      await run(["project", "create", "APP", "--json"]);
      expect(await run(["activity", "list", "--project", "APP", "--json"])).toHaveLength(1);
      expect(
        await run(["activity", "list", "--project", "APP", "--show-deleted", "--json"]),
      ).toEqual(await run(["activity", "list", "--json"]));
      expect(
        await run(["activity", "list", "--project-id", projectId, "--limit", "1", "--json"]),
      ).toEqual([deleted[0]]);
    });
  });

  test(`${runtime}: ZINN-161: built hooks get the change, warn on failure and never hold up the command`, async () => {
    await withIsolatedZinnDir(async (directory) => {
      const recorded = join(directory, "recorded.ndjson");
      const description = "x".repeat(LARGER_THAN_PIPE_BUFFER);
      const descriptionPath = join(directory, "description.txt");
      // Keep the hook payload large without exceeding Linux's single-argument limit.
      writeFileSync(descriptionPath, description);
      writeFileSync(
        join(directory, "settings.json"),
        JSON.stringify({
          hooks: {
            recording: { command: `cat > '${recorded}'` },
            ignoring: { command: "exit 0" },
            detaching: { command: "sleep 10 >/dev/null 2>&1 &" },
            failing: { command: "echo hook-output; exit 3" },
            // A compound command keeps the shell as the parent of sleep, so a timeout must end both
            slow: { command: "echo slow-started; sleep 10", timeout: 0.5 },
          },
        }),
      );
      expect((await runBuilt(runtime, ["project", "create", "APP"], directory)).code).toBe(0);

      const started = Date.now();
      const result = await runBuilt(
        runtime,
        [
          "task",
          "create",
          "APP",
          "--title",
          "Large",
          "--description-file",
          descriptionPath,
          "--json",
        ],
        directory,
        { NODE_NO_WARNINGS: "1" },
      );
      expect(Date.now() - started).toBeLessThan(HOOK_COMMAND_LIMIT_MS);
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).key).toBe("APP-1");
      expect(JSON.parse(result.stdout).description).toBe(description);
      for (const name of ["failing", "slow"]) {
        expect(result.stderr).toContain(`"${name}"`);
      }
      for (const name of ["recording", "ignoring", "detaching"]) {
        expect(result.stderr).not.toContain(`"${name}"`);
      }
      expect(result.stderr).toContain("hook-output");
      expect(result.stdout).not.toContain("hook-output");
      const lines = readFileSync(recorded, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(lines).toEqual([
        expect.objectContaining({ entity_type: "task", action: "create", task_key: "APP-1" }),
      ]);
    });
  });

  test(
    `${runtime}: explicit store refusals leave files unchanged across reads, writes and administration`,
    async () => {
      await withIsolatedZinnDir(async (temporaryDirectory) => {
        const directory = realpathSync(temporaryDirectory);
        const origin = join(directory, "origin");
        mkdirSync(origin);
        expect((await runBuilt(runtime, ["project", "create", "BACKUP"], origin)).code).toBe(0);
        const saved = await runBuilt(runtime, ["backup", "--json"], origin);
        expect(saved.code).toBe(0);
        const backupPath = JSON.parse(saved.stdout).path;
        const commands = [
          ["project", "list"],
          ["project", "create", "REFUSED"],
          ["backup"],
          ["migrate"],
          ["restore", backupPath, "--yes"],
        ];
        const cases = [
          { source: "env", state: "missing" },
          { source: "env", state: "file" },
          { source: "local", state: "missing" },
          { source: "local", state: "file" },
          { source: "global", state: "missing" },
          { source: "global", state: "file" },
          { source: "env", state: "empty" },
          { source: "env", state: "relative" },
        ];

        // The cases use separate folders, so they run side by side.
        await Promise.all(
          cases.map(async ({ source, state }, caseIndex) => {
            const cwd = join(directory, `${source}-${state}`);
            const home = join(cwd, "home");
            mkdirSync(home, { recursive: true });
            const selected = state === "empty" ? cwd : join(cwd, "store with ' quote");
            const env: Record<string, string | undefined> = {
              ...TEST_ENVIRONMENT,
              ...homeEnvironment(home),
              BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
            };
            delete env.ZINN_DIR;
            let chosenBy = "ZINN_DIR";
            if (source === "env") {
              if (state === "empty") {
                env.ZINN_DIR = "";
              } else if (state === "relative") {
                env.ZINN_DIR = "store with ' quote";
              } else {
                env.ZINN_DIR = selected;
              }
            } else {
              chosenBy =
                source === "local"
                  ? join(cwd, "zinn.local.json")
                  : join(home, ".zinn", "settings.json");
              mkdirSync(join(home, ".zinn"));
              writeFileSync(chosenBy, JSON.stringify({ storage: { directory: selected } }));
            }
            if (state === "file") {
              writeFileSync(selected, "Existing file\n");
            }
            const snapshot = () =>
              Object.fromEntries(
                readdirSync(cwd, { recursive: true }).map((entry) => {
                  const path = join(cwd, String(entry));
                  return [
                    String(entry),
                    statSync(path).isDirectory() ? null : readFileSync(path, "utf8"),
                  ];
                }),
              );
            const before = snapshot();

            // Text and --json alternate by case, so each command is refused both ways across the cases.
            for (const [commandIndex, args] of commands.entries()) {
              const flags = (caseIndex + commandIndex) % 2 === 0 ? [] : ["--json"];
              const result = await runCli([...args, ...flags], {
                runtime,
                cliPath: CLI_PATH,
                cwd,
                env,
              });
              expect(result.code).toBe(1);
              expect(result.stdout).toBe("");
              const message =
                flags.length === 0
                  ? result.stderr
                  : errorDocumentSchema.parse(JSON.parse(result.stderr)).error.message;
              expect(message).toContain(selected);
              expect(message).toContain(chosenBy);
              expect(message).toContain("mkdir -p");
              if (flags.length > 0) {
                expect(JSON.parse(result.stderr).error).toMatchObject({
                  code: "storage",
                  details: { reason: "invalid_storage", path: selected },
                });
              }
            }

            for (const args of [
              ["--version"],
              ["--help"],
              ["task", "--help"],
              ["info", "--json"],
              ["whoami", "--json"],
            ]) {
              const result = await runCli(args, { runtime, cliPath: CLI_PATH, cwd, env });
              expect(result.code).toBe(0);
              expect(result.stderr).toBe("");
              if (args[0] === "info" && state !== "empty") {
                expect(JSON.parse(result.stdout).storage.exists).toBe(false);
              }
            }
            expect(snapshot()).toEqual(before);
          }),
        );
      });
    },
    BUILD_CHECK_TIMEOUT_MS,
  );

  test(`${runtime}: reads refuse an existing empty folder, project create initializes it and the default store, and restore creates data inside an existing folder`, async () => {
    await withIsolatedZinnDir(async (directory) => {
      const empty = join(directory, "empty");
      mkdirSync(empty);
      const listed = await runBuilt(runtime, ["project", "list", "--json"], empty);
      expect(listed.code).toBe(1);
      expect(JSON.parse(listed.stderr).error).toMatchObject({
        code: "not_found",
        details: { entity: "database" },
      });
      expect(withoutTelemetry(readdirSync(empty))).toEqual([]);
      expect((await runBuilt(runtime, ["project", "create", "RESTORED"], empty)).code).toBe(0);
      expect(existsSync(join(empty, "data", "zinn.sqlite"))).toBe(true);
      const saved = await runBuilt(runtime, ["backup", "--json"], empty);
      expect(saved.code).toBe(0);
      const destination = join(directory, "destination");
      mkdirSync(destination);
      const restored = await runBuilt(
        runtime,
        ["restore", JSON.parse(saved.stdout).path, "--yes", "--json"],
        destination,
      );
      expect(restored.code).toBe(0);
      expect(existsSync(join(destination, "data", "zinn.sqlite"))).toBe(true);
      expect(
        JSON.parse((await runBuilt(runtime, ["project", "list", "--json"], destination)).stdout)[0]
          .key,
      ).toBe("RESTORED");

      const home = join(directory, "home");
      mkdirSync(home);
      const env: Record<string, string | undefined> = {
        ...TEST_ENVIRONMENT,
        ...homeEnvironment(home),
      };
      delete env.ZINN_DIR;
      const created = await runCli(["project", "create", "DEFAULT", "--json"], {
        runtime,
        cliPath: CLI_PATH,
        cwd: home,
        env,
      });
      expect(created.code).toBe(0);
      expect(JSON.parse(created.stdout).key).toBe("DEFAULT");
      expect(existsSync(join(home, ".zinn", "data", "zinn.sqlite"))).toBe(true);
    });
  });

  test(`${runtime}: large handled errors reach piped stderr completely`, () => {
    const libUrl = pathToFileURL(join(outputDirectory, "src/lib.js")).href;
    // Exceed pipe buffers so an immediate process.exit would truncate the JSON document.
    const DIAGNOSTIC_COUNT = 10_000;
    const code = `import(${JSON.stringify(libUrl)}).then(({ prepareOutput, diagnostic, renderFailure }) => {
      prepareOutput(["--json"]);
      for (let index = 0; index < ${DIAGNOSTIC_COUNT}; index++) {
        diagnostic("A notice repeated for a large failure document");
      }
      renderFailure(new Error("failure"));
    });`;
    const result = Bun.spawnSync([runtime, "--eval", code], { env: TEST_ENVIRONMENT });
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    const failure = errorDocumentSchema.parse(JSON.parse(result.stderr.toString())).error;
    expect(failure.code).toBe("internal");
    expect(failure.diagnostics).toHaveLength(DIAGNOSTIC_COUNT);
  });

  test(`${runtime}: built storage failures write a log and name it`, async () => {
    await withIsolatedZinnDir(async (directory) => {
      mkdirSync(join(directory, "data"));
      writeFileSync(join(directory, "data", "zinn.sqlite"), "not a SQLite database");
      const logs = join(directory, "logs");

      const json = await runBuilt(runtime, ["project", "list", "--json"], directory);
      expect(json.code).toBe(1);
      expect(json.stdout).toBe("");
      const logPath = errorDocumentSchema.parse(JSON.parse(json.stderr)).error.details!.logPath!;
      expect(dirname(logPath)).toBe(logs);
      expect(readOutputFileName(logPath, ".log")).toEqual({
        client: "cli",
        version: packageJson.version,
      });
      const log = readFileSync(logPath, "utf8");
      expect(log).toContain(packageJson.version);
      expect(log).toContain(runtime === "node" ? "Node" : "Bun");

      const text = await runBuilt(runtime, ["project", "list"], directory);
      expect(text.code).toBe(1);
      expect(text.stdout).toBe("");
      const textPath = readdirSync(logs)
        .map((name) => join(logs, name))
        .find((path) => path !== logPath);
      expect(textPath).toBeDefined();
      expect(text.stderr.trimEnd().split("\n").at(-1)).toContain(textPath!);
    });
  });

  test(`${runtime}: built version/help and JSON task operations use isolated stores`, async () => {
    await withIsolatedZinnDir(async (directory) => {
      const version = await runBuilt(runtime, ["--version"], directory);
      expect(version.code).toBe(0);
      expect(version.stdout.trim()).toBe(packageJson.version);
      expect(version.stderr).toBe("");
      const help = await runBuilt(runtime, ["--help"], directory);
      expect(help.code).toBe(0);
      expect(help.stdout).toContain("project");
      expect(help.stdout).toContain("--json");
      expect(existsSync(join(directory, "data"))).toBe(false);

      const project = await runBuilt(runtime, ["project", "create", "BUILD", "--json"], directory);
      expect(project.code).toBe(0);
      expect(JSON.parse(project.stdout).key).toBe("BUILD");
      const created = await runBuilt(
        runtime,
        [
          "task",
          "create",
          "BUILD",
          "--title",
          "Built CLI",
          "--due",
          "2026-10-25T12:34:56.123Z",
          "--json",
        ],
        directory,
      );
      expect(created.code).toBe(0);
      expect(JSON.parse(created.stdout)).toMatchObject({
        key: "BUILD-1",
        title: "Built CLI",
        due_at: 1_792_931_696_123,
      });
      const due = await runBuilt(
        runtime,
        [
          "task",
          "list",
          "BUILD",
          "--due-since",
          "2026-10-25T13:34:56.123+01:00",
          "--due-until",
          "1792931696123",
          "--sort",
          "due",
          "--json",
        ],
        directory,
      );
      expect(due.code, due.stderr).toBe(0);
      expect(JSON.parse(due.stdout).map((row: { key: string }) => row.key)).toEqual(["BUILD-1"]);
      const dueText = await runBuilt(runtime, ["task", "view", "BUILD-1"], directory, {
        TZ: "UTC",
      });
      expect(dueText.stdout).toContain("2026-10-25 12:34:56.123 +00:00");
      const edited = await runBuilt(
        runtime,
        ["task", "edit", "BUILD-1", "--description", "Searchable output", "--json"],
        directory,
      );
      expect(edited.code).toBe(0);
      expect(JSON.parse(edited.stdout).description).toBe("Searchable output");
      const descriptionEvents = await runBuilt(
        runtime,
        ["activity", "list", "--action", "edit", "--changed", "description", "--json"],
        directory,
      );
      expect(descriptionEvents.code).toBe(0);
      expect(descriptionEvents.stderr).toBe("");
      expect(JSON.parse(descriptionEvents.stdout)).toEqual([
        expect.objectContaining({
          entity_id: JSON.parse(created.stdout).id,
          action: "edit",
          changes: { description: [null, "Searchable output"] },
        }),
      ]);
      const initialTitle = await runBuilt(
        runtime,
        [
          "activity",
          "list",
          "--action",
          "create",
          "--action",
          "edit",
          "--changed",
          "title",
          "--limit",
          "1",
          "--json",
        ],
        directory,
      );
      expect(initialTitle.code).toBe(0);
      expect(JSON.parse(initialTitle.stdout)).toEqual([
        expect.objectContaining({
          entity_id: JSON.parse(created.stdout).id,
          action: "create",
        }),
      ]);
      const searched = await runBuilt(
        runtime,
        ["task", "search", "Searchable", "--json"],
        directory,
        { FORCE_COLOR: "1" },
      );
      expect(searched.code).toBe(0);
      expect(JSON.parse(searched.stdout)[0].key).toBe("BUILD-1");
      expect(searched.stdout).not.toContain("\x1b[");

      expect(
        (await runBuilt(runtime, ["label", "create", "build-label", "--color", "red"], directory))
          .code,
      ).toBe(0);
      const colored = await runBuilt(runtime, ["label", "list"], directory, {
        FORCE_COLOR: "1",
        NO_COLOR: "1",
      });
      expect(colored.code).toBe(0);
      expect(colored.stdout).toContain("\x1b[");
      const plain = await runBuilt(runtime, ["label", "list"], directory, { FORCE_COLOR: "0" });
      expect(plain.code).toBe(0);
      expect(plain.stdout).not.toContain("\x1b[");
      expect(plain.stdout).toContain("red");

      const refused = await runBuilt(runtime, ["task", "delete", "BUILD-1", "--json"], directory);
      expect(refused.code).toBe(1);
      expect(refused.stdout).toBe("");
      expect(JSON.parse(refused.stderr).error.message).toContain("--yes");
      const failed = await runBuilt(
        runtime,
        ["task", "delete", "BUILD-99", "--yes", "--json"],
        directory,
      );
      expect(failed.code).toBe(1);
      expect(failed.stdout).toBe("");
      expect(JSON.parse(failed.stderr).error.message).toContain("BUILD-99");
      const viewed = await runBuilt(runtime, ["task", "view", "BUILD-1", "--json"], directory);
      expect(viewed.code).toBe(0);
      expect(JSON.parse(viewed.stdout).key).toBe("BUILD-1");
    });
  });

  test(`${runtime}: built confirmations keep prompts on stderr and await answers`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-cli-build-terminal-"));

    try {
      expect((await runBuilt(runtime, ["project", "create", "BUILD"], directory)).code).toBe(0);
      expect(
        (await runBuilt(runtime, ["task", "create", "BUILD", "--title", "Confirmation"], directory))
          .code,
      ).toBe(0);
      const stderrPath = join(directory, "prompt.stderr");
      const options = {
        runtime,
        cliPath: CLI_PATH,
        env: { ...TEST_ENVIRONMENT, ZINN_DIR: directory },
        stderrPath,
      };
      const declined = await runCliInTerminal(["task", "delete", "BUILD-1"], {
        ...options,
        input: "n\n",
      });
      expect(declined.code).toBe(0);
      expect(declined.output).not.toContain("[y/N]");
      expect(readFileSync(stderrPath, "utf8")).toContain("BUILD-1");
      expect(readFileSync(stderrPath, "utf8")).toContain("[y/N]");
      expect((await runBuilt(runtime, ["task", "view", "BUILD-1", "--json"], directory)).code).toBe(
        0,
      );
      const interrupted = await runCliInTerminal(["task", "delete", "BUILD-1"], {
        runtime,
        cliPath: CLI_PATH,
        env: options.env,
        input: "\x03",
        inputWhen: "[y/N]",
      });
      expect(interrupted.code).toBe(130);
      expect((await runBuilt(runtime, ["task", "view", "BUILD-1", "--json"], directory)).code).toBe(
        0,
      );
      const accepted = await runCliInTerminal(["task", "delete", "BUILD-1"], {
        ...options,
        input: "Y\n",
      });
      expect(accepted.code).toBe(0);
      expect(accepted.output).not.toContain("[y/N]");
      expect((await runBuilt(runtime, ["task", "view", "BUILD-1", "--json"], directory)).code).toBe(
        1,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test(`${runtime}: the emitted router catches rejected async handlers`, async () => {
    await withIsolatedZinnDir(async (directory) => {
      const routerUrl = pathToFileURL(join(outputDirectory, "src/routes/router.js")).href;
      const code = `import(${JSON.stringify(routerUrl)}).then(async ({ createRouter }) => {
        const router = createRouter({ fail: { input: { options: {}, forms: [{ id: "default", positionals: [] }], constraints: [] }, help: "Usage: zinn fail", async run() { throw new Error("async build failure"); } } });
        await router.route(["fail", "--json"]);
      });`;
      const result = Bun.spawnSync([runtime, "--eval", code], {
        env: { ...TEST_ENVIRONMENT, ZINN_DIR: directory },
      });
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toBe("");
      expect(JSON.parse(result.stderr.toString()).error.message).toContain("async build failure");
    });
  });
}

/**
 * Runs the built CLI under Node with no agent marker, no git and no system username.
 * `os.userInfo` throws, as Node's does for a user ID with no account.
 */
function namelessRun(directory: string) {
  const emptyFolder = join(directory, "no-programs");
  mkdirSync(emptyFolder, { recursive: true });
  const cliPath = join(directory, "nameless-entry.mjs");
  writeFileSync(
    cliPath,
    `import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
os.userInfo = () => {
  throw Object.assign(new Error("uv_os_get_passwd returned ENOENT"), { code: "ERR_SYSTEM_ERROR" });
};
syncBuiltinESMExports();
await import(${JSON.stringify(pathToFileURL(CLI_PATH).href)});
`,
  );
  return {
    // PATH holds no programs, so Node needs its full path
    runtime: Bun.which("node")!,
    cliPath,
    cwd: directory,
    env: { ...TEST_ENVIRONMENT, PATH: emptyFolder, ZINN_DIR: directory },
  };
}

test("ZINN-747: without any name, commands that need the actor give one error and change nothing", async () => {
  await withIsolatedZinnDir(async (directory) => {
    createOlderDatabase(directory);
    const nameless = namelessRun(directory);
    const before = databaseSnapshot(directory);
    const messages = new Set<string>();

    for (const args of [
      // Opening the older database for a read upgrades it
      ["task", "list", "APP"],
      ["task", "list", "APP", "--claimed-by", "@me"],
      ["task", "move", "APP-1", "Done"],
      ["project", "create", "NEW"],
      ["migrate"],
      ["whoami"],
    ]) {
      const refused = await runCli([...args, "--json"], nameless);
      expect(refused.code, args.join(" ")).toBe(1);
      expect(refused.stdout).toBe("");
      const { error } = errorDocumentSchema.parse(JSON.parse(refused.stderr));
      expect(error).toMatchObject({ code: "invalid_input", details: { field: ["name"] } });
      messages.add(error.message);

      const text = await runCli(args, nameless);
      expect(text.code, args.join(" ")).toBe(1);
      expect(text.stderr).toContain(error.message);
    }

    expect(messages.size).toBe(1);
    const [message] = messages;
    for (const remedy of ["user.name", "AI_AGENT"]) {
      expect(message).toContain(remedy);
    }
    expect(message).not.toContain("uv_os_get_passwd");
    expect(databaseSnapshot(directory)).toEqual(before);
    expect(backupFiles(directory)).toEqual([]);

    // The upgrade is not paused: the next command with a name runs it
    const named = await runBuilt("node", ["task", "list", "APP"], directory, {
      AI_AGENT: "setup-agent",
    });
    expect(named.code, named.stderr).toBe(0);
    expect(databaseSnapshot(directory).version).not.toEqual(before.version);
    expect(backupFiles(directory)).toHaveLength(1);
  });
});

test("ZINN-747: without any name, project create leaves a new store without a database", async () => {
  await withIsolatedZinnDir(async (directory) => {
    const refused = await runCli(["project", "create", "NEW"], namelessRun(directory));
    expect(refused.code).toBe(1);
    expect(existsSync(join(directory, "data"))).toBe(false);
  });
});

test("ZINN-747: without any name, a terminal shows a claimed task with the mark for unknown ownership", async () => {
  await withIsolatedZinnDir(async (directory) => {
    for (const args of [
      ["project", "create", "APP"],
      ["task", "create", "APP", "--title", "First"],
      ["task", "claim", "APP-1", "--lease", "1h"],
    ]) {
      const prepared = await runBuilt("node", args, directory, {
        AI_AGENT: "setup-agent",
        ZINN_SESSION_ID: "session-a",
      });
      expect(prepared.code, prepared.stderr).toBe(0);
    }

    const nameless = namelessRun(directory);
    for (const args of [
      ["task", "list", "APP"],
      ["task", "view", "APP-1"],
    ]) {
      const shown = await runCliInTerminal(args, nameless);
      expect(shown.code, shown.output).toBe(0);
      expect(Bun.stripANSI(shown.output)).toContain(
        ` | ${views.glyphs.claimHolder.unknownOwnership.glyph} Claimed by setup-agent`,
      );
    }
  });
});

test("ZINN-747: an agent marker or a git name is enough without a system username", async () => {
  await withIsolatedZinnDir(async (directory) => {
    const nameless = namelessRun(directory);
    const gitConfig = join(directory, "gitconfig");
    writeFileSync(gitConfig, "[user]\n\tname = Git Person\n");
    for (const [env, name] of [
      [{ AI_AGENT: "setup-agent" }, "setup-agent"],
      [{ PATH: TEST_ENVIRONMENT.PATH, GIT_CONFIG_GLOBAL: gitConfig }, "Git Person"],
    ] as const) {
      const identity = await runCli(["whoami", "--json"], {
        ...nameless,
        env: { ...nameless.env, ...env },
      });
      expect(identity.code, identity.stderr).toBe(0);
      expect(JSON.parse(identity.stdout).actor_name).toBe(name);
    }
  });
});

test("the emitted bin runs directly with its Node shebang", async () => {
  await withIsolatedZinnDir(async (directory) => {
    const result = Bun.spawnSync([CLI_PATH, "--version"], {
      env: { ...TEST_ENVIRONMENT, ZINN_DIR: directory },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString().trim()).toBe(packageJson.version);
  });
});

test("the emitted bin ignores the run folder's bunfig.toml and .env", async () => {
  // ? ZINN-136: environment variables come only from whatever launches zinn.
  await withIsolatedZinnDir(async (directory) => {
    const home = join(directory, "home");
    const dotenvStore = join(directory, "dotenv-store");
    const preloadMarker = join(directory, "preload-ran");
    const runFolder = join(directory, "run");
    mkdirSync(home);
    mkdirSync(runFolder);
    writeFileSync(
      join(runFolder, "preload.js"),
      `require("node:fs").writeFileSync(${JSON.stringify(preloadMarker)}, "");\n`,
    );
    writeFileSync(join(runFolder, "bunfig.toml"), 'preload = ["./preload.js"]\n');
    writeFileSync(join(runFolder, ".env"), `ZINN_DIR=${dotenvStore}\n`);

    // Node and Bun keep a variable the launching environment set, so ZINN_DIR must be unset for a loaded .env to show.
    const env: Record<string, string | undefined> = {
      ...TEST_ENVIRONMENT,
      ...homeEnvironment(home),
    };
    delete env.ZINN_DIR;
    const result = Bun.spawnSync([CLI_PATH, "project", "create", "BUILD", "--json"], {
      cwd: runFolder,
      env,
    });

    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(JSON.parse(result.stdout.toString()).key).toBe("BUILD");
    expect(existsSync(join(home, ".zinn", "data", "zinn.sqlite"))).toBe(true);
    expect(existsSync(dotenvStore)).toBe(false);
    expect(existsSync(preloadMarker)).toBe(false);
  });
});

test("the CLI build checks against core declarations rather than source modules", () => {
  const result = Bun.spawnSync(
    [
      "bunx",
      "--no-install",
      "tsc",
      "-p",
      join(packageDirectory, "tsconfig.build.json"),
      "--noEmit",
      "--listFiles",
    ],
    {
      cwd: repositoryDirectory,
      env: TEST_ENVIRONMENT,
    },
  );
  expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0);
  expect(result.stdout.toString()).toContain("packages/core/dist/index.d.ts");
  expect(result.stdout.toString()).not.toContain("packages/core/index.ts");
  expect(result.stdout.toString()).not.toContain("packages/core/src/");
});

test("source entrypoints ignore leftover release output and development identities stay source", async () => {
  await withIsolatedZinnDir(async (directory) => {
    const policyUrl = pathToFileURL(join(outputDirectory, "src/database.js")).href;
    const sourcePolicyUrl = pathToFileURL(join(packageDirectory, "src/database.ts")).href;
    const coreReleaseUrl = pathToFileURL(join(coreOutputDirectory, "src/release.js")).href;
    const sourceCoreReleaseUrl = pathToFileURL(
      fileURLToPath(new URL("../core/src/release.ts", import.meta.url)),
    ).href;
    const code = `Promise.all([
      import(${JSON.stringify(policyUrl)}), import(${JSON.stringify(sourcePolicyUrl)}),
      import(${JSON.stringify(coreReleaseUrl)}), import(${JSON.stringify(sourceCoreReleaseUrl)})
    ]).then(([builtCli, sourceCli, builtCore, sourceCore]) => console.log(JSON.stringify({
      builtCli: builtCli.getCliOpenPolicy().release, sourceCli: sourceCli.getCliOpenPolicy().release,
      builtCore: builtCore.readCoreReleaseMode(), sourceCore: sourceCore.readCoreReleaseMode()
    })));`;
    const readIdentities = () => {
      const result = Bun.spawnSync(["bun", "--eval", code], {
        env: { ...TEST_ENVIRONMENT, ZINN_DIR: directory },
      });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      return JSON.parse(result.stdout.toString());
    };
    expect(readIdentities()).toEqual({
      builtCli: "source",
      sourceCli: "source",
      builtCore: "source",
      sourceCore: "source",
    });

    const manifests = [outputDirectory, coreOutputDirectory].map((directory) => ({
      directory,
      content: readFileSync(join(directory, "package.json"), "utf8"),
      identity: readFileSync(join(directory, "src/release-identity.js"), "utf8"),
    }));

    try {
      for (const { directory, content } of manifests) {
        writeFileSync(
          join(directory, "package.json"),
          JSON.stringify({ ...JSON.parse(content), version: "1.0.0" }),
        );
        writeFileSync(
          join(directory, "src/release-identity.js"),
          'export const RELEASE_MODE = "published";\n',
        );
      }

      expect(readIdentities()).toEqual({
        builtCli: "published",
        sourceCli: "source",
        builtCore: "published",
        sourceCore: "source",
      });
      const sourceVersion = Bun.spawnSync(
        ["bun", join(packageDirectory, "index.ts"), "--version"],
        {
          env: { ...TEST_ENVIRONMENT, ZINN_DIR: directory },
        },
      );
      expect(sourceVersion.exitCode).toBe(0);
      expect(sourceVersion.stdout.toString().trim()).toBe(packageJson.version);
    } finally {
      for (const { directory, content, identity } of manifests) {
        writeFileSync(join(directory, "package.json"), content);
        writeFileSync(join(directory, "src/release-identity.js"), identity);
      }
    }
  });
});
