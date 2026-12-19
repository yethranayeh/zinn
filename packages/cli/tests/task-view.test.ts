import type { Capabilities } from "../src/capabilities";

import { expect, test } from "bun:test";

import { errorDocumentSchema } from "../src/errors";
import {
  bold,
  dim,
  runZinn,
  runZinnInTerminal,
  taskViewContent,
  withIsolatedZinnDir,
  withTestDb,
} from "../test-helpers";

test("task view exposes stored timestamps after its content and history, using local UTC offsets", async () => {
  await withIsolatedZinnDir(async (dir) => {
    const run = (...args: Array<string>) =>
      runZinn(args, dir, { TZ: "Europe/Berlin", ZINN_SESSION_ID: "session-time" });
    expect((await run("project", "create", "TIME")).code).toBe(0);
    expect((await run("label", "create", "timing")).code).toBe(0);
    const created = await run(
      "task",
      "create",
      "TIME",
      "--title",
      "Timestamped",
      "--description",
      "Details",
      "--priority",
      "high",
      "--due",
      "2026-09-01T10:00:00Z",
      "--label",
      "timing",
      "--json",
    );
    expect(created.code).toBe(0);
    expect((await run("task", "create", "TIME", "--title", "Other")).code).toBe(0);
    expect((await run("task", "comment", "create", "TIME-1", "--text", "A comment")).code).toBe(0);
    expect(
      (await run("task", "relation", "create", "TIME-1", "TIME-2", "--type", "related")).code,
    ).toBe(0);
    expect((await run("task", "claim", "TIME-1", "--lease", "1h")).code).toBe(0);
    const createdAt = Date.UTC(2026, 0, 15, 10, 7);
    const updatedAt = Date.UTC(2026, 6, 15, 9, 42);
    withTestDb(dir, (db) => {
      db.run("UPDATE task SET created_at = ?, updated_at = ? WHERE number = 1", [
        createdAt,
        updatedAt,
      ]);
    });
    const activityBefore = (await run("activity", "list", "--project", "TIME", "--json")).stdout;
    const discovery = await run("capabilities", "--json");
    expect(discovery.code, discovery.stderr).toBe(0);
    const { views }: Capabilities = JSON.parse(discovery.stdout);
    const sections = views.taskDetail.sections;
    const times = sections.find((section) => section.id === "times")!;
    const taskRow = sections.find((section) => section.id === "task")!;
    const claimSessionLabel = taskRow.items.find((item) => item.role === "claimSession")!.label!;
    // An active task's row has no status cell.
    const rowCells = {
      key: "TIME-1",
      column: "Backlog",
      priority: "High",
      title: "Timestamped",
      due: expect.stringMatching(/^Due /),
      claim: expect.stringMatching(/^Claimed by /),
      claimSession: `${claimSessionLabel}: session-time`,
      labels: "timing",
    } satisfies Record<string, string | RegExp>;
    const timestampValues = {
      createdAt: "2026-01-15 11:07 +01:00",
      updatedAt: "2026-07-15 11:42 +02:00",
    };

    for (const history of [[], ["--history"]]) {
      const viewed = await run("task", "view", "TIME-1", ...history);
      expect(viewed.code).toBe(0);
      expect(viewed.stderr).toBe("");
      const lines = viewed.stdout.trimEnd().split("\n");
      // Sections are blank-line separated: the task row comes first and the timestamps last.
      const headings = viewed.stdout
        .trimEnd()
        .split("\n\n")
        .slice(1, -1)
        .map((section) => section.split("\n")[0]);
      expect(lines[0]!.split(" | ")).toEqual(
        taskRow.items.flatMap(({ role }) => (role === "status" ? [] : [rowCells[role]])),
      );
      expect(headings).toEqual(
        sections.flatMap((section) =>
          "heading" in section && (!("onRequest" in section) || history.length > 0)
            ? [`${section.heading}:`]
            : [],
        ),
      );
      expect(lines.at(-1)?.split(" | ")).toEqual(
        times.items.map(({ role, label }) => `${label}: ${timestampValues[role]}`),
      );
      const json = await run("task", "view", "TIME-1", ...history, "--json");
      expect(json.code).toBe(0);
      expect(JSON.parse(json.stdout)).toMatchObject({
        created_at: createdAt,
        updated_at: updatedAt,
      });
    }
    expect((await run("activity", "list", "--project", "TIME", "--json")).stdout).toBe(
      activityBefore,
    );

    const createdTask = JSON.parse(created.stdout);
    expect(Number.isInteger(createdTask.created_at)).toBe(true);
    expect(Number.isInteger(createdTask.updated_at)).toBe(true);
    expect(createdTask.created_at).toBe(createdTask.updated_at);
    for (const result of [
      JSON.parse((await run("task", "list", "TIME", "--json")).stdout)[0],
      JSON.parse((await run("task", "search", "Timestamped", "TIME", "--json")).stdout)[0],
      JSON.parse((await run("task", "edit", "TIME-1", "--title", "Timestamped", "--json")).stdout),
    ]) {
      expect(result).toMatchObject({ created_at: createdAt, updated_at: updatedAt });
    }

    expect(
      (await run("task", "comment", "create", "TIME-1", "--text", "Another comment")).code,
    ).toBe(0);
    expect(
      (await run("task", "relation", "delete", "TIME-1", "TIME-2", "--type", "related")).code,
    ).toBe(0);
    const unchanged = JSON.parse((await run("task", "view", "TIME-1", "--json")).stdout);
    expect(unchanged).toMatchObject({ created_at: createdAt, updated_at: updatedAt });
    expect((await run("task", "edit", "TIME-1", "--title", "Changed")).code).toBe(0);
    const changed = JSON.parse((await run("task", "view", "TIME-1", "--json")).stdout);
    expect(changed.created_at).toBe(createdAt);
    expect(changed.updated_at).toBeGreaterThan(updatedAt);
    expect(
      withTestDb(dir, (db) => db.query("SELECT updated_at FROM task WHERE number = 1").get()),
    ).toEqual({ updated_at: changed.updated_at });
  });
});

