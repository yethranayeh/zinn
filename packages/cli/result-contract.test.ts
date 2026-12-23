import type {
  Column,
  CommentWithKey,
  Label,
  Project,
  TaskRelation,
  TaskWithKey,
} from "../core/src/types";
import type { ResultSchemaName } from "./src/result-schemas";
import type { ParsedRoute } from "./src/types";

import { relationTypeSchema } from "@zinn-dev/core";
import Ajv from "ajv";
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { homeEnvironment, TEST_ENVIRONMENT } from "../../scripts/test-isolation.ts";
import { createBaseline } from "../core/src/migrations/baseline";
import { openDatabase } from "../core/src/sqlite/bun";
import { generateResultSchemas } from "./src/result-schemas";
import { selectResult as selectDeclaredResult } from "./src/results";
import { parseRoutes } from "./src/routes/router";
import { routes } from "./src/routes/routes";
import { createEmptyDatabase, stubNpx } from "./test-helpers";
import { runCli, runCliInTerminal } from "./testing";

const root = mkdtempSync(join(tmpdir(), "zinn-result-contract-"));
const seed = join(root, "seed");
const commands = parseRoutes(routes);
const document = generateResultSchemas();
const ajv = new Ajv({ strict: true, allowUnionTypes: true });
ajv.addSchema(document, "results");
let backupPath: string;
let commentKey: string;
let eventId: string;

function invoke(directory: string, args: Array<string>, extraEnv: Record<string, string> = {}) {
  return runCli([...args, "--json"], {
    cwd: root,
    env: {
      ...TEST_ENVIRONMENT,
      ...extraEnv,
      ZINN_DIR: directory,
      AI_AGENT: "contract-test",
      FORCE_COLOR: "0",
      ZINN_DEBUG: undefined,
      DEBUG: undefined,
    },
  });
}
async function success(directory: string, args: Array<string>) {
  const result = await invoke(directory, args);
  expect(result.code, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}
// A json-lines command prints nothing until another process commits, so tasks are created until a line arrives.
const STREAM_PROBES = 10;
const STREAM_PROBE_WAIT_MS = 2_500;
/** The first document of a result that prints one document per line and runs until stopped */
async function firstStreamedDocument(directory: string, args: Array<string>) {
  const proc = Bun.spawn(["bun", join(import.meta.dir, "index.ts"), ...args, "--json"], {
    cwd: root,
    env: { ...TEST_ENVIRONMENT, ZINN_DIR: directory, AI_AGENT: "contract-test", FORCE_COLOR: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });
  let stdout = "";
  const reading = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      stdout += decoder.decode(chunk, { stream: true });
    }
  })();

  try {
    for (let probe = 0; probe < STREAM_PROBES && !stdout.includes("\n"); probe++) {
      await success(directory, ["task", "create", "APP", "--title", "Streamed"]);
      const deadline = Date.now() + STREAM_PROBE_WAIT_MS;
      while (!stdout.includes("\n") && Date.now() < deadline) {
        await Bun.sleep(50);
      }
    }
  } finally {
    proc.kill("SIGKILL");
    await proc.exited;
    await reading;
  }

  expect(stdout, await new Response(proc.stderr).text()).toContain("\n");
  return JSON.parse(stdout.split("\n")[0]!);
}
type JsonSchema = Record<string, any>;
function resolveSchema(schema: JsonSchema): JsonSchema {
  let current = schema;
  while (typeof current.$ref === "string") {
    current = document.definitions[current.$ref.split("/").at(-1)!]!;
  }
  return current;
}
function fitsObjectSchema(schema: JsonSchema, value: Record<string, unknown>) {
  const resolved = resolveSchema(schema);
  if (!resolved.properties) {
    return false;
  }
  const keys = Object.keys(value);
  const required: Array<string> = resolved.required ?? [];
  const allowsOtherKeys = resolved.additionalProperties !== false;
  return (
    required.every((key) => keys.includes(key)) &&
    (allowsOtherKeys || keys.every((key) => key in resolved.properties))
  );
}
/** Paths of produced objects whose keys are not in their schema's property order */
function keyOrderMismatches(schema: JsonSchema, value: unknown, path = "$"): Array<string> {
  const resolved = resolveSchema(schema);
  const branches: Array<JsonSchema> | undefined = resolved.anyOf ?? resolved.oneOf;
  if (branches) {
    const isPlainObject = value !== null && typeof value === "object" && !Array.isArray(value);
    const branch = branches.find((candidate) =>
      isPlainObject
        ? fitsObjectSchema(candidate, value as Record<string, unknown>)
        : Array.isArray(value) === (resolveSchema(candidate).type === "array"),
    );
    return branch ? keyOrderMismatches(branch, value, path) : [];
  }
  if (Array.isArray(value)) {
    const items = resolved.items;
    if (!items) {
      return [];
    }
    return value.flatMap((item, index) =>
      keyOrderMismatches(
        Array.isArray(items) ? (items[index] ?? {}) : items,
        item,
        `${path}[${index}]`,
      ),
    );
  }
  if (value === null || typeof value !== "object" || !resolved.properties) {
    return [];
  }
  const schemaOrder = Object.keys(resolved.properties);
  const produced = Object.keys(value).filter((key) => schemaOrder.includes(key));
  const expected = schemaOrder.filter((key) => key in value);
  const here =
    produced.join() === expected.join()
      ? []
      : [`${path}: ${produced.join(",")} (schema: ${expected.join(",")})`];
  return [
    ...here,
    ...produced.flatMap((key) =>
      keyOrderMismatches(
        resolved.properties[key],
        (value as Record<string, unknown>)[key],
        `${path}.${key}`,
      ),
    ),
  ];
}
function fixtureDirectory(empty = false) {
  const directory = mkdtempSync(join(root, "case-"));
  if (!empty) {
    mkdirSync(join(directory, "data"));
    copyFileSync(backupPath, join(directory, "data", "zinn.sqlite"));
  }
  return directory;
}
function editFixture(directory: string, sql: string) {
  const db = new Database(join(directory, "data", "zinn.sqlite"));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

function readEntityRows(directory: string) {
  const db = new Database(join(directory, "data", "zinn.sqlite"), { readonly: true });
  try {
    return {
      projects: db.query<Project, []>("SELECT * FROM project").all(),
      columns: db.query<Column, []>("SELECT * FROM project_column").all(),
      tasks: db
        .query<TaskWithKey, []>(`
        SELECT task.*, project.key || '-' || task.number AS key
        FROM task JOIN project ON project.id = task.project_id
      `)
        .all(),
      comments: db
        .query<CommentWithKey, []>(`
        SELECT comment.*, project.key || '-' || task.number || '#' || comment.number AS key
        FROM comment JOIN task ON task.id = comment.task_id
        JOIN project ON project.id = task.project_id
      `)
        .all(),
      labels: db.query<Label, []>("SELECT * FROM label").all(),
      relations: db.query<TaskRelation, []>("SELECT * FROM task_relations").all(),
      attachments: db
        .query<{ task_id: string; label_id: string }, []>("SELECT * FROM task_label")
        .all(),
    };
  } finally {
    db.close();
  }
}

function expectEntityIds(
  schema: ResultSchemaName,
  value: any,
  rows: ReturnType<typeof readEntityRows>,
) {
  if (value === null) {
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      expectEntityIds(schema, item, rows);
    }
    return;
  }

  if (schema === "TaskBlame") {
    const stored = rows.tasks.find((task) => task.id === value.task.id)!;
    expect(value.task).toEqual({ id: stored.id, key: stored.key });
    expect(value.fields.title.value).toBe(stored.title);
    expect(value.fields.column.value.id).toBe(stored.column_id);
    for (const entry of value.relations) {
      expect(rows.relations.some((relation) => relation.id === entry.id)).toBe(true);
    }
    return;
  }
  expect(Object.keys(value)[0]).toBe("id");
  switch (schema) {
    case "Task":
    case "TaskList":
    case "TaskSearchResults":
    case "NextTask":
    case "TaskDetail":
    case "TaskDetailHistory":
    case "TaskChange":
    case "TaskChanges": {
      const stored = rows.tasks.find((task) => task.key === value.key)!;
      expect(stored).toBeDefined();
      expect(value).toMatchObject({
        id: stored.id,
        project_id: stored.project_id,
        column_id: stored.column_id,
        due_at: stored.due_at,
        created_at: stored.created_at,
        updated_at: stored.updated_at,
      });
      expect(rows.columns.find((column) => column.id === value.column_id)?.name).toBe(value.column);
      expect(value.label_ids).toEqual(
        value.labels.map((name: string) => rows.labels.find((label) => label.name === name)!.id),
      );
      expect([...value.label_ids].sort()).toEqual(
        rows.attachments
          .filter((entry) => entry.task_id === stored.id)
          .map((entry) => entry.label_id)
          .sort(),
      );
      for (const relation of value.relations ?? []) {
        expectEntityIds("Relation", relation, rows);
      }
      for (const comment of value.comments ?? []) {
        expectEntityIds("Comment", comment, rows);
      }
      break;
    }
    case "Project":
    case "ProjectChange":
    case "ProjectList":
    case "ProjectView": {
      expect(value.id).toBe(rows.projects.find((project) => project.key === value.key)!.id);
      for (const column of value.columns ?? []) {
        expectEntityIds("ColumnTaskCount", column, rows);
        expect(rows.columns.find((entry) => entry.id === column.id)!.project_id).toBe(value.id);
      }
      break;
    }
    case "Column":
    case "ColumnChange":
    case "ColumnList":
    case "ColumnTaskCount": {
      const stored = rows.columns.find((column) => column.id === value.id)!;
      expect(stored).toBeDefined();
      expect(value.name).toBe(stored.name);
      if (schema === "Column" || schema === "ColumnChange") {
        expect(value.project_id).toBe(stored.project_id);
        expect(value.project).toBe(
          rows.projects.find((project) => project.id === stored.project_id)!.key,
        );
      }
      break;
    }
    case "Label":
    case "LabelChange":
    case "LabelList": {
      expect(value.id).toBe(rows.labels.find((label) => label.name === value.name)!.id);
      break;
    }
    case "Comment":
    case "CommentChange":
    case "CommentList": {
      const stored = rows.comments.find((comment) => comment.key === value.key)!;
      expect(value).toMatchObject({ id: stored.id, task_id: stored.task_id });
      break;
    }
    case "Relation":
    case "RelationList": {
      const stored = rows.relations.find((relation) => relation.id === value.id)!;
      expect(stored).toBeDefined();
      expect(value.type).toBe(stored.relation_type);
      expect([stored.source_task_id, stored.target_task_id]).toContain(value.task.id);
      expect(Object.keys(value.task)[0]).toBe("id");
      const task = rows.tasks.find((task) => task.key === value.task.key)!;
      expect(value.task).toMatchObject({
        id: task.id,
        project_id: task.project_id,
        column_id: task.column_id,
      });
      break;
    }
    case "RelationChange": {
      const stored = rows.relations.find((relation) => relation.id === value.id)!;
      expect(stored).toBeDefined();
      expect(value.type).toBe(stored.relation_type);
      expect(value.source_task_id).toBe(rows.tasks.find((task) => task.key === value.source)!.id);
      expect(value.target_task_id).toBe(rows.tasks.find((task) => task.key === value.target)!.id);
      expect([value.source_task_id, value.target_task_id].sort()).toEqual(
        [stored.source_task_id, stored.target_task_id].sort(),
      );
      break;
    }
    default: {
      throw new Error(`No entity identity check for ${schema}`);
    }
  }
}

