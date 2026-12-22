import { test } from "bun:test";
import { strict as assert } from "node:assert";

import { project, relation, task } from "../../index";
import { getDb } from "../db";
import { CoreError } from "../errors";
import { withTestStore } from "../testing";
import * as dbRelation from "./relation";

function fixtures() {
  const actor = { name: "Test Human", email: null, kind: "human" as const };
  return { actor };
}

function runRelationCheck(check: (context: ReturnType<typeof fixtures>) => void) {
  withTestStore(() => check(fixtures()));
}

for (const inputOrder of ["smaller first", "larger first"]) {
  test(`related stores the smaller task ID as source with ${inputOrder}`, () => {
    runRelationCheck(({ actor }) => {
      const app = project.create({ key: "APP" }, actor);
      const tasks = [1, 2]
        .map(() =>
          task.create(
            {
              project_id: app.id,
              title: "Task",
              description: null,
            },
            actor,
          ),
        )
        .sort((a, b) => (a.id < b.id ? -1 : 1));
      const [smaller, larger] = tasks as [
        ReturnType<typeof task.getByKey>,
        ReturnType<typeof task.getByKey>,
      ];
      const source = inputOrder === "smaller first" ? smaller : larger;
      const target = source === smaller ? larger : smaller;
      const create = (
        source: ReturnType<typeof task.getByKey>,
        target: ReturnType<typeof task.getByKey>,
      ) =>
        relation.create(
          {
            sourceTaskKey: `APP-${source.number}`,
            targetTaskKey: `APP-${target.number}`,
            relation_type: "related",
          },
          actor,
        );
      const related = create(source, target);
      assert.equal(related.source_task_id, smaller!.id);
      assert.equal(related.target_task_id, larger!.id);
      assert.throws(
        () => create(source, target),
        (error) =>
          error instanceof CoreError &&
          error.kind === "conflict" &&
          error.facts.reason === "already_exists",
      );
      assert.throws(
        () => create(target, source),
        (error) =>
          error instanceof CoreError &&
          error.kind === "conflict" &&
          error.facts.reason === "already_exists",
      );
      assert.equal(relation.getAll("APP-1").length, 1);
      assert.equal(relation.getAll("APP-2")[0]!.id, related.id);
    });
  });
}

test("dependency preserves the dependent task as source regardless of task ID order", () => {
  runRelationCheck(({ actor }) => {
    const app = project.create({ key: "APP" }, actor);
    const tasks = [1, 2]
      .map(() =>
        task.create(
          {
            project_id: app.id,
            title: "Task",
            description: null,
          },
          actor,
        ),
      )
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const [dependent, prerequisite] of [tasks, [...tasks].reverse()]) {
      const dependency = relation.create(
        {
          sourceTaskKey: `APP-${dependent!.number}`,
          targetTaskKey: `APP-${prerequisite!.number}`,
          relation_type: "dependency",
          replace: true,
        },
        actor,
      );
      assert.equal(dependency.source_task_id, dependent!.id);
      assert.equal(dependency.target_task_id, prerequisite!.id);
    }
    assert.throws(
      () =>
        relation.create(
          { sourceTaskKey: "APP-1", targetTaskKey: "APP-2", relation_type: "related" },
          actor,
        ),
      (error) => error instanceof CoreError && error.kind === "conflict",
    );
    assert.equal(relation.getAll("APP-1").length, 1);
  });
});