test("task view shows the claim holder's session or thread only when the claim recorded one", async () => {
  await withIsolatedZinnDir(async (dir) => {
    const run = (...args: Array<string>) => runZinn(args, dir);
    expect((await run("project", "create", "APP")).code).toBe(0);
    for (const title of ["Agent", "Thread", "Person", "Unclaimed"]) {
      expect((await run("task", "create", "APP", "--title", title)).code).toBe(0);
    }
    const discovery = await run("capabilities", "--json");
    const taskItems = (JSON.parse(discovery.stdout) as Capabilities).views.taskDetail.sections.find(
      (section) => section.id === "task",
    )!.items!;
    const claimSessionLabel = taskItems.find((item) => item.role === "claimSession")!.label!;

    const sessionClaim = await runZinn(["task", "claim", "APP-1", "--lease", "1h"], dir, {
      AI_AGENT: "worker",
      ZINN_SESSION_ID: "ses_worker",
    });
    expect(sessionClaim.code, sessionClaim.stderr).toBe(0);
    const threadClaim = await runZinn(["task", "claim", "APP-2", "--lease", "1h"], dir, {
      AI_AGENT: "worker",
      ZINN_THREAD_ID: "thread_worker",
    });
    expect(threadClaim.code, threadClaim.stderr).toBe(0);
    expect((await run("task", "claim", "APP-3", "--lease", "1h")).code).toBe(0);

    expect((await run("task", "view", "APP-1")).stdout).toContain(
      `${claimSessionLabel}: ses_worker`,
    );
    expect((await run("task", "view", "APP-2")).stdout).toContain(
      `${claimSessionLabel}: thread_worker`,
    );
    expect((await run("task", "view", "APP-3")).stdout).not.toContain(claimSessionLabel);
    expect((await run("task", "view", "APP-4")).stdout).not.toContain(claimSessionLabel);
    const list = (await run("task", "list", "APP")).stdout;
    expect(list).toContain("ses_worker");
    expect(list).toContain("thread_wor…");
    expect(list).not.toContain("thread_worker");
    expect(list).not.toContain(claimSessionLabel);

    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
    withTestDb(dir, (db) => {
      db.run(
        "UPDATE task_claim SET claimed_at = ?, renewed_at = ?, worked_at = ? WHERE actor_session_id = ?",
        [twoHoursAgo, twoHoursAgo, twoHoursAgo, "ses_worker"],
      );
    });
    expect((await run("task", "view", "APP-1")).stdout).toContain(
      `${claimSessionLabel}: ses_worker`,
    );
    expect((await run("task", "list", "APP")).stdout).not.toContain("ses_worker");
  });
});