beforeAll(async () => {
  mkdirSync(seed);
  await success(seed, ["project", "create", "APP"]);
  await success(seed, ["label", "create", "bug", "--color", "red"]);
  await success(seed, ["task", "create", "APP", "--title", "Alpha", "--label", "bug"]);
  await success(seed, [
    "task",
    "create",
    "APP",
    "--title",
    "Beta",
    "--priority",
    "high",
    "--description",
    "Details",
  ]);
  commentKey = (await success(seed, ["task", "comment", "create", "APP-1", "--text", "A comment"]))
    .key;
  await success(seed, ["task", "relation", "create", "APP-1", "APP-2", "--type", "dependency"]);
  await success(seed, ["task", "order", "APP-1", "bottom"]);
  eventId = (await success(seed, ["activity", "list"]))[0].id;
  backupPath = (await success(seed, ["backup"])).path;
}, 15000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Fixture = {
  schema: ResultSchemaName;
  args: Array<string>;
  empty?: boolean;
  prepare?: (directory: string) => void | Promise<void>;
  check?: (value: any) => void;
  /** Extra environment for a command that runs another program, such as a stub on PATH */
  env?: (directory: string) => Record<string, string>;
};

// An agent holds a claim through its session.
const contractSession = { ZINN_SESSION_ID: "contract-session" };
async function claimAsContractSession(directory: string) {
  const result = await invoke(
    directory,
    ["task", "claim", "APP-1", "--lease", "30m"],
    contractSession,
  );
  expect(result.code, result.stderr).toBe(0);
}

const fixtures: Record<string, Array<Fixture>> = {
  capabilities: [{ schema: "Capabilities", args: [] }],
  whoami: [{ schema: "Actor", args: [] }],
  "skill install": [
    { schema: "SkillInstall", args: [], empty: true, env: (directory) => stubNpx(directory).env },
  ],
  "skill status": [
    // Each case reads its own folder as HOME, so no other test's skill copy shows up.
    {
      schema: "SkillStatus",
      args: [],
      empty: true,
      env: (directory) => homeEnvironment(directory),
      check: (v) => expect(v.copies).toEqual([]),
    },
    {
      schema: "SkillStatus",
      args: [],
      empty: true,
      env: (directory) => homeEnvironment(directory),
      prepare: (directory) => {
        mkdirSync(join(directory, ".agents", "skills", "zinn"), { recursive: true });
        writeFileSync(
          join(directory, ".agents", "skills", "zinn", "SKILL.md"),
          '---\nname: zinn\nmetadata:\n  zinn-cli-reviewed-version: "0.0.1"\n---\n',
        );
      },
      check: (v) =>
        expect(v.copies).toMatchObject([
          { scope: "home", reviewedVersion: "0.0.1", matches: false },
        ]),
    },
  ],
  "skill uninstall": [
    { schema: "SkillUninstall", args: [], empty: true, env: (directory) => stubNpx(directory).env },
  ],
  "project create": [{ schema: "Project", args: ["NEW"] }],
  "project list": [
    { schema: "ProjectList", args: [] },
    { schema: "ProjectList", args: [], empty: true, prepare: createEmptyDatabase },
  ],
  "project view": [{ schema: "ProjectView", args: ["APP"] }],
  "project edit": [
    {
      schema: "ProjectChange",
      args: ["APP", "--name", "Renamed"],
      check: (v) => expect(v.changed).toBe(true),
    },
    {
      schema: "ProjectChange",
      args: ["APP", "--name", "APP"],
      check: (v) => expect(v.changed).toBe(false),
    },
  ],
  "project delete": [{ schema: "Project", args: ["APP", "--yes"] }],
  "project column create": [
    { schema: "Column", args: ["APP", "New column", "--category", "todo"] },
  ],
  "project column list": [{ schema: "ColumnList", args: ["APP"] }],
  "project column delete": [{ schema: "Column", args: ["APP", "Review", "--yes"] }],
  "project column edit": [
    // First, so the confirmation check sees a change that asks: Backlog holds tasks.
    {
      schema: "ColumnChange",
      args: ["APP", "Backlog", "--category", "todo", "--yes"],
      check: (v) => expect(v.category).toBe("todo"),
    },
    {
      schema: "ColumnChange",
      args: ["APP", "Backlog", "--name", "Ideas"],
      check: (v) => expect(v.changed).toBe(true),
    },
    {
      schema: "ColumnChange",
      args: ["APP", "Backlog", "--name", "Backlog"],
      check: (v) => expect(v.changed).toBe(false),
    },
  ],
  "project column order": [
    {
      schema: "ColumnChange",
      args: ["APP", "Backlog", "last"],
      check: (v) => expect(v.changed).toBe(true),
    },
    {
      schema: "ColumnChange",
      args: ["APP", "Backlog", "first"],
      check: (v) => expect(v.changed).toBe(false),
    },
  ],
  "task create": [{ schema: "Task", args: ["APP", "--title", "New task"] }],
  "task list": [
    { schema: "TaskList", args: ["APP"] },
    {
      schema: "TaskList",
      args: ["APP", "--column", "Review"],
      check: (value) => expect(value).toEqual([]),
    },
    {
      schema: "TaskList",
      args: ["APP", "--archived"],
      prepare: async (dir) => {
        await success(dir, ["task", "archive", "APP-1"]);
      },
    },
    {
      schema: "TaskList",
      args: ["APP", "--all"],
      prepare: async (dir) => {
        await success(dir, ["task", "archive", "APP-1"]);
      },
    },
  ],
  "task search": [
    { schema: "TaskList", args: ["Alpha", "APP"] },
    { schema: "TaskList", args: ["Unmatched"] },
    { schema: "TaskSearchResults", args: ["Alpha", "APP", "--with-matches"] },
    { schema: "TaskSearchResults", args: ["Unmatched", "--with-matches"] },
  ],
  "task next": [
    { schema: "NextTask", args: ["APP"], check: (value) => expect(value.key).toBe("APP-2") },
    {
      schema: "NextTask",
      args: ["APP", "--column", "Done"],
      check: (value) => expect(value).toBeNull(),
    },
  ],
  "task view": [
    {
      schema: "TaskDetail",
      args: ["APP-1"],
      check: (value) => expect(Object.hasOwn(value, "activity")).toBe(false),
    },
    {
      schema: "TaskDetailHistory",
      args: ["APP-1", "--history"],
      check: (value) => {
        expect(value.activity.length).toBeGreaterThan(0);
        expect(value.activity[0].task_key).toBe("APP-1");
        const validate = ajv.getSchema("results#/definitions/TaskDetailHistory")!;
        const { task_key, ...withoutKey } = value.activity[0];
        expect(validate({ ...value, activity: [withoutKey] })).toBe(false);
      },
    },
    {
      schema: "TaskDetailHistory",
      args: ["APP-1", "--history"],
      prepare: (dir) => editFixture(dir, "DELETE FROM activity"),
      check: (value) => expect(value.activity).toEqual([]),
    },
  ],
  "task blame": [{ schema: "TaskBlame", args: ["APP-1"] }],
  "task edit": [
    {
      schema: "TaskChange",
      args: ["APP-1", "--title", "Edited"],
      check: (v) => expect(v.changed).toBe(true),
    },
    {
      schema: "TaskChange",
      args: ["APP-1", "--title", "Alpha"],
      check: (v) => expect(v.changed).toBe(false),
    },
  ],
  "task move": [
    { schema: "TaskChange", args: ["APP-1", "Done"], check: (v) => expect(v.changed).toBe(true) },
    {
      schema: "TaskChange",
      args: ["APP-1", "Backlog"],
      check: (v) => expect(v.changed).toBe(false),
    },
    { schema: "TaskChanges", args: ["APP-1", "APP-2", "Done"] },
    {
      schema: "TaskChanges",
      args: ["APP-1", "APP-1", "Done"],
      check: (v) => {
        expect(v).toHaveLength(2);
        expect(v.map((x: any) => x.key)).toEqual(["APP-1", "APP-1"]);
      },
    },
  ],
  "task order": [
    { schema: "TaskChange", args: ["APP-1", "top"], check: (v) => expect(v.changed).toBe(true) },
    {
      schema: "TaskChange",
      args: ["APP-1", "bottom"],
      check: (v) => expect(v.changed).toBe(false),
    },
    { schema: "TaskChange", args: ["APP-1", "before", "APP-2"] },
    { schema: "TaskChanges", args: ["APP-1", "APP-2", "top"] },
    {
      schema: "TaskChanges",
      args: ["APP-1", "APP-2", "after", "APP-3"],
      prepare: async (dir) => {
        await success(dir, ["task", "create", "APP", "--title", "Third"]);
      },
    },
  ],
  "task archive": [
    { schema: "TaskChange", args: ["APP-1"] },
    { schema: "TaskChanges", args: ["APP-1", "APP-2"] },
    { schema: "TaskChanges", args: ["APP-1", "APP-1"] },
    {
      schema: "TaskChange",
      args: ["APP-1"],
      prepare: async (dir) => {
        await success(dir, ["task", "archive", "APP-1"]);
      },
      check: (v) => expect(v.changed).toBe(false),
    },
  ],
  "task unarchive": [
    { schema: "TaskChange", args: ["APP-1"], check: (v) => expect(v.changed).toBe(false) },
    {
      schema: "TaskChange",
      args: ["APP-1"],
      prepare: async (dir) => {
        await success(dir, ["task", "archive", "APP-1"]);
      },
      check: (v) => expect(v.changed).toBe(true),
    },
    { schema: "TaskChanges", args: ["APP-1", "APP-2"] },
    { schema: "TaskChanges", args: ["APP-1", "APP-1"] },
  ],
  "task claim": [
    {
      schema: "TaskChange",
      args: ["APP-1", "--lease", "30m"],
      env: () => contractSession,
      check: (v) =>
        expect(v.claim).toMatchObject({
          state: "live",
          actor_session_id: contractSession.ZINN_SESSION_ID,
        }),
    },
  ],
  "task heartbeat": [
    {
      schema: "TaskChange",
      args: ["APP-1"],
      env: () => contractSession,
      prepare: claimAsContractSession,
      check: (v) => expect(v.changed).toBe(true),
    },
  ],
  "task release": [
    {
      schema: "TaskChange",
      args: ["APP-1"],
      env: () => contractSession,
      prepare: claimAsContractSession,
      check: (v) => expect(v.claim).toBeNull(),
    },
    {
      schema: "TaskChange",
      args: ["APP-1"],
      env: () => contractSession,
      check: (v) => expect(v.changed).toBe(false),
    },
  ],
  "task delete": [
    { schema: "Task", args: ["APP-1", "--yes"] },
    { schema: "TaskList", args: ["APP-1", "APP-2", "--yes"] },
  ],
  "task label add": [
    { schema: "TaskChange", args: ["APP-2", "bug"], check: (v) => expect(v.changed).toBe(true) },
    { schema: "TaskChange", args: ["APP-1", "bug"], check: (v) => expect(v.changed).toBe(false) },
  ],
  "task label remove": [
    { schema: "TaskChange", args: ["APP-1", "bug"], check: (v) => expect(v.changed).toBe(true) },
    { schema: "TaskChange", args: ["APP-2", "bug"], check: (v) => expect(v.changed).toBe(false) },
  ],
  "task relation create": [
    { schema: "RelationChange", args: ["APP-1", "APP-2", "--type", "related", "--yes"] },
  ],
  "task relation list": [{ schema: "RelationList", args: ["APP-1"] }],
  "task relation delete": [
    { schema: "RelationChange", args: ["APP-1", "APP-2", "--type", "dependency"] },
  ],
  "task comment create": [{ schema: "Comment", args: ["APP-1", "--text", "Another comment"] }],
  "task comment list": [
    { schema: "CommentList", args: ["APP-1"] },
    { schema: "CommentList", args: ["APP-2"] },
  ],
  "task comment view": [{ schema: "Comment", args: ["$comment"] }],
  "task comment edit": [
    {
      schema: "CommentChange",
      args: ["$comment", "--text", "Edited"],
      check: (v) => expect(v.changed).toBe(true),
    },
    {
      schema: "CommentChange",
      args: ["$comment", "--text", "A comment"],
      check: (v) => expect(v.changed).toBe(false),
    },
  ],
  "task comment delete": [{ schema: "Comment", args: ["$comment", "--yes"] }],
  "label create": [{ schema: "Label", args: ["new-label", "--color", "blue"] }],
  "label list": [
    { schema: "LabelList", args: [] },
    { schema: "LabelList", args: [], empty: true, prepare: createEmptyDatabase },
  ],
  "label view": [{ schema: "Label", args: ["bug"] }],
  "label edit": [
    {
      schema: "LabelChange",
      args: ["bug", "--color", "green"],
      check: (v) => expect(v.changed).toBe(true),
    },
    {
      schema: "LabelChange",
      args: ["bug", "--color", "red"],
      check: (v) => expect(v.changed).toBe(false),
    },
  ],
  "label delete": [{ schema: "Label", args: ["bug", "--yes"] }],
  "activity list": [
    { schema: "ActivityList", args: [] },
    { schema: "ActivityList", args: ["--task", "APP-999", "--show-deleted"] },
    { schema: "Activity", args: ["--follow"] },
    {
      schema: "ActivityListWithMatches",
      args: ["--changed-text", "Alpha", "--with-matches"],
      check: (v) => {
        expect(v.length).toBeGreaterThan(0);
        expect(v.every((event: any) => event.matches.length > 0)).toBe(true);
      },
    },
    {
      schema: "ActivityWithMatches",
      args: ["--follow", "--changed-text", "Streamed", "--with-matches"],
      check: (v) => expect(v.matches[0].query).toBe("Streamed"),
    },
  ],
  "activity wait": [
    { schema: "Activity", args: [] },
    {
      schema: "ActivityWithMatches",
      args: ["--changed-text", "Streamed", "--with-matches"],
      check: (v) => expect(v.matches[0].query).toBe("Streamed"),
    },
  ],
  "activity view": [{ schema: "Activity", args: ["$event"] }],
  backup: [{ schema: "Backup", args: [] }],
  restore: [
    {
      schema: "Restore",
      args: ["$backup", "--yes"],
      check: (v) => expect(typeof v.backupPath).toBe("string"),
    },
    {
      schema: "Restore",
      args: ["$backup", "--yes"],
      empty: true,
      check: (v) => {
        expect(v.previousVersion).toBe(0);
        expect(v.backupPath).toBeNull();
      },
    },
  ],
  migrate: [
    {
      schema: "Migrate",
      args: [],
      check: (v) => {
        expect(v.changed).toBe(false);
        expect(v.backupPath).toBeNull();
      },
    },
    {
      schema: "Migrate",
      args: [],
      empty: true,
      prepare: (dir) => {
        mkdirSync(join(dir, "data"));
        const db = openDatabase(join(dir, "data", "zinn.sqlite"));
        try {
          createBaseline(db);
          db.exec("PRAGMA user_version = 1");
        } finally {
          db.close();
        }
      },
      check: (v) => {
        expect(v.changed).toBe(true);
        expect(typeof v.backupPath).toBe("string");
      },
    },
  ],
  reindex: [{ schema: "Reindex", args: [] }],
  doctor: [{ schema: "Doctor", args: [], check: (v) => expect(v.ok).toBe(true) }],
  info: [
    { schema: "Info", args: [] },
    { schema: "Info", args: [], empty: true },
    {
      schema: "Info",
      args: [],
      env: () => ({ ZINN_NO_TELEMETRY: "1", DO_NOT_TRACK: "1" }),
      check: (v) =>
        expect(v.telemetry).toMatchObject({
          mode: "off",
          source: "ZINN_NO_TELEMETRY",
          settingsPath: null,
        }),
    },
    {
      schema: "Info",
      args: [],
      prepare: (dir) => writeFileSync(join(dir, "settings.json"), "{"),
      check: (v) => expect(v.settingsFiles.some((file: any) => file.state === "error")).toBe(true),
    },
    {
      schema: "Info",
      args: [],
      prepare: (dir) =>
        writeFileSync(
          join(dir, "settings.json"),
          JSON.stringify({ defaultProject: "APP", storage: { directory: "unused" } }),
        ),
    },
    {
      schema: "Info",
      args: [],
      prepare: (dir) =>
        writeFileSync(
          join(dir, "settings.json"),
          JSON.stringify({ telemetry: { mode: "off", maxMegabytes: 5 } }),
        ),
      check: (v) =>
        expect(v.telemetry).toMatchObject({ mode: "off", source: "settings", maxMegabytes: 5 }),
    },
    {
      schema: "Info",
      args: [],
      prepare: (dir) =>
        writeFileSync(
          join(dir, "settings.json"),
          JSON.stringify({ telemetry: { maxMegabytes: 0 } }),
        ),
      check: (v) => expect(v.telemetry).toMatchObject({ mode: null, maxMegabytes: null }),
    },
    {
      schema: "Info",
      args: [],
      prepare: (dir) => writeFileSync(join(dir, "data", "zinn.sqlite"), "not a database"),
      check: (v) => expect(v.database.error).not.toBeNull(),
    },
  ],
};

function selectResult(route: ParsedRoute, args: Array<string>) {
  const selected = selectDeclaredResult(route, args);
  expect(selected).toBeDefined();
  return selected!;
}

test("execution fixtures cover exactly every declared route and result variant", () => {
  expect(Object.keys(fixtures).sort()).toEqual(commands.map((route) => route.command).sort());
  for (const route of commands) {
    expect(route.results.length).toBeGreaterThan(0);
    const expected = route.results.map((result) => JSON.stringify(result)).sort();
    const actual = [
      ...new Set(
        fixtures[route.command]!.map((fixture) => {
          const result = selectResult(route, fixture.args);
          expect(result.schemaRef).toBe(`#/schemas/definitions/${fixture.schema}`);
          return JSON.stringify(result);
        }),
      ),
    ].sort();
    expect(actual).toEqual(expected);
  }
});

for (const route of commands) {
  for (const [index, fixture] of (fixtures[route.command] ?? []).entries()) {
    test(`${route.command}: ${fixture.schema} wire result ${index + 1}`, async () => {
      const directory = fixtureDirectory(fixture.empty);
      await fixture.prepare?.(directory);
      const replacements: Record<string, string> = {
        $comment: commentKey,
        $event: eventId,
        $backup: backupPath,
      };
      const args = fixture.args.map((arg) => replacements[arg] ?? arg);
      const descriptor = selectResult(route, args);
      const hasEntities = ["project", "task", "label"].includes(route.command.split(" ")[0]!);
      const deletedRows =
        hasEntities && route.effects.domain === "delete" ? readEntityRows(directory) : undefined;
      let value: any;
      if (descriptor.mode === "json-lines") {
        value = await firstStreamedDocument(directory, [...route.command.split(" "), ...args]);
      } else {
        const result = await invoke(
          directory,
          [...route.command.split(" "), ...args],
          fixture.env?.(directory),
        );
        expect(result.code, result.stderr).toBe(0);
        value = JSON.parse(result.stdout);
      }
      const ref = descriptor.schemaRef.replace("#/schemas/", "results#/");
      const validate = ajv.getSchema(ref)!;
      expect(validate(value), JSON.stringify(validate.errors)).toBe(true);
      expect(keyOrderMismatches({ $ref: descriptor.schemaRef }, value)).toEqual([]);
      fixture.check?.(value);
      if (hasEntities) {
        expectEntityIds(fixture.schema, value, deletedRows ?? readEntityRows(directory));
      }
      const item = Array.isArray(value) ? value[0] : value;
      if (item !== undefined && item !== null) {
        const replaceItem = (replacement: unknown) =>
          Array.isArray(value) ? [replacement, ...value.slice(1)] : replacement;
        expect(validate(replaceItem({ ...item, unexpectedProperty: true }))).toBe(false);
        for (const field of Object.keys(item)) {
          const omitted = { ...item };
          delete omitted[field];
          expect(validate(replaceItem(omitted)), field).toBe(false);
        }
      }
    });
  }
}

test("entity identities survive renames and distinguish recreated handles", async () => {
  const directory = fixtureDirectory(true);
  const project = await success(directory, ["project", "create", "APP"]);
  const alpha = await success(directory, ["label", "create", "alpha"]);
  const zeta = await success(directory, ["label", "create", "zeta"]);
  const task = await success(directory, [
    "task",
    "create",
    "APP",
    "--title",
    "Identity",
    "--label",
    "zeta",
    "--label",
    "alpha",
  ]);
  const column = (await success(directory, ["project", "column", "list", "APP"]))[0];
  expect(task).toMatchObject({ project_id: project.id, column_id: column.id });
  expect(task.label_ids).toEqual(
    task.labels.map((name: string) => ({ alpha, zeta })[name as "alpha" | "zeta"].id),
  );

  expect(
    (await success(directory, ["project", "edit", "APP", "--name", "Renamed project"])).id,
  ).toBe(project.id);
  expect(
    (await success(directory, ["project", "column", "edit", "APP", column.name, "--name", "Ideas"]))
      .id,
  ).toBe(column.id);
  expect((await success(directory, ["label", "edit", "zeta", "--name", "renamed"])).id).toBe(
    zeta.id,
  );
  const viewed = await success(directory, ["task", "view", task.key]);
  expect(viewed).toMatchObject({
    id: task.id,
    project_id: project.id,
    column_id: column.id,
    column: "Ideas",
  });
  expect(viewed.labels).toContain("renamed");
  const labelsByName = new Map([
    ["alpha", alpha.id],
    ["renamed", zeta.id],
  ]);
  expect(viewed.label_ids).toEqual(viewed.labels.map((name: string) => labelsByName.get(name)));
  expectEntityIds("TaskDetail", viewed, readEntityRows(directory));

  const comment = await success(directory, [
    "task",
    "comment",
    "create",
    task.key,
    "--text",
    "Identity comment",
  ]);
  for (const args of [
    ["task", "comment", "view", comment.key],
    ["task", "comment", "edit", comment.key, "--text", "Edited comment"],
    ["task", "comment", "delete", comment.key, "--yes"],
  ]) {
    expect(await success(directory, args)).toMatchObject({ id: comment.id, task_id: task.id });
  }
  const activity = await success(directory, ["activity", "list", "--task-id", task.id]);
  expect(activity.length).toBeGreaterThan(0);
  expect(activity.every((event: any) => event.entity_id === task.id)).toBe(true);

  expect((await success(directory, ["label", "delete", "renamed", "--yes"])).id).toBe(zeta.id);
  expect((await success(directory, ["label", "create", "renamed"])).id).not.toBe(zeta.id);
  expect((await success(directory, ["project", "delete", "APP", "--yes"])).id).toBe(project.id);
  const recreatedProject = await success(directory, ["project", "create", "APP"]);
  expect(recreatedProject.id).not.toBe(project.id);
  const recreatedTask = await success(directory, [
    "task",
    "create",
    "APP",
    "--title",
    "New identity",
  ]);
  expect(recreatedTask.key).toBe(task.key);
  expect(recreatedTask.id).not.toBe(task.id);
  expect(recreatedTask.column_id).not.toBe(column.id);
  expect(recreatedTask.project_id).toBe(recreatedProject.id);
});

test.each(relationTypeSchema.options)(
  "%s relation identity is consistent from both ends and through deletion",
  async (type) => {
    const directory = fixtureDirectory();
    await success(directory, ["project", "create", "OTHER"]);
    const other = await success(directory, ["task", "create", "OTHER", "--title", "Other project"]);
    const app = await success(directory, ["task", "view", "APP-2"]);
    await success(directory, ["task", "archive", other.key]);
    const [source, target] = type === "related" ? [other, app] : [app, other];
    const created = await success(directory, [
      "task",
      "relation",
      "create",
      source.key,
      target.key,
      "--type",
      type,
    ]);
    expect(created).toMatchObject({
      source: source.key,
      source_task_id: source.id,
      target: target.key,
      target_task_id: target.id,
    });
    expectEntityIds("RelationChange", created, readEntityRows(directory));
    if (type === "related") {
      const stored = readEntityRows(directory).relations.find(
        (relation) => relation.id === created.id,
      )!;
      expect(stored.source_task_id).toBe(target.id);
      expect(stored.target_task_id).toBe(source.id);
    }

    for (const [viewed, connected] of [
      [app, other],
      [other, app],
    ]) {
      const listed = (await success(directory, ["task", "relation", "list", viewed.key])).find(
        (relation: any) => relation.id === created.id,
      );
      expect(listed).toMatchObject({
        id: created.id,
        type,
        task: {
          id: connected.id,
          key: connected.key,
          project_id: connected.project_id,
          column_id: connected.column_id,
        },
      });
      expect((await success(directory, ["task", "view", viewed.key])).relations).toContainEqual(
        listed,
      );
      expectEntityIds("Relation", listed, readEntityRows(directory));
    }

    const [deleteSource, deleteTarget] = type === "related" ? [target, source] : [source, target];
    const deleted = await success(directory, [
      "task",
      "relation",
      "delete",
      deleteSource.key,
      deleteTarget.key,
      "--type",
      type,
    ]);
    expect(deleted).toMatchObject({
      id: created.id,
      source: deleteSource.key,
      source_task_id: deleteSource.id,
      target: deleteTarget.key,
      target_task_id: deleteTarget.id,
    });
    expect(readEntityRows(directory).relations.some((relation) => relation.id === created.id)).toBe(
      false,
    );
  },
);

for (const route of commands) {
  for (const alias of route.aliases) {
    test(`${alias.join(" ")}: canonical results, errors and confirmations`, async () => {
      const fixture = fixtures[route.command]![0]!;
      const directory = fixtureDirectory(fixture.empty);
      await fixture.prepare?.(directory);
      const replacements: Record<string, string> = {
        $comment: commentKey,
        $event: eventId,
        $backup: backupPath,
      };
      const args = fixture.args.map((arg) => replacements[arg] ?? arg);
      const canonicalPath = route.command.split(" ");
      const invalid = await invoke(directory, [...canonicalPath, "--unknown"]);
      expect(invalid.code).toBe(1);
      expect(await invoke(directory, [...alias, "--unknown"])).toEqual(invalid);

      if (route.confirmation.kind !== "none") {
        const withoutYes = args.filter((arg) => arg !== "--yes");
        for (const flags of [[], ["--json"]]) {
          const options = {
            cwd: root,
            env: { ...TEST_ENVIRONMENT, ZINN_DIR: directory, FORCE_COLOR: "0" },
          };
          const canonicalRefusal = await runCli(
            [...canonicalPath, ...withoutYes, ...flags],
            options,
          );
          expect(canonicalRefusal.code).toBe(1);
          expect(await runCli([...alias, ...withoutYes, ...flags], options)).toEqual(
            canonicalRefusal,
          );
        }
      }

      if (route.effects.domain === "read") {
        const options = {
          cwd: root,
          env: { ...TEST_ENVIRONMENT, ZINN_DIR: directory, FORCE_COLOR: "0" },
        };
        const canonicalText = await runCli([...canonicalPath, ...args], options);
        expect(canonicalText.code, canonicalText.stderr).toBe(0);
        expect(await runCli([...alias, ...args], options)).toEqual(canonicalText);
        expect(await invoke(directory, [...alias, ...args])).toEqual(
          await invoke(directory, [...canonicalPath, ...args]),
        );
      }

      const value = await success(directory, [...alias, ...args]);
      const descriptor = selectResult(route, args);
      const validate = ajv.getSchema(descriptor.schemaRef.replace("#/schemas/", "results#/"))!;
      expect(validate(value), JSON.stringify(validate.errors)).toBe(true);
      fixture.check?.(value);
    });
  }
}

test("alias words stay literal in project keys and task titles", async () => {
  const directory = fixtureDirectory(true);
  await success(directory, ["project", "new", "rm"]);
  const created = await success(directory, ["task", "new", "rm", "--title", "show"]);
  expect(created.title).toBe("show");
  const listed = await invoke(directory, ["task", "list", "rm"]);
  expect(listed.code, listed.stderr).toBe(0);
  expect(JSON.parse(listed.stdout).map((task: { key: string }) => task.key)).toEqual([created.key]);
  expect(await invoke(directory, ["task", "ls", "rm"])).toEqual(listed);
});

test("unselected synonyms and aliases without a matching command stay unknown", async () => {
  const directory = fixtureDirectory(true);
  for (const args of [
    ["show", "APP-1"],
    ["task", "read", "APP-1"],
    ["task", "mv", "APP-1", "Done"],
    ["task", "add", "APP"],
    ["task", "remove", "APP-1"],
    ["task", "label", "rm", "APP-1", "bug"],
  ]) {
    const result = await invoke(directory, args);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: "invalid_input",
      details: { argument: "command" },
    });
  }
});