test("relations clean up without deleting connected tasks", () => {
  runRelationCheck(({ actor }) => {
    const a = project.create({ key: "APP" }, actor);
    const b = project.create({ key: "OTHER" }, actor);
    for (let i = 0; i < 4; i++) {
      task.create({ project_id: a.id, title: "Task", description: null }, actor);
    }
    task.create({ project_id: b.id, title: "Survivor", description: null }, actor);
    const create = (
      sourceTaskKey: string,
      targetTaskKey: string,
      relation_type: Parameters<typeof relation.create>[0]["relation_type"],
    ) => relation.create({ sourceTaskKey, targetTaskKey, relation_type }, actor);
    const related = create("APP-2", "APP-1", "related");
    assert.ok(related.id);
    assert.ok(related.created_at > 0);
    assert.ok(related.source_task_id < related.target_task_id);
    assert.throws(
      () => create("APP-1", "APP-2", "related"),
      (error) =>
        error instanceof CoreError &&
        error.kind === "conflict" &&
        error.facts.reason === "already_exists",
    );
    assert.throws(
      () => create("APP-1", "APP-1", "related"),
      (error) =>
        error instanceof CoreError &&
        error.kind === "input" &&
        error.facts.field![0] === "targetTaskKey",
    );
    assert.equal(relation.getAll("APP-1")[0]!.id, related.id);
    assert.equal(relation.getAll("APP-2")[0]!.id, related.id);
    const dependency = create("APP-4", "APP-3", "dependency");
    assert.equal(dependency.source_task_id, task.getByKey("APP-4").id);
    assert.equal(dependency.target_task_id, task.getByKey("APP-3").id);
    const preserved = create("APP-3", "OTHER-1", "related");
    task.delete("APP-4", actor);
    assert.deepEqual(
      relation.getAll("APP-3").map((r) => r.id),
      [preserved.id],
    );
    create("APP-3", "APP-2", "dependency");
    task.delete("APP-2", actor);
    assert.deepEqual(relation.getAll("APP-1"), []);
    assert.deepEqual(
      relation.getAll("APP-3").map((r) => r.id),
      [preserved.id],
    );
    project.delete("APP", actor);
    assert.ok(task.getByKey("OTHER-1"));
    assert.deepEqual(relation.getAll("OTHER-1"), []);
    assert.deepEqual(getDb().query("PRAGMA foreign_key_check").all(), []);
  });
});

test("duplicate direction and optional task enrichment preserve raw lookup", () => {
  runRelationCheck(({ actor }) => {
    const app = project.create({ key: "APP" }, actor);
    const other = project.create({ key: "OTHER" }, actor);
    task.create({ project_id: app.id, title: "Copy", description: null }, actor);
    task.create({ project_id: other.id, title: "Original", description: null }, actor);
    const before = task.getByKey("OTHER-1");
    const created = relation.create(
      { sourceTaskKey: "APP-1", targetTaskKey: "OTHER-1", relation_type: "duplicate" as const },
      actor,
    );
    assert.equal(created.source_task_id, task.getByKey("APP-1").id);
    assert.equal(created.target_task_id, before.id);
    assert.deepEqual(task.getByKey("OTHER-1"), before);
    assert.throws(
      () =>
        relation.create(
          { sourceTaskKey: "APP-1", targetTaskKey: "OTHER-1", relation_type: "duplicate" as const },
          actor,
        ),
      (error) =>
        error instanceof CoreError &&
        error.kind === "conflict" &&
        error.facts.reason === "already_exists",
    );
    const raw = relation.getAll("APP-1");
    assert.equal("source" in raw[0]!, false);
    assert.deepEqual(relation.getAll("APP-1", { include: { tasks: false } }), raw);
    task.archive("OTHER-1", actor);
    const [expanded] = relation.getAll("APP-1", { include: { tasks: true } });
    assert.equal(expanded!.source!.key, "APP-1");
    assert.equal(expanded!.target!.key, "OTHER-1");
    assert.equal(expanded!.target!.title, "Original");
    assert.ok(expanded!.target!.archived_at);
    relation.create(
      {
        sourceTaskKey: "OTHER-1",
        targetTaskKey: "APP-1",
        relation_type: "duplicate" as const,
        replace: true,
      },
      actor,
    );
    assert.equal(relation.getAll("APP-1").length, 1);
  });
});

