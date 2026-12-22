import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { runZinn, withIsolatedZinnDir } from "../test-helpers";

const projectSelectors = [["--project", "APP"], ["--project=APP"]];

test("the project option selects the same project as the positional key", async () => {
  await withIsolatedZinnDir(async (dir) => {
    const succeed = async (...args: Array<string>) => {
      const result = await runZinn(args, dir);
      expect(result.code, result.stderr).toBe(0);
      return result.stdout;
    };

    await succeed("project", "create", "APP");
    await succeed("project", "create", "OTHER");
    await succeed("task", "create", "APP", "--title", "Find me");
    await succeed("task", "create", "OTHER", "--title", "Find me");
    const commands = [
      ["task", "list"],
      ["task", "search", "Find"],
      ["task", "next"],
      ["project", "column", "list"],
    ];

    for (const settings of [{}, { defaultProject: "OTHER" }]) {
      await Bun.write(join(dir, "settings.json"), JSON.stringify(settings));
      for (const command of commands) {
        for (const output of [[], ["--json"]]) {
          const canonical = await succeed(...command, "APP", ...output);
          for (const selector of projectSelectors) {
            expect(await succeed(...command, ...selector, ...output)).toBe(canonical);
          }
        }
      }

      const created = JSON.parse(
        await succeed("task", "create", "--project", "APP", "--title", "New task", "--json"),
      );
      expect(created.key).toStartWith("APP-");
      const createdText = await succeed("task", "create", "--project=APP", "--title", "New task");
      expect(createdText).toContain("APP-");
      expect(createdText).toContain("New task");
    }

    // An explicit selector still scopes an exact task-key query in the presence of a default.
    const canonical = await succeed("task", "search", "APP-1", "OTHER", "--json");
    expect(await succeed("task", "search", "APP-1", "--project", "OTHER", "--json")).toBe(
      canonical,
    );
    expect(JSON.parse(canonical)).toEqual([]);
    const exact = await succeed("task", "search", "APP-1", "--project=APP", "--json");
    expect(JSON.parse(exact).map((task: { key: string }) => task.key)).toEqual(["APP-1"]);
    expect(
      await succeed("task", "search", "APP-1", "--project", "APP", "--json", "--fields=key"),
    ).toBe(await succeed("task", "search", "APP-1", "APP", "--json", "--fields=key"));

    // A selector before the query works, and words after -- remain literal.
    const literal = await succeed("task", "search", "--json", "--", "--project", "APP");
    expect(await succeed("task", "search", "--project=APP", "--json", "--", "--project")).toBe(
      literal,
    );

    for (const command of [...commands, ["task", "create", "--title", "Unknown project"]]) {
      const positional = await runZinn([...command, "MISSING", "--json"], dir);
      const option = await runZinn([...command, "--project=MISSING", "--json"], dir);
      expect(positional.code).toBe(1);
      expect(option).toEqual(positional);
    }
  });
});

test("project selector aliases validate required words and conflicting selectors before storage", async () => {
  await withIsolatedZinnDir(async (dir) => {
    const missingQuery = await runZinn(["task", "search", "--project", "APP", "--json"], dir);
    expect(missingQuery.code).toBe(1);
    expect(missingQuery.stdout).toBe("");
    expect(JSON.parse(missingQuery.stderr).error.details).toMatchObject({
      reason: "missing_argument",
      argument: "query",
    });

    const commands = [
      ["task", "create", "--title", "Duplicate selector"],
      ["task", "list"],
      ["task", "search", "Find"],
      ["task", "next"],
      ["project", "column", "list"],
    ];
    for (const command of commands) {
      const duplicate = await runZinn([...command, "APP", "--project=APP", "--json"], dir);
      expect(duplicate.code).toBe(1);
      expect(duplicate.stdout).toBe("");
      const { error } = JSON.parse(duplicate.stderr);
      expect(error.code).toBe("invalid_input");
      expect(error.message).toContain("<project-key>");
      expect(error.message).toContain("--project");

      const repeated = await runZinn([...command, "--project=APP", "--project", "OTHER"], dir);
      expect(repeated.code).toBe(1);
      expect(repeated.stderr).toContain("--project");
    }

    for (const command of commands.slice(1, 4)) {
      const conflict = await runZinn([...command, "--project", "APP", "--all-projects"], dir);
      expect(conflict.code).toBe(1);
      expect(conflict.stdout).toBe("");
      expect(conflict.stderr).toContain("--all-projects");
      expect(conflict.stderr).toContain("--project");
    }

    expect(existsSync(join(dir, "data"))).toBe(false);
  });
});