test("unknown stored vocabularies satisfy generated output schemas", async () => {
  const directory = fixtureDirectory();
  editFixture(
    directory,
    `
    UPDATE task SET priority = 'future-priority';
    UPDATE label SET color = 'future-color';
    UPDATE task_relations SET relation_type = 'future-relation';
    UPDATE activity SET actor_kind = 'future-actor', entity_type = 'future-entity', action = 'future-action';
  `,
  );
  const cases = [
    { args: ["task", "list", "APP"], schema: "TaskList", fields: { priority: "future-priority" } },
    {
      args: ["task", "move", "APP-1", "Done"],
      schema: "TaskChange",
      fields: { priority: "future-priority" },
    },
    { args: ["label", "list"], schema: "LabelList", fields: { color: "future-color" } },
    {
      args: ["task", "relation", "list", "APP-1"],
      schema: "RelationList",
      fields: { type: "future-relation" },
    },
    {
      args: ["activity", "view", eventId],
      schema: "Activity",
      fields: {
        actor_kind: "future-actor",
        entity_type: "future-entity",
        action: "future-action",
      },
    },
  ];
  for (const { args, schema, fields } of cases) {
    const value = await success(directory, args);
    const validate = ajv.getSchema(`results#/definitions/${schema}`)!;
    expect(validate(value), JSON.stringify(validate.errors)).toBe(true);
    expect(Array.isArray(value) ? value[0] : value).toMatchObject(fields);
  }
});