test("relation lists order incoming and outgoing relations by timestamp, then ID, with or without tasks", () => {
  runRelationCheck(({ actor }) => {
    const app = project.create({ key: "APP" }, actor);
    for (let index = 0; index < 5; index++) {
      task.create({ project_id: app.id, title: "Task" }, actor);
    }
    const fixtures = [
      { source: "APP-1", target: "APP-2", type: "dependency", timestamp: 200, id: "relation-c" },
      { source: "APP-3", target: "APP-1", type: "duplicate", timestamp: 100, id: "relation-b" },
      { source: "APP-1", target: "APP-4", type: "related", timestamp: 100, id: "relation-a" },
      { source: "APP-5", target: "APP-1", type: "subtask", timestamp: 50, id: "relation-d" },
    ] as const;
    for (const fixture of fixtures) {
      const created = relation.create(
        {
          sourceTaskKey: fixture.source,
          targetTaskKey: fixture.target,
          relation_type: fixture.type,
        },
        actor,
      );
      getDb()
        .query("UPDATE task_relations SET created_at = ?, id = ? WHERE id = ?")
        .run(fixture.timestamp, fixture.id, created.id);
    }
    const expectedIds = ["relation-d", "relation-a", "relation-b", "relation-c"];
    for (const options of [
      undefined,
      { include: { tasks: false } },
      { include: { tasks: true } },
    ]) {
      assert.deepEqual(
        relation.getAll("APP-1", options).map((entry) => entry.id),
        expectedIds,
      );
    }
  });
});

test("relation deletion matches type and direction, preserving tasks and other relations", () => {
  runRelationCheck(({ actor }) => {
    const app = project.create({ key: "APP" }, actor);
    const other = project.create({ key: "OTHER" }, actor);
    task.create({ project_id: app.id, title: "Source", description: null }, actor);
    task.create({ project_id: other.id, title: "Target", description: null }, actor);
    task.archive("OTHER-1", actor);
    const before = [task.getByKey("APP-1"), task.getByKey("OTHER-1")];
    const input = {
      sourceTaskKey: "APP-1",
      targetTaskKey: "OTHER-1",
      relation_type: "related" as const,
    };
    const reverse = { sourceTaskKey: "OTHER-1", targetTaskKey: "APP-1" };
    const related = relation.create(input, actor);
    for (const relation_type of ["dependency", "duplicate"] as const) {
      // Populate historical overlaps directly to verify their deletion behavior.
      const forward = dbRelation.create({
        source_task_id: before[0]!.id,
        target_task_id: before[1]!.id,
        relation_type,
      })!;
      assert.throws(
        () => relation.delete({ ...reverse, relation_type }, actor),
        (error) =>
          error instanceof CoreError &&
          error.kind === "missing" &&
          error.facts.entity === "relation",
      );
      const backward = dbRelation.create({
        source_task_id: before[1]!.id,
        target_task_id: before[0]!.id,
        relation_type,
      })!;
      assert.deepEqual(relation.delete({ ...input, relation_type }, actor), forward);
      assert.ok(relation.getAll("APP-1").some((r) => r.id === backward.id));
    }
    // @ts-expect-error Exercise runtime validation of invalid input.
    assert.throws(() => relation.delete({ ...input, relation_type: "invalid" }, actor));
    assert.throws(() => relation.delete({ ...input, targetTaskKey: "OTHER-99" }, actor));
    assert.deepEqual(relation.delete({ ...input, ...reverse }, actor), related);
    assert.throws(
      () => relation.delete(input, actor),
      (error) =>
        error instanceof CoreError && error.kind === "missing" && error.facts.entity === "relation",
    );
    assert.equal(relation.getAll("APP-1").length, 2);
    assert.deepEqual([task.getByKey("APP-1"), task.getByKey("OTHER-1")], before);
    assert.deepEqual(getDb().query("PRAGMA foreign_key_check").all(), []);
  });
});

