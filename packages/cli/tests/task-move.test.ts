import { expect, test } from "bun:test";

import { errorDocumentSchema } from "../src/errors";
import { runZinn, withIsolatedZinnDir, withTestDb } from "../test-helpers";

test("task move requires a task key and target column", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    expect((await runZinn(["task", "move"], testDir)).stderr).toContain("Usage: zinn task move");
    expect((await runZinn(["task", "move", "MOVE-1"], testDir)).stderr).toContain(
      "Usage: zinn task move",
    );
  });
});

test("task move help identifies its command with either help flag", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    const longHelp = await runZinn(["task", "move", "--help"], testDir);
    const shortHelp = await runZinn(["task", "move", "-h"], testDir);

    expect(longHelp.code).toBe(0);
    expect(longHelp.stderr).toBe("");
    expect(longHelp.stdout).toContain("Usage: zinn task move <task-key>... <target-column>");
    expect(shortHelp.code).toBe(0);
    expect(shortHelp.stdout).toBe(longHelp.stdout);
  });
});

test("task move rejects a column outside the task's project", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "ORIGIN", "--name", "Origin"], testDir);
    await runZinn(["project", "create", "OTHER", "--name", "Other"], testDir);
    await runZinn(
      ["project", "column", "create", "--category", "todo", "OTHER", "External"],
      testDir,
    );
    await runZinn(["task", "create", "ORIGIN", "--title", "stationary task"], testDir);

    const result = await runZinn(["--json", "task", "move", "ORIGIN-1", "External"], testDir);

    expect(result.code).toBe(1);
    expect(errorDocumentSchema.parse(JSON.parse(result.stderr)).error).toMatchObject({
      code: "not_found",
      details: { entity: "column", key: "External" },
    });
    expect((await runZinn(["task", "view", "ORIGIN-1"], testDir)).stdout).toContain(
      `ORIGIN-1 | Backlog | - | stationary task`,
    );
  });
});

test("task move to a missing Archived column points to task archive and changes nothing", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "SHELF"], testDir);
    await runZinn(["task", "create", "SHELF", "--title", "one"], testDir);
    await runZinn(["task", "create", "SHELF", "--title", "two"], testDir);

    const text = await runZinn(["task", "move", "SHELF-1", "SHELF-2", "archived"], testDir);
    const json = await runZinn(
      ["--json", "task", "move", "SHELF-1", "SHELF-2", "Archived"],
      testDir,
    );

    expect(text.code).toBe(1);
    expect(text.stderr).toContain('"Review"');
    expect(text.stderr).toContain("zinn task archive SHELF-1 SHELF-2");
    expect(json.code).toBe(1);
    expect(errorDocumentSchema.parse(JSON.parse(json.stderr)).error).toMatchObject({
      code: "not_found",
      message: expect.stringContaining('"Review"'),
      details: { entity: "column", key: "Archived", source: "explicit" },
    });
    expect((await runZinn(["task", "list", "SHELF"], testDir)).stdout).toMatch(
      /^SHELF-1 \| Backlog[^\n]*\nSHELF-2 \| Backlog/,
    );
  });
});

test("task move names task archive for a missing Archive column but not for other missing columns", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "BOX"], testDir);
    await runZinn(["task", "create", "BOX", "--title", "one"], testDir);

    const archive = await runZinn(["task", "move", "BOX-1", "Archive"], testDir);
    const other = await runZinn(["task", "move", "BOX-1", "To archive"], testDir);

    expect(archive.code).toBe(1);
    expect(archive.stderr).toContain("zinn task archive BOX-1");
    expect(other.code).toBe(1);
    expect(other.stderr).not.toContain("task archive");
  });
});

test("task move into a real Archived column moves the task", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "VAULT"], testDir);
    await runZinn(
      ["project", "column", "create", "--category", "done", "VAULT", "Archived"],
      testDir,
    );
    await runZinn(["task", "create", "VAULT", "--title", "kept"], testDir);

    const result = await runZinn(["task", "move", "VAULT-1", "archived"], testDir);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("VAULT-1 | Archived");
  });
});

