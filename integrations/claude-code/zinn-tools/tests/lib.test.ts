// Pure-logic tests of the lookup tool. lib/ has no engine import. Only `test`/`expect` come from the kit.
import { test, expect } from "claude-code/testing";
import { lookupArgv, readLookup, taskText } from "../lib/task";
import { clientChain, clientToken } from "../lib/client";

const VIEW = {
  key: "TRY-7",
  title: "Dark mode for the dashboard",
  status: "Active",
  column: "Backlog",
  priority: "high",
  labels: ["ui", "web"],
  description: "First paragraph.\n\nSecond paragraph.",
  comments: [],
  relations: [],
};

test("a found task: key, title, fields and only the first description paragraph", () => {
  const r = readLookup({ exitCode: 0, stdout: JSON.stringify(VIEW), stderr: "" });
  expect(r.ok).toBe(true);
  expect(r.text).toContain("TRY-7: Dark mode for the dashboard");
  expect(r.text).toContain("Backlog");
  expect(r.text).toContain("high");
  expect(r.text).toContain("ui, web");
  expect(r.text).toContain("First paragraph.");
  expect(r.text).not.toContain("Second paragraph.");
  expect(r.text).not.toContain("Archived");
});

test("an archived task says so, a task without priority, labels or description leaves them out", () => {
  const text = taskText({
    key: "TRY-10",
    title: "Old",
    status: "Archived",
    column: "Done",
    priority: null,
    labels: [],
    description: null,
  });
  expect(text).toContain("Archived");
  expect(text).not.toContain("Priority");
  expect(text).not.toContain("Labels");
  expect(text.split("\n")).toHaveLength(2);
});

test("a CLI error is read by its code, with its message", () => {
  const stderr = JSON.stringify({
    error: {
      code: "not_found",
      details: { entity: "task", key: "TRY-99" },
      message: 'Task "TRY-99" does not exist',
    },
  });
  const r = readLookup({ exitCode: 1, stdout: "", stderr });
  expect(r.ok).toBe(false);
  expect(r.text).toContain("not_found");
  expect(r.text).toContain("TRY-99");
});

test("output that is neither a task nor an envelope fails with what the CLI printed", () => {
  expect(readLookup({ exitCode: 0, stdout: "[]", stderr: "" }).ok).toBe(false);
  const r = readLookup({ exitCode: 2, stdout: "", stderr: "boom" });
  expect(r.ok).toBe(false);
  expect(r.text).toContain("boom");
});

test("the key goes after --, so a key starting with a dash stays a positional", () => {
  const argv = lookupArgv("-x");
  expect(argv.indexOf("--")).toBeLessThan(argv.indexOf("-x"));
  expect(argv).toContain("--json");
});

test("the client chain keeps the inherited chain and adds the tools token", () => {
  expect(clientChain("  outer/1 ", clientToken("tools", "0.1.0"))).toBe(
    "outer/1 zinn-claude-code:tools/0.1.0",
  );
  expect(clientChain(undefined, clientToken("tools", "0.1.0"))).toBe(
    "zinn-claude-code:tools/0.1.0",
  );
});