test("newer database activity columns stay out of list, view and task history", async () => {
  const directory = fixtureDirectory();
  editFixture(
    directory,
    `
    ALTER TABLE activity ADD COLUMN future_column TEXT DEFAULT 'future';
    PRAGMA user_version = 999;
  `,
  );
  const cases = [
    { args: ["activity", "list"], schema: "ActivityList" },
    { args: ["activity", "view", eventId], schema: "Activity" },
    { args: ["task", "view", "APP-1", "--history"], schema: "TaskDetailHistory" },
  ];
  for (const { args, schema } of cases) {
    const value = await success(directory, args);
    const validate = ajv.getSchema(`results#/definitions/${schema}`)!;
    expect(validate(value), JSON.stringify(validate.errors)).toBe(true);
    const events = Array.isArray(value) ? value : (value.activity ?? [value]);
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(Object.hasOwn(event, "future_column")).toBe(false);
    }
  }
});

test("confirmation refusals and representative failures use the shared error schema", async () => {
  const directory = fixtureDirectory();
  writeFileSync(join(directory, "settings.json"), JSON.stringify({ defaultProject: "APP" }));
  for (const args of [
    ["task", "delete", "APP-1"],
    ["project", "delete", "APP"],
    ["project", "delete", "--yes"],
    ["label", "delete", "bug"],
    ["task", "comment", "delete", commentKey],
    ["restore", backupPath],
    ["task", "view", "APP-999"],
    ["task", "create", "APP", "--title", "X", "--priority", "wrong"],
    ["task", "view", "--unknown"],
    ["migrate", "extra"],
  ]) {
    const result = await invoke(directory, args);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(ajv.getSchema("results#/definitions/ErrorEnvelope")!(JSON.parse(result.stderr))).toBe(
      true,
    );
  }
  expect((await success(directory, ["task", "view", "APP-1"])).title).toBe("Alpha");
  expect(await success(directory, ["label", "list"])).toHaveLength(1);
});