test("task move to the current column is a no-op", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "STILL", "--name", "Still"], testDir);
    await runZinn(["task", "create", "STILL", "--title", "still task"], testDir);

    const result = await runZinn(["task", "move", "STILL-1", "Backlog"], testDir);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`STILL-1 | Backlog | - | still task\n`);
  });
});

test("task move takes several tasks, appends them in argument order, and notes no-ops", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "MANY"], testDir);
    for (const title of ["one", "two", "three"]) {
      await runZinn(["task", "create", "MANY", "--title", title], testDir);
    }
    await runZinn(["task", "move", "MANY-1", "Doing"], testDir);

    const result = await runZinn(["task", "move", "MANY-3", "MANY-1", "MANY-2", "Doing"], testDir);

    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "MANY-3 | Doing | - | three\nMANY-1 | Doing | - | one\nMANY-2 | Doing | - | two\n",
    );
    expect(result.stderr).toContain("MANY-1");
    expect(result.stderr).toContain("Doing");
    expect((await runZinn(["task", "list", "MANY"], testDir)).stdout).toMatch(
      /^MANY-1[^\n]*\nMANY-3[^\n]*\nMANY-2[^\n]*\n$/,
    );
  });
});

test("task move prints the task row, while --json returns the full task", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["label", "create", "urgent"], testDir);
    await runZinn(["project", "create", "BRIEF"], testDir);
    await runZinn(
      [
        "task",
        "create",
        "BRIEF",
        "--title",
        "Detailed task",
        "--description",
        "Hidden from move output",
        "--priority",
        "high",
        "--label",
        "urgent",
      ],
      testDir,
    );

    const moved = await runZinn(["task", "move", "BRIEF-1", "Doing"], testDir);
    expect(moved.code).toBe(0);
    expect(moved.stdout).toBe("BRIEF-1 | Doing | H | Detailed task | urgent\n");
    expect((await runZinn(["task", "list", "BRIEF"], testDir)).stdout).toBe(moved.stdout);

    const movedJson = await runZinn(["task", "move", "BRIEF-1", "Review", "--json"], testDir);
    expect(movedJson.code).toBe(0);
    expect(JSON.parse(movedJson.stdout)).toEqual({
      id: expect.any(String),
      project_id: expect.any(String),
      column_id: expect.any(String),
      key: "BRIEF-1",
      status: "Active",
      column: "Review",
      is_first: false,
      is_last: false,
      column_category: "review",
      title: "Detailed task",
      description: "Hidden from move output",
      priority: "high",
      due_at: null,
      labels: ["urgent"],
      label_ids: [expect.any(String)],
      created_at: expect.any(Number),
      updated_at: expect.any(Number),
      claim: null,
      changed: true,
    });
  });
});

test("task move prints the same row for one task and for several, as task list shows it", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "ROW"], testDir);
    await runZinn(["task", "create", "ROW", "--title", "one", "--priority", "low"], testDir);
    await runZinn(["task", "create", "ROW", "--title", "two"], testDir);

    const movedOne = await runZinn(["task", "move", "ROW-1", "Done"], testDir);
    expect(movedOne.stdout).toBe("ROW-1 | Done | L | one\n");

    const movedSeveral = await runZinn(["task", "move", "ROW-2", "ROW-1", "Doing"], testDir);
    expect(movedSeveral.stdout).toBe("ROW-2 | Doing | - | two\nROW-1 | Doing | L | one\n");
    expect(movedSeveral.stdout).toBe((await runZinn(["task", "list", "ROW"], testDir)).stdout);
  });
});

test("task move rejects archived tasks", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "ARCHMOVE", "--name", "Archived move"], testDir);
    await runZinn(["task", "create", "ARCHMOVE", "--title", "archived task"], testDir);
    await runZinn(["task", "archive", "ARCHMOVE-1"], testDir);

    const before = withTestDb(testDir, (db) =>
      db
        .query<{ column_id: string; task_order: string; updated_at: number }, []>(
          "SELECT column_id, task_order, updated_at FROM task WHERE number = 1",
        )
        .get(),
    );

    const result = await runZinn(["--json", "task", "move", "ARCHMOVE-1", "Doing"], testDir);

    expect(result.code).toBe(1);
    expect(errorDocumentSchema.parse(JSON.parse(result.stderr)).error).toMatchObject({
      code: "conflict",
      details: { reason: "archived", key: "ARCHMOVE-1" },
    });

    const after = withTestDb(testDir, (db) =>
      db
        .query<{ column_id: string; task_order: string; updated_at: number }, []>(
          "SELECT column_id, task_order, updated_at FROM task WHERE number = 1",
        )
        .get(),
    );

    expect(after).toEqual(before);
  });
});