test("subtasks allow branching and nesting but reject multiple parents and cycles atomically", () => {
  runRelationCheck(({ actor }) => {
    const app = project.create({ key: "APP" }, actor);
    for (let i = 0; i < 5; i++) {
      task.create({ project_id: app.id, title: "Task", description: null }, actor);
    }
    const input = (child: string, parent: string) => ({
      sourceTaskKey: child,
      targetTaskKey: parent,
      relation_type: "subtask" as const,
    });
    const create = (child: string, parent: string) => relation.create(input(child, parent), actor);
    create("APP-2", "APP-1");
    create("APP-3", "APP-1");
    create("APP-4", "APP-2");
    const activityCount = () =>
      getDb().query<{ n: number }>("SELECT count(*) AS n FROM activity").get()!.n;
    const before = activityCount();
    assert.throws(
      () => create("APP-2", "APP-1"),
      (error) =>
        error instanceof CoreError &&
        error.kind === "conflict" &&
        error.facts.reason === "already_exists",
    );
    assert.throws(
      () => create("APP-2", "APP-5"),
      (error) =>
        error instanceof CoreError &&
        error.kind === "conflict" &&
        error.facts.reason === "parent_exists",
    );
    assert.throws(
      () => create("APP-1", "APP-2"),
      (error) =>
        error instanceof CoreError &&
        error.kind === "conflict" &&
        error.facts.reason === "already_exists",
    );
    assert.throws(
      () => create("APP-1", "APP-4"),
      (error) =>
        error instanceof CoreError && error.kind === "conflict" && error.facts.reason === "cycle",
    );
    assert.throws(
      () => create("APP-1", "APP-1"),
      (error) =>
        error instanceof CoreError &&
        error.kind === "input" &&
        error.facts.field![0] === "targetTaskKey",
    );
    assert.equal(activityCount(), before);
    assert.equal(relation.getAll("APP-1").length, 2);
    // Other relation types do not participate in the hierarchy.
    relation.create({ ...input("APP-1", "APP-4"), relation_type: "dependency" as const }, actor);
    assert.throws(
      () => relation.delete(input("APP-1", "APP-2"), actor),
      (error) =>
        error instanceof CoreError && error.kind === "missing" && error.facts.entity === "relation",
    );
    relation.delete(input("APP-2", "APP-1"), actor);
    create("APP-2", "APP-5");
    assert.equal(relation.getAll("APP-4").filter((r) => r.relation_type === "subtask").length, 1);
  });
});

test("subtask lifecycle preserves tasks and records activity on both sides", () => {
  runRelationCheck(({ actor }) => {
    const app = project.create({ key: "APP" }, actor);
    const other = project.create({ key: "OTHER" }, actor);
    task.create({ project_id: app.id, title: "Child", description: null }, actor);
    task.create({ project_id: other.id, title: "Parent", description: null }, actor);
    task.archive("OTHER-1", actor);
    const child = task.getByKey("APP-1");
    const parent = task.getByKey("OTHER-1");
    const input = {
      sourceTaskKey: child.key,
      targetTaskKey: parent.key,
      relation_type: "subtask" as const,
    };
    relation.create(input, actor);
    assert.deepEqual(task.getByKey(child.key), child);
    assert.deepEqual(task.getByKey(parent.key), parent);
    const rows = getDb()
      .query<{ entity_id: string; changes: string }>(
        "SELECT entity_id, changes FROM activity WHERE action = 'relation_create'",
      )
      .all();
    assert.deepEqual(rows.map((r) => r.entity_id).sort(), [child.id, parent.id].sort());
    assert.equal(JSON.parse(rows[0]!.changes).type, "subtask");
    relation.delete(input, actor);
    assert.equal(
      getDb()
        .query<{ n: number }>("SELECT count(*) AS n FROM activity WHERE action = 'relation_delete'")
        .get()!.n,
      2,
    );
    relation.create(input, actor);
    task.delete(parent.key, actor);
    assert.deepEqual(task.getByKey(child.key), child);
    assert.deepEqual(relation.getAll(child.key), []);
    assert.equal(
      getDb()
        .query<{ n: number }>(
          "SELECT count(*) AS n FROM activity WHERE action = 'relation_delete' AND entity_id = ?",
        )
        .get(child.id)!.n,
      2,
    );
    assert.deepEqual(getDb().query("PRAGMA foreign_key_check").all(), []);
  });
});