test("info with unresolved storage still produces a valid successful report", async () => {
  const directory = fixtureDirectory(true);
  const home = join(directory, "home");
  const cwd = join(directory, "repo");
  mkdirSync(home);
  mkdirSync(join(cwd, ".git"), { recursive: true });
  writeFileSync(join(cwd, "zinn.local.json"), "{");
  const result = await runCli(["info", "--json"], {
    cwd,
    env: {
      ...TEST_ENVIRONMENT,
      ...homeEnvironment(home),
      ZINN_DIR: undefined,
      ZINN_DEBUG: undefined,
      DEBUG: undefined,
    },
  });
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  const report = JSON.parse(result.stdout);
  expect(report.storage.directory).toBeNull();
  expect(report.database.state).toBe("unavailable");
  expect(ajv.getSchema("results#/definitions/Info")!(report)).toBe(true);
});

test.serial("a declined text confirmation succeeds and preserves the task", async () => {
  const directory = fixtureDirectory();
  const result = await runCliInTerminal(["task", "delete", "APP-1"], {
    cwd: root,
    env: { ...TEST_ENVIRONMENT, ZINN_DIR: directory },
    input: "n\n",
    inputWhen: "[y/N]",
  });
  expect(result.code).toBe(0);
  expect((await success(directory, ["task", "view", "APP-1"])).key).toBe("APP-1");
});