const countMoves = (testDir: string) =>
  withTestDb(
    testDir,
    (db) =>
      db
        .query<{ count: number }, []>(
          "SELECT COUNT(*) AS count FROM activity WHERE action = 'move'",
        )
        .get()!.count,
  );

test("task move --from moves only tasks still in that column", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "GUARD"], testDir);
    await runZinn(["task", "create", "GUARD", "--title", "one"], testDir);

    const moved = await runZinn(["task", "move", "GUARD-1", "Doing", "--from", "backlog"], testDir);
    expect(moved.code).toBe(0);
    expect(moved.stdout).toContain("Doing");

    // A second taker gets a conflict, even though the task is already in its target column.
    const taken = await runZinn(
      ["--json", "task", "move", "GUARD-1", "Doing", "--from", "Backlog"],
      testDir,
    );
    expect(taken.code).toBe(1);
    expect(taken.stdout).toBe("");
    expect(errorDocumentSchema.parse(JSON.parse(taken.stderr)).error).toMatchObject({
      code: "conflict",
      details: {
        entity: "task",
        key: "GUARD-1",
        reason: "column_changed",
        expectedColumn: "Backlog",
        actualColumn: "Doing",
      },
    });
    expect(countMoves(testDir)).toBe(1);
  });
});

test("task move --from changes no task when any of them left the column", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "BULK"], testDir);
    await runZinn(["task", "create", "BULK", "--title", "one"], testDir);
    await runZinn(["task", "create", "BULK", "--title", "two"], testDir);
    await runZinn(["task", "move", "BULK-2", "Review"], testDir);

    const result = await runZinn(
      ["--json", "task", "move", "BULK-1", "BULK-2", "Done", "--from", "Backlog"],
      testDir,
    );

    expect(result.code).toBe(1);
    expect(errorDocumentSchema.parse(JSON.parse(result.stderr)).error).toMatchObject({
      code: "conflict",
      details: { key: "BULK-2", reason: "column_changed", actualColumn: "Review" },
    });
    expect((await runZinn(["task", "list", "BULK"], testDir)).stdout).toMatch(
      /^BULK-1 \| Backlog[^\n]*\nBULK-2 \| Review/,
    );
    expect(countMoves(testDir)).toBe(1);
  });
});

test("task move --from rejects a column the project does not have", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "MISS"], testDir);
    await runZinn(["task", "create", "MISS", "--title", "one"], testDir);

    const result = await runZinn(
      ["--json", "task", "move", "MISS-1", "Done", "--from", "Later"],
      testDir,
    );

    expect(result.code).toBe(1);
    expect(errorDocumentSchema.parse(JSON.parse(result.stderr)).error).toMatchObject({
      code: "not_found",
      message: expect.stringMatching(/"Later".*"Backlog".*"Done"/),
      details: { entity: "column", key: "Later", source: "explicit" },
    });
    expect(countMoves(testDir)).toBe(0);
  });
});

test("concurrent guarded moves of one task let exactly one succeed", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    const takerCount = 8;
    await runZinn(["project", "create", "RACE"], testDir);
    await runZinn(["task", "create", "RACE", "--title", "contested"], testDir);

    const results = await Promise.all(
      Array.from({ length: takerCount }, () =>
        runZinn(["--json", "task", "move", "RACE-1", "Doing", "--from", "Backlog"], testDir),
      ),
    );

    expect(results.filter((result) => result.code === 0)).toHaveLength(1);
    for (const result of results.filter((result) => result.code !== 0)) {
      expect(errorDocumentSchema.parse(JSON.parse(result.stderr)).error.details?.reason).toBe(
        "column_changed",
      );
    }
    expect(countMoves(testDir)).toBe(1);
  });
});
