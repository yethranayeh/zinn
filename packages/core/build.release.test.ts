import { expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageDirectory = fileURLToPath(new URL(".", import.meta.url));
const repositoryDirectory = fileURLToPath(new URL("../..", import.meta.url));
const outputDirectory = join(packageDirectory, "dist");
const packageChecksDirectory = join(packageDirectory, "package-checks");
const BUILD_CHECK_TIMEOUT_MS = 30_000;

function run(command: Array<string>, env = process.env) {
  const result = Bun.spawnSync(command, { cwd: repositoryDirectory, env });
  expect(result.exitCode, `${result.stdout.toString()}\n${result.stderr.toString()}`).toBe(0);
  return result.stdout.toString();
}

test(
  "emitted core works on both runtimes and its declarations need no Bun types",
  () => {
    // A development build must discard identity left by an earlier release build.
    mkdirSync(join(outputDirectory, "src"), { recursive: true });
    writeFileSync(
      join(outputDirectory, "src/release-identity.js"),
      'export const RELEASE_MODE = "published";',
    );
    writeFileSync(join(outputDirectory, "package.json"), '{"version":"1.0.0","type":"module"}');
    run(["bun", "run", "--cwd", packageDirectory, "build"]);
    const directory = mkdtempSync(join(tmpdir(), "zinn-core-build-"));
    const outputUrl = (path: string) => pathToFileURL(join(outputDirectory, path)).href;

    try {
      // Reuse the adapter contract against the emitted wrapper, including its error class.
      const contractSource = readFileSync(
        join(packageDirectory, "src/sqlite/contract.ts"),
        "utf8",
      ).replaceAll('"./database.ts"', JSON.stringify(outputUrl("src/sqlite/database.js")));
      const contract = new Bun.Transpiler({ loader: "ts" }).transformSync(contractSource);
      writeFileSync(join(directory, "contract.mjs"), contract);

      const pathChecksSource = readFileSync(
        join(packageDirectory, "testing/database-path.ts"),
        "utf8",
      )
        .replaceAll('"../src/database-path.ts"', JSON.stringify(outputUrl("src/database-path.js")))
        .replaceAll('"../src/errors.ts"', JSON.stringify(outputUrl("src/errors.js")));
      const pathChecks = new Bun.Transpiler({ loader: "ts" }).transformSync(pathChecksSource);
      writeFileSync(join(directory, "database-path-checks.mjs"), pathChecks);

      const runtimeCheck = join(directory, "runtime.test.mjs");
      writeFileSync(
        runtimeCheck,
        `
      import { test } from "node:test";
      import { strict as assert } from "node:assert";
      import { mkdirSync } from "node:fs";
      import { defineContractChecks } from "./contract.mjs";
      import { defineDatabasePathChecks } from "./database-path-checks.mjs";
      import * as core from ${JSON.stringify(outputUrl("index.js"))};
      import { getDb } from ${JSON.stringify(outputUrl("src/db.js"))};
      import { readCoreReleaseMode } from ${JSON.stringify(outputUrl("src/release.js"))};
      import { createLatestSchema, createSchema, upgradeSchema } from ${JSON.stringify(outputUrl("src/migrations/runner.js"))};
      const adapterPath = typeof Bun === "undefined" ? "node" : "bun";
      const adapter = await import(${JSON.stringify(outputUrl("src/sqlite/"))} + adapterPath + ".js");
      defineContractChecks(test, adapter);
      defineDatabasePathChecks(test);

      test("emitted migrations reject changed child targets and verify exact declared definitions", () => {
        const db = adapter.openDatabase(":memory:");
        try {
          db.exec("PRAGMA foreign_keys = ON");
          db.exec("PRAGMA legacy_alter_table = OFF");
          db.exec("CREATE TABLE parent (id TEXT PRIMARY KEY)");
          db.exec("CREATE TABLE child (parent_id TEXT REFERENCES parent(id))");
          db.exec("INSERT INTO parent VALUES ('p1')");
          db.exec("INSERT INTO child VALUES ('p1')");
          db.exec("PRAGMA user_version = 1");
          const migration = {
            version: 2, name: "rename parent", rebuilds: ["parent"],
            apply(db) {
              db.exec("ALTER TABLE parent RENAME TO parent_old");
              db.exec("CREATE TABLE parent (id TEXT PRIMARY KEY)");
              db.exec("INSERT INTO parent SELECT id FROM parent_old");
            },
          };
          assert.throws(() => upgradeSchema(db, [migration]), (error) => {
            assert.ok(error.message.includes("child"));
            assert.ok(error.message.includes("parent_old"));
            return true;
          });
          assert.equal(db.query("PRAGMA user_version").get().user_version, 1);
          assert.equal(db.query("SELECT count(*) AS count FROM child").get().count, 1);
          assert.equal(db.query("PRAGMA foreign_keys").get().foreign_keys, 1);
          const before = { table: "parent", columns: [{ from: "parent_id", to: "id" }], onUpdate: "NO ACTION", onDelete: "NO ACTION" };
          upgradeSchema(db, [{ ...migration, foreignKeyChanges: { child: { before: [before], after: [{ ...before, table: "parent_old" }] } } }]);
          assert.equal(db.query("PRAGMA user_version").get().user_version, 2);
          assert.equal(db.query("PRAGMA foreign_key_list(child)").get().table, "parent_old");
          assert.deepEqual(db.query("PRAGMA foreign_key_check").all(), []);
        } finally {
          db.close();
        }
      });

      test("emitted fresh creation matches the baseline and every migration", () => {
        const definitions = (create) => {
          const db = adapter.openDatabase(":memory:");
          try {
            create(db);
            return {
              version: db.query("PRAGMA user_version").get().user_version,
              objects: db.query("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name").all(),
            };
          } finally {
            db.close();
          }
        };
        const created = definitions(createLatestSchema);
        assert.ok(created.objects.length > 0);
        assert.deepEqual(created, definitions(createSchema));
      });

      test("emitted public API uses the runtime adapter and retains source identity", () => {
        process.env.ZINN_DIR = ${JSON.stringify(join(directory, "store"))} + "-" + adapterPath;
        mkdirSync(process.env.ZINN_DIR);
        assert.equal(readCoreReleaseMode(), "source");
        const actor = { name: "build check", email: "build@example.test", kind: "agent" };
        core.configureDatabase({ client: "build check", version: "1.0.0", executable: "runtime.test.mjs", release: "published", actor });
        const createdProject = core.project.create({ key: "BUILD" }, actor);
        const createdTask = core.task.create({ project_id: createdProject.id, title: "Emitted JavaScript", description: "first\\nsecond" }, actor);
        const createdComment = core.comment.create({ taskKey: createdTask.key, text: "📋\\0 searchable comment" }, actor);
        assert.equal(createdTask.key, "BUILD-1");
        assert.equal(core.task.search({ query: "searchable" }).tasks[0].id, createdTask.id);
        const search = core.task.search({ query: "search", includeMatches: true });
        assert.deepEqual(search.matchesByTaskId.get(createdTask.id), [{
          field: "comment", comment_key: createdComment.key, snippet: "📋\\0 searchable comment", highlights: [[3, 13]],
        }]);
        assert.equal(core.task.getByKey(createdTask.key).title, "Emitted JavaScript");
        const createdEvent = core.task.activity(createdTask.key).find(event => event.action === "create");
        core.task.edit({ taskKey: createdTask.key, description: "first\\nchanged" }, {
          ...actor, sessionId: "blame-session",
        });
        const blamed = core.task.blame(createdTask.key);
        assert.deepEqual(blamed.description.map(line => line.text), ["first", "changed"]);
        assert.equal(blamed.description[0].attribution.id, createdEvent.id);
        assert.equal(blamed.description[1].attribution.actor_session_id, "blame-session");
        assert.equal(blamed.fields.title.attribution.id, createdEvent.id);

        assert.throws(
          () => core.task.create({ project_id: createdProject.id, title: "invalid", priority: "invalid" }, actor),
          (error) => error instanceof core.InputValidationError && error.kind === "input" && error.facts.field[0] === "priority",
        );
        assert.throws(
          () => core.task.getByKey("BUILD-404"),
          (error) => error instanceof core.CoreError && error.kind === "missing" && error.facts.key === "BUILD-404",
        );
        assert.throws(() => getDb().exec("SELECT * FROM absent_table"), core.SqliteError);
        assert.equal(core.task.getAll({ projectKey: createdProject.key }).length, 1);
        core.project.edit({ projectKey: "BUILD", name: "Identity" }, {
          name: null, email: null, kind: "agent", source: "adapter/build-check",
          sessionId: "conversation", threadId: "child", agent: "general",
          model: "vendor/model", effort: "medium",
        });
        const identity = core.activity.getAll({ limit: 1 }).events[0];
        assert.equal(identity.actor_name, null);
        assert.equal(identity.actor_source, "adapter/build-check");
        assert.equal(identity.actor_session_id, "conversation");
        assert.equal(identity.actor_thread_id, "child");
        assert.equal(identity.actor_agent, "general");
        assert.equal(identity.actor_model, "vendor/model");
        assert.equal(identity.actor_effort, "medium");
        assert.deepEqual(core.activity.getAll({ sessionId: "conversation", threadId: "child", limit: 1 }).events, [identity]);
        assert.deepEqual(core.activity.getAll({ sessionId: "conversation", threadId: "other" }).events, []);
        const db = getDb();
        assert.equal(db.query("PRAGMA integrity_check").get().integrity_check, "ok");
        assert.deepEqual(db.query("PRAGMA foreign_key_check").all(), []);
        db.close();
      });
    `,
      );

      run(["bun", "test", runtimeCheck]);
      run(["bun", "run", "test:node", runtimeCheck]);

      // The installed-package check runs these same files against the packed package before publishing.
      const installedCore = join(directory, "node_modules/@zinn-dev/core");
      mkdirSync(dirname(installedCore), { recursive: true });
      symlinkSync(outputDirectory, installedCore, "junction");
      const installedCheck = join(directory, "runtime.mjs");
      copyFileSync(join(packageChecksDirectory, "runtime.mjs"), installedCheck);
      for (const runtime of ["bun", "node"]) {
        const env = { ...process.env, ZINN_DIR: join(directory, `installed-store-${runtime}`) };
        mkdirSync(env.ZINN_DIR);
        expect(JSON.parse(run([runtime, installedCheck], env)).adapter).toBe(runtime);
      }

      copyFileSync(join(packageChecksDirectory, "consumer.mts"), join(directory, "consumer.mts"));
      const consumerConfig = join(directory, "tsconfig.json");
      writeFileSync(
        consumerConfig,
        JSON.stringify({
          compilerOptions: {
            target: "ES2023",
            // Zod's declarations reference the standard URL type.
            lib: ["ES2023", "DOM"],
            module: "NodeNext",
            moduleResolution: "NodeNext",
            strict: true,
            skipLibCheck: false,
            noEmit: true,
            types: [],
            paths: { "@zinn-dev/core": [join(outputDirectory, "index.d.ts")] },
          },
          files: ["consumer.mts"],
        }),
      );
      const checkedFiles = run([
        "bunx",
        "--no-install",
        "tsc",
        "-p",
        consumerConfig,
        "--listFiles",
      ]);
      expect(checkedFiles).not.toContain("bun-types");
      expect(checkedFiles).not.toContain("@types/bun");
      expect(checkedFiles).not.toContain("@types/node");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  BUILD_CHECK_TIMEOUT_MS,
);
