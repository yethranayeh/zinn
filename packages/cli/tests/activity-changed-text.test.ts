import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { errorDocumentSchema } from "../src/errors";
import { resultSchemas } from "../src/result-schemas";
import { runZinn, withIsolatedZinnDir } from "../test-helpers";

// ZINN-663

async function seed(directory: string) {
  const run = async (...args: Array<string>) => {
    const result = await runZinn(args, directory, { ZINN_SESSION_ID: "Session" });
    expect(result.code, result.stderr).toBe(0);
  };
  await run("project", "create", "APP");
  await run("task", "create", "APP", "--title", "Release name", "--description", "Use Hominin.");
  await run("task", "edit", "APP-1", "--description", "Use Hominin. Or Dmanisi.");
  await run("task", "edit", "APP-1", "--description", "Use Dmanisi.");
  await run(
    "task",
    "create",
    "APP",
    "--title",
    "Other",
    "--description",
    "Réléase, NAME and hominin",
  );
  await run("task", "comment", "create", "APP-1", "--text", "Whereami as the command name");
  await run("task", "comment", "edit", "APP-1#1", "--text", "Info as the command name");
  await run("task", "comment", "delete", "APP-1#1", "--yes");
  await run("task", "delete", "APP-2", "--yes");
}

test("--changed-text selects the events that add or remove a phrase and combines with other filters", async () => {
  await withIsolatedZinnDir(async (directory) => {
    await seed(directory);
    const list = async (...flags: Array<string>) => {
      const result = await runZinn(["activity", "list", ...flags, "--json"], directory);
      expect(result.code, result.stderr).toBe(0);
      return resultSchemas.ActivityList.parse(JSON.parse(result.stdout));
    };
    const actions = async (...flags: Array<string>) =>
      (await list(...flags)).map((event) => `${event.task_key} ${event.action}`);

    expect(await actions("--changed-text", "hominin")).toEqual([
      "APP-2 create",
      "APP-1 edit",
      "APP-1 create",
    ]);
    // A task deletion removes only its title. The description of APP-2 is not rebuilt.
    expect(await actions("--changed-text", "RELEASE  name")).toEqual([
      "APP-2 create",
      "APP-1 create",
    ]);
    expect(await actions("--changed-text", "other")).toEqual(["APP-2 delete", "APP-2 create"]);
    expect(await actions("--changed-text", "name release")).toEqual([]);
    expect(await actions("--changed-text", "whereami")).toEqual([
      "APP-1 comment_edit",
      "APP-1 comment_create",
    ]);
    expect(await actions("--changed-text", "info")).toEqual([
      "APP-1 comment_delete",
      "APP-1 comment_edit",
    ]);
    // The second description edit keeps its one "Dmanisi"
    expect(await actions("--changed-text", "whereami", "--changed-text", "dmanisi")).toEqual([
      "APP-1 comment_edit",
      "APP-1 comment_create",
      "APP-1 edit",
    ]);
    expect(await actions("--changed-text", "hominin", "--task", "APP-1")).toEqual([
      "APP-1 edit",
      "APP-1 create",
    ]);
    expect(
      await actions("--changed-text", "hominin", "--session", "Session", "--action", "edit"),
    ).toEqual(["APP-1 edit"]);
    expect(await actions("--changed-text", "hominin", "--session", "Other")).toEqual([]);
    expect(await actions("--changed-text", "hominin", "--limit", "1")).toEqual(["APP-2 create"]);

    // Without --with-matches, --json returns the same records as an unfiltered listing.
    const all = await list();
    const filtered = await list("--changed-text", "hominin");
    expect(filtered).toEqual(
      all.filter((event) => filtered.some((selected) => selected.id === event.id)),
    );
    expect(filtered.every((event) => !("matches" in event))).toBe(true);
  });
});

test("--json --with-matches adds an excerpt for each field or comment where the query changed", async () => {
  await withIsolatedZinnDir(async (directory) => {
    await seed(directory);
    const result = await runZinn(
      ["activity", "list", "--changed-text", "name", "--task", "APP-1", "--json", "--with-matches"],
      directory,
    );
    expect(result.code, result.stderr).toBe(0);
    const events = resultSchemas.ActivityListWithMatches.parse(JSON.parse(result.stdout));
    expect(events.map((event) => [event.action, event.matches])).toEqual([
      [
        "comment_delete",
        [
          {
            field: "comment",
            comment_key: "APP-1#1",
            query: "name",
            change: "removed",
            snippet: "Info as the command name",
            highlights: [[20, 24]],
          },
        ],
      ],
      [
        "comment_create",
        [
          {
            field: "comment",
            comment_key: "APP-1#1",
            query: "name",
            change: "added",
            snippet: "Whereami as the command name",
            highlights: [[24, 28]],
          },
        ],
      ],
      [
        "create",
        [
          {
            field: "title",
            query: "name",
            change: "added",
            snippet: "Release name",
            highlights: [[8, 12]],
          },
        ],
      ],
    ]);
  });
});

test("text output shows each excerpt with its field and whether it was added or removed", async () => {
  await withIsolatedZinnDir(async (directory) => {
    await seed(directory);
    const result = await runZinn(
      ["activity", "list", "--changed-text", "hominin", "--task", "APP-1"],
      directory,
    );
    expect(result.code, result.stderr).toBe(0);
    const lines = Bun.stripANSI(result.stdout).trimEnd().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain("Description removed");
    expect(lines[1]).toContain("Use Hominin. Or Dmanisi.");
    expect(lines[3]).toContain("Description added");
    expect(lines[3]).toContain("Use Hominin.");
  });
});

test("--with-matches requires --json and --changed-text, and queries are validated before storage opens", async () => {
  await withIsolatedZinnDir(async (directory) => {
    const cases = [
      {
        args: ["--changed-text", "draft", "--with-matches"],
        argument: "--with-matches",
        json: false,
      },
      { args: ["--with-matches", "--json"], argument: "--with-matches", json: true },
      { args: ["--changed-text", " ", "--json"], argument: undefined, json: true },
    ];
    for (const { args, argument, json } of cases) {
      const result = await runZinn(["activity", "list", ...args], directory);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      if (json) {
        const failure = errorDocumentSchema.parse(JSON.parse(result.stderr)).error;
        expect(failure.code).toBe("invalid_input");
        expect(failure.details?.argument).toBe(argument);
      }
    }
    expect(existsSync(join(directory, "data"))).toBe(false);
  });
});