/** The selected result schema restricted to the picked keys, keeping its array and nullable structure */
function projectedSchema(schema: JsonSchema, names: Array<string>): JsonSchema {
  const resolved = resolveSchema(schema);
  const branches: Array<JsonSchema> | undefined = resolved.anyOf ?? resolved.oneOf;
  if (branches) {
    return { ...resolved, anyOf: branches.map((branch) => projectedSchema(branch, names)) };
  }
  if (resolved.type === "array") {
    return { ...resolved, items: projectedSchema(resolved.items, names) };
  }
  if (!resolved.properties) {
    return resolved;
  }
  return {
    ...resolved,
    properties: Object.fromEntries(
      Object.entries(resolved.properties).filter(([key]) => names.includes(key)),
    ),
    required: (resolved.required ?? []).filter((key: string) => names.includes(key)),
  };
}
function expectNarrowed(schemaName: ResultSchemaName, value: unknown, names: Array<string>) {
  const schema = projectedSchema({ $ref: `#/definitions/${schemaName}` }, names);
  const validate = new Ajv({ strict: true, allowUnionTypes: true }).compile({
    ...schema,
    definitions: document.definitions,
  });
  expect(validate(value), JSON.stringify(validate.errors)).toBe(true);
  expect(keyOrderMismatches({ $ref: `#/definitions/${schemaName}` }, value)).toEqual([]);
  const items = (Array.isArray(value) ? value : [value]).filter((item) => item !== null);
  for (const item of items) {
    expect(Object.keys(item)).toEqual(names);
  }
}
/** Runs the words as written, for lines where `invoke` would put --json after -- */
function invokeAsWritten(directory: string, args: Array<string>) {
  return runCli(args, {
    cwd: root,
    env: {
      ...TEST_ENVIRONMENT,
      ZINN_DIR: directory,
      AI_AGENT: "contract-test",
      FORCE_COLOR: "0",
      ZINN_DEBUG: undefined,
      DEBUG: undefined,
    },
  });
}
function fieldsFailure(result: { code: number | null; stdout: string; stderr: string }) {
  expect(result.code).toBe(1);
  expect(result.stdout).toBe("");
  const document = JSON.parse(result.stderr);
  expect(ajv.getSchema("results#/definitions/ErrorEnvelope")!(document)).toBe(true);
  expect(document.error.code).toBe("invalid_input");
  return document.error;
}