test("task view prints the task row followed by Description, Relations, and Comments sections", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    const run = (...args: Array<string>) => runZinn(args, testDir, { TZ: "Europe/Berlin" });
    const description = "First line of the description.\nSecond line.";
    await run("project", "create", "MDR");
    await run("label", "create", "bug");
    await run("label", "create", "cli");
    await run(
      "task",
      "create",
      "MDR",
      "--title",
      "Refine the numbers",
      "--description",
      description,
      "--priority",
      "high",
      "--label",
      "cli",
      "--label",
      "bug",
    );
    await run("task", "create", "MDR", "--title", "Check the totals");
    await run("task", "relation", "create", "MDR-1", "MDR-2", "--type", "dependency");
    await run("task", "comment", "create", "MDR-1", "--text", "Ready for review");
    await run("task", "move", "MDR-1", "Doing");
    const commentedAt = Date.UTC(2026, 8, 25, 17, 42);
    withTestDb(testDir, (db) => {
      db.run("UPDATE comment SET created_at = ?, updated_at = ?", [commentedAt, commentedAt]);
    });

    const viewed = await run("task", "view", "MDR-1");

    expect(viewed.code).toBe(0);
    expect(viewed.stderr).toBe("");
    expect(taskViewContent(viewed.stdout)).toBe(
      [
        "MDR-1 | Doing | High | Refine the numbers | bug, cli",
        "",
        "Description:",
        "First line of the description.",
        "Second line.",
        "",
        "Relations:",
        "Depends on | MDR-2 | Backlog | Check the totals",
        "",
        "Comments:",
        "MDR-1#1 | 2026-09-25 19:42 +02:00 | Ready for review",
        "",
      ].join("\n"),
    );

    const history = await run("task", "view", "MDR-1", "--history");
    expect(history.code, history.stderr).toBe(0);
    expect(history.stdout).toContain("MDR-1 | moved | column: Backlog -> Doing");
    expect(history.stdout).toContain("MDR-1 | added comment | MDR-1#1: Ready for review");

    expect(JSON.parse((await run("task", "view", "MDR-1", "--json")).stdout)).toEqual({
      id: expect.any(String),
      project_id: expect.any(String),
      column_id: expect.any(String),
      key: "MDR-1",
      status: "Active",
      column: "Doing",
      is_first: false,
      is_last: false,
      column_category: "in_progress",
      title: "Refine the numbers",
      description,
      priority: "high",
      due_at: null,
      labels: ["bug", "cli"],
      label_ids: [expect.any(String), expect.any(String)],
      created_at: expect.any(Number),
      updated_at: expect.any(Number),
      claim: null,
      relations: [
        {
          id: expect.any(String),
          type: "dependency",
          direction: "outgoing",
          task: {
            id: expect.any(String),
            project_id: expect.any(String),
            column_id: expect.any(String),
            key: "MDR-2",
            column: "Backlog",
            is_first: true,
            is_last: false,
            column_category: "backlog",
            title: "Check the totals",
            status: "Active",
          },
        },
      ],
      comments: [
        {
          id: expect.any(String),
          task_id: expect.any(String),
          key: "MDR-1#1",
          text: "Ready for review",
          created_at: commentedAt,
          updated_at: commentedAt,
        },
      ],
    });
  });
});

test("task view leaves out the Description section for a task without a description", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "NONE", "--name", "No description"], testDir);
    await runZinn(["task", "create", "NONE", "--title", "title only"], testDir);
    await runZinn(["task", "create", "NONE", "--title", "other task"], testDir);

    const result = await runZinn(["task", "view", "NONE-1"], testDir);

    expect(result.code).toBe(0);
    expect(taskViewContent(result.stdout)).toBe(`NONE-1 | Backlog | - | title only\n`);

    await runZinn(["task", "relation", "create", "NONE-1", "NONE-2", "--type", "related"], testDir);
    expect(taskViewContent((await runZinn(["task", "view", "NONE-1"], testDir)).stdout)).toBe(
      `NONE-1 | Backlog | - | title only\n\nRelations:\nRelated to | NONE-2 | Backlog | other task\n`,
    );
  });
});

test.serial(
  "task view draws heading rules to the terminal width even when color is disabled, and leaves them out when piped",
  async () => {
    await withIsolatedZinnDir(async (dir) => {
      await runZinn(["project", "create", "W"], dir);
      const description = "中文 🧑‍🌾\n  Keep this indentation";
      await runZinn(["task", "create", "W", "--title", "Width", "--description", description], dir);
      await runZinn(["task", "create", "W", "--title", "Other"], dir);
      await runZinn(["task", "relation", "create", "W-1", "W-2", "--type", "related"], dir);
      await runZinn(["task", "comment", "create", "W-1", "--text", "A comment"], dir);

      const colorEnvironments: Array<Record<string, string>> = [
        { FORCE_COLOR: "1" },
        { NO_COLOR: "1", FORCE_COLOR: "0" },
      ];
      for (const columns of [20, 80, 160]) {
        for (const env of colorEnvironments) {
          const result = await runZinnInTerminal(["task", "view", "W-1"], dir, env, columns);
          expect(result.code).toBe(0);
          const headingLines = ["Description", "Relations", "Comments"].map((heading) => {
            const rule = "-".repeat(columns - heading.length - 1);
            return env.FORCE_COLOR === "1" ? `${bold(heading)} ${dim(rule)}` : `${heading} ${rule}`;
          });
          const lines = result.output.split("\n");
          expect(lines.filter((line) => headingLines.includes(line))).toEqual(headingLines);
          expect(result.output).toContain(description);
        }
      }

      const piped = await runZinn(["task", "view", "W-1"], dir, {
        COLUMNS: "160",
        FORCE_COLOR: "0",
      });
      const pipedLines = piped.stdout.split("\n");
      expect(
        pipedLines.filter((line) => ["Description:", "Relations:", "Comments:"].includes(line)),
      ).toHaveLength(3);
      expect(pipedLines.filter((line) => /^-+$|\s-+$/.test(line))).toEqual([]);
    });
  },
);

test("task view of an archived task shows Archived after the key and full priority", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    const run = (...args: Array<string>) => runZinn(args, testDir);
    await run("project", "create", "MDR");
    await run("label", "create", "bug");
    await run(
      "task",
      "create",
      "MDR",
      "--title",
      "Refine the numbers",
      "--description",
      "Shelved",
      "--priority",
      "high",
      "--label",
      "bug",
    );
    await run("task", "archive", "MDR-1");

    const archivedRow = "MDR-1 | Archived | Backlog | H | Refine the numbers | bug";
    expect((await run("task", "list", "MDR", "--all")).stdout).toBe(`${archivedRow}\n`);
    expect(taskViewContent((await run("task", "view", "MDR-1")).stdout)).toBe(
      `MDR-1 | Archived | Backlog | High | Refine the numbers | bug\n\nDescription:\nShelved\n`,
    );

    await run("task", "unarchive", "MDR-1");
    expect(taskViewContent((await run("task", "view", "MDR-1")).stdout)).toBe(
      `MDR-1 | Backlog | High | Refine the numbers | bug\n\nDescription:\nShelved\n`,
    );
  });
});

test("human task output omits empty descriptions while JSON returns null", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "EMPTY", "--name", "Empty description"], testDir);

    const created = await runZinn(
      ["task", "create", "EMPTY", "--title", "Empty description", "--description", ""],
      testDir,
    );
    expect(created.stdout).toBe(`EMPTY-1 | Backlog | - | Empty description\n`);

    expect((await runZinn(["task", "list", "EMPTY"], testDir)).stdout).toBe(
      `EMPTY-1 | Backlog | - | Empty description\n`,
    );
    expect((await runZinn(["task", "search", "Empty", "EMPTY"], testDir)).stdout).toStartWith(
      `EMPTY-1 | Backlog | - | Empty description\n`,
    );
    expect(taskViewContent((await runZinn(["task", "view", "EMPTY-1"], testDir)).stdout)).toBe(
      `EMPTY-1 | Backlog | - | Empty description\n`,
    );

    await runZinn(["task", "edit", "EMPTY-1", "--description", "Visible"], testDir);
    expect((await runZinn(["task", "edit", "EMPTY-1", "--description", ""], testDir)).stdout).toBe(
      `EMPTY-1 | Backlog | - | Empty description\n`,
    );

    expect(
      JSON.parse((await runZinn(["task", "list", "EMPTY", "--json"], testDir)).stdout),
    ).toEqual([expect.objectContaining({ key: "EMPTY-1", description: null })]);
  });
});

test("task view requires a task key", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    const result = await runZinn(["task", "view"], testDir);

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Usage: zinn task view");
  });
});

test("task view rejects malformed task keys with an actionable error", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    const invalid = await runZinn(["--json", "task", "view", "VIEW-one"], testDir);

    expect(invalid.code).toBe(1);
    expect(invalid.stdout).toBe("");
    expect(errorDocumentSchema.parse(JSON.parse(invalid.stderr)).error).toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("VIEW-one"),
      details: { field: ["taskKey"] },
    });

    // ? ZINN-51: a word that begins with a dash is read as a word only after --.
    const dashKey = await runZinn(["--json", "task", "view", "--", "-1"], testDir);
    expect(dashKey.code).toBe(1);
    expect(dashKey.stdout).toBe("");
    expect(errorDocumentSchema.parse(JSON.parse(dashKey.stderr)).error).toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("-1"),
      details: { field: ["taskKey"] },
    });
  });
});

test("task view distinguishes an unknown project from an unknown task number", async () => {
  await withIsolatedZinnDir(async (testDir) => {
    await runZinn(["project", "create", "KNOWN", "--name", "Known"], testDir);

    const unknownProject = await runZinn(["--json", "task", "view", "NOPE-1"], testDir);
    const unknownTask = await runZinn(["--json", "task", "view", "KNOWN-99"], testDir);

    expect(unknownProject.code).toBe(1);
    expect(errorDocumentSchema.parse(JSON.parse(unknownProject.stderr)).error).toMatchObject({
      code: "not_found",
      details: { entity: "project", key: "NOPE" },
    });
    expect(unknownTask.code).toBe(1);
    expect(errorDocumentSchema.parse(JSON.parse(unknownTask.stderr)).error).toMatchObject({
      code: "not_found",
      details: { entity: "task", key: "KNOWN-99" },
    });
  });
});