test("ZINN-711: --fields narrows arrays, objects and null results to picked keys in schema order", async () => {
  const directory = fixtureDirectory();
  const list = await success(directory, ["task", "list", "APP", "--fields", "title,key,title"]);
  expect(list).toHaveLength(2);
  expectNarrowed("TaskList", list, ["key", "title"]);

  const detail = await success(directory, ["task", "view", "APP-1", "--fields=comments,key"]);
  expectNarrowed("TaskDetail", detail, ["key", "comments"]);
  expect(detail.comments).toHaveLength(1);
  expect(detail.comments[0]).toHaveProperty("text", "A comment");

  const history = await success(directory, [
    "task",
    "view",
    "APP-1",
    "--history",
    "--fields",
    "activity",
  ]);
  expectNarrowed("TaskDetailHistory", history, ["activity"]);

  const next = await success(directory, ["task", "next", "APP", "--fields", "key"]);
  expectNarrowed("NextTask", next, ["key"]);

  const moved = await success(directory, [
    "task",
    "move",
    "APP-1",
    "APP-2",
    "Done",
    "--fields",
    "changed,key",
  ]);
  expectNarrowed("TaskChanges", moved, ["key", "changed"]);

  const empty = fixtureDirectory(true);
  await success(empty, ["project", "create", "NIL"]);
  expect(await success(empty, ["task", "next", "NIL", "--fields", "key"])).toBeNull();

  const manifest = await success(directory, ["capabilities", "--fields", "invocation"]);
  expect(Object.keys(manifest)).toEqual(["invocation"]);
  expect(manifest.invocation.canonicalArgv).toEqual([
    "command-path",
    "options-with-equals-values",
    "--json",
    "separator-if-positionals",
    "positionals",
  ]);
  expect(manifest.invocation.fieldSelection).toMatchObject({
    canonicalArgv: "after-json-option-with-equals-value",
    option: "fields",
    requires: "json",
    order: "schema",
    unknownName: "invalid_input",
  });
  expect(manifest.invocation.routerOptions.fields).toMatchObject({ type: "string" });
});

test("ZINN-711: --fields cuts each json-lines document", async () => {
  const directory = fixtureDirectory();
  const followed = await firstStreamedDocument(directory, [
    "activity",
    "list",
    "--follow",
    "--fields",
    "task_key,action",
  ]);
  expectNarrowed("Activity", followed, ["task_key", "action"]);
  expect(followed).toMatchObject({ action: "create" });

  const waited = await firstStreamedDocument(directory, [
    "activity",
    "wait",
    "--action",
    "create",
    "--fields",
    "action,id",
  ]);
  expectNarrowed("Activity", waited, ["id", "action"]);
});

test("ZINN-711: --fields is read before and after the command path, joined or not, and never after --", async () => {
  const directory = fixtureDirectory();
  const full = await success(directory, ["task", "list", "APP"]);
  const expected = full.map(({ key }: { key: string }) => ({ key }));
  for (const args of [
    ["--fields", "key", "task", "list", "APP"],
    ["task", "--fields", "key", "list", "APP"],
    ["task", "list", "--fields", "key", "APP"],
    ["task", "list", "APP", "--fields=key"],
  ]) {
    expect(await success(directory, args)).toEqual(expected);
  }

  // A value that is an option name of the command is still the key list.
  const created = await invokeAsWritten(directory, [
    "task",
    "create",
    "--fields",
    "title",
    "--title",
    "Plain",
    "--json",
    "--",
    "APP",
  ]);
  expect(created.code, created.stderr).toBe(0);
  expect(JSON.parse(created.stdout)).toEqual({ title: "Plain" });

  // Words after -- belong to the command, and a value joined to another option stays that value.
  const literal = await invokeAsWritten(directory, [
    "task",
    "create",
    "--title=--fields",
    "--json",
    "--",
    "APP",
  ]);
  expect(literal.code, literal.stderr).toBe(0);
  expect(JSON.parse(literal.stdout)).toMatchObject({ title: "--fields", description: null });
  const passthrough = await invokeAsWritten(directory, [
    "task",
    "list",
    "--json",
    "--",
    "--fields",
  ]);
  expect(passthrough.code).toBe(1);
  expect(JSON.parse(passthrough.stderr).error.details?.argument).not.toBe("--fields");
});

test("ZINN-711: --fields failures are invalid input, and a writing command never runs", async () => {
  const directory = fixtureDirectory();
  // A restore would remove this task, which the backup does not hold.
  await success(directory, ["task", "create", "APP", "--title", "After the backup"]);
  const before = readEntityRows(directory);

  const unknown = fieldsFailure(
    await invoke(directory, [
      "task",
      "create",
      "APP",
      "--title",
      "Never",
      "--fields",
      "key,nope,bogus",
    ]),
  );
  expect(unknown.details).toEqual({
    argument: "--fields",
    reason: "unknown_field",
    validFields: Object.keys(resolveSchema({ $ref: "#/definitions/Task" }).properties),
  });
  expect(unknown.message).toContain("nope");
  expect(unknown.message).toContain("bogus");

  const restore = fieldsFailure(
    await invoke(directory, ["restore", backupPath, "--yes", "--fields", "path"]),
  );
  expect(restore.details.validFields).toEqual([
    "databasePath",
    "previousVersion",
    "restoredVersion",
    "backupPath",
  ]);

  for (const args of [
    ["task", "list", "APP", "--fields", ""],
    ["task", "list", "APP", "--fields", "key,,title"],
    ["task", "list", "APP", "--fields=key,"],
    ["task", "list", "APP", "--fields", "key", "--fields", "title"],
    ["task", "list", "APP", "--fields", "key", "--fields=key"],
    ["task", "list", "APP", "--fields", "--help"],
    ["task", "create", "APP", "--title", "Never", "--fields", "--json"],
    ["task", "create", "APP", "--fields", "--title", "Never"],
  ]) {
    expect(fieldsFailure(await invoke(directory, args)).details?.argument, args.join(" ")).toBe(
      "--fields",
    );
  }

  for (const args of [
    ["task", "list", "APP", "--json", "--fields"],
    ["task", "list", "--json", "--fields", "--", "APP"],
  ]) {
    expect(fieldsFailure(await invokeAsWritten(directory, args)).details, args.join(" ")).toEqual({
      argument: "--fields",
      reason: "missing_argument",
    });
  }

  // A malformed value fails before a namespace is looked up, and a real help flag still wins.
  expect(
    fieldsFailure(await invokeAsWritten(directory, ["task", "--json", "--fields", "--help"]))
      .details,
  ).toEqual({ argument: "--fields" });

  // Words with their own meaning are refused as a list in both spellings, with no suggestion to join them.
  for (const args of [
    ["whoami", "--json", "--fields", "--help"],
    ["whoami", "--json", "--fields", "--json"],
    ["whoami", "--json", "--fields=--help"],
    ["whoami", "--json", "--fields=--json"],
    ["whoami", "--json", "--fields=--"],
  ]) {
    const refusal = fieldsFailure(await invokeAsWritten(directory, args));
    expect(refusal.details, args.join(" ")).toEqual({ argument: "--fields" });
    expect(refusal.message, args.join(" ")).not.toContain("--fields=");
  }

  // Lines without --fields keep their namespace errors.
  const repeated = await invokeAsWritten(directory, ["task", "--json", "--json"]);
  expect(repeated.code).toBe(1);
  expect(JSON.parse(repeated.stderr).error.details).toMatchObject({
    argument: "command",
    reason: "missing_command",
  });

  // A long list of unknown names stays within the parser message bound, and the valid names stay complete.
  const manyNames = Array.from({ length: 300 }, (_, index) => `unknown_name_${index}`).join(",");
  const long = fieldsFailure(
    await invoke(directory, ["task", "list", "APP", "--fields", manyNames]),
  );
  expect(long.message.length).toBeLessThanOrEqual(1024);
  expect(long.details.validFields).toEqual(
    Object.keys(resolveSchema({ $ref: "#/definitions/Task" }).properties),
  );
  const help = await invokeAsWritten(directory, ["task", "--help", "--json", "--fields", "--help"]);
  expect(help.code, help.stderr).toBe(0);
  expect(help.stdout).toContain("zinn task");

  // The value of --fields never selects the output mode.
  const textFailure = await invokeAsWritten(directory, [
    "task",
    "list",
    "APP",
    "--fields",
    "--json",
  ]);
  expect(textFailure.code).toBe(1);
  expect(textFailure.stdout).toBe("");
  expect(() => JSON.parse(textFailure.stderr)).toThrow();

  const text = await runCli(["task", "list", "APP", "--fields", "key"], {
    cwd: root,
    env: { ...TEST_ENVIRONMENT, ZINN_DIR: directory, FORCE_COLOR: "0" },
  });
  expect(text.code).toBe(1);
  expect(text.stdout).toBe("");
  expect(text.stderr).toContain("--json");

  expect(readEntityRows(directory)).toEqual(before);
});

test("ZINN-711: suggested commands keep --fields with its value", async () => {
  const directory = fixtureDirectory();
  const guessed = await invoke(directory, [
    "task",
    "list",
    "APP",
    "--fields",
    "key",
    "--status",
    "Backlog",
  ]);
  expect(guessed.code).toBe(1);
  const guessedMessage = JSON.parse(guessed.stderr).error.message;
  expect(guessedMessage).toContain("--column");
  expect(guessedMessage).toContain("--fields key");

  const shortWord = await invoke(directory, ["task", "list", "APP", "-x", "--fields", "key"]);
  expect(shortWord.code).toBe(1);
  expect(JSON.parse(shortWord.stderr).error.message).toContain("--fields key --json -- -x");

  // The dash value is found among the words the command read, so --fields keeps its value.
  const dashValue = fieldsFailure(
    await invoke(directory, ["task", "create", "APP", "--title", "--fields", "key", "-foo"]),
  );
  expect(dashValue.details).toEqual({ argument: "--title", reason: "dash_value" });
  expect(dashValue.message).toContain("--title=-foo --fields key");
});

test("ZINN-711: a paging continuation repeats --fields", async () => {
  const directory = fixtureDirectory();
  const result = await invoke(directory, [
    "task",
    "list",
    "APP",
    "--limit",
    "1",
    "--fields",
    "title,key",
  ]);
  expect(result.code, result.stderr).toBe(0);
  const [first] = await success(directory, ["task", "list", "APP"]);
  expect(JSON.parse(result.stdout)).toEqual([{ key: first.key, title: first.title }]);
  const continuation = /zinn task list .*--starting-after \S+/.exec(result.stderr)?.[0];
  expect(continuation).toContain("--fields=title,key");
  expect(continuation).toContain("--json");
});
