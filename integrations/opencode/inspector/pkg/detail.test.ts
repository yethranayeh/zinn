import { expect, test } from "bun:test";

import type { TaskClaim } from "./types.ts";
import type { ViewSection } from "./views.ts";

import { views as cliViews } from "../../../../packages/cli/src/views.ts";
import {
  claimSessionLine,
  claimSessionTarget,
  claimText,
  planItems,
  planSections,
  wrappedRows,
} from "./detail.ts";
import { firstParagraph } from "./rows.ts";
import { parseViews } from "./views.ts";

const parsed = parseViews(JSON.stringify({ cli: { version: "0.47.0" }, views: cliViews }));
if (parsed.kind !== "ready") {
  throw new Error("the CLI description did not parse");
}
const views = parsed.views;
const sections = views.sections;

// Every section takes 4 rows in full and 2 in its short form.
const measure = (section: ViewSection, form: "full" | "short") =>
  form === "short" && section.short !== undefined ? 2 : 4;
const ids = (plan: ReturnType<typeof planSections>) =>
  plan.map((entry) => `${entry.section.id}:${entry.form}`);

test("draws every section in full and in the CLI's order when there is room", () => {
  expect(ids(planSections(sections, measure, 100))).toEqual([
    "task:full",
    "description:full",
    "relations:full",
    "comments:full",
    "times:full",
  ]);
});

test("shows a section on request only when it is requested", () => {
  const plan = planSections(sections, measure, 100, new Set(["history"]));
  expect(plan.map((entry) => entry.section.id)).toContain("history");
});

test("leaves out sections with nothing to show", () => {
  const empty = (section: ViewSection, form: "full" | "short") =>
    section.id === "relations" ? 0 : measure(section, form);
  expect(planSections(sections, empty, 100).map((entry) => entry.section.id)).not.toContain(
    "relations",
  );
});

test("brings back dropped sections that fit after a lower rank shortens", () => {
  // A long description: 30 rows in full, 2 in short.
  const long = (section: ViewSection, form: "full" | "short") =>
    section.id === "description" ? (form === "short" ? 2 : 30) : measure(section, form);
  expect(ids(planSections(sections, long, 20))).toEqual([
    "task:full",
    "description:short",
    "relations:full",
    "comments:full",
    "times:full",
  ]);
});

test("gives way by rank: the highest rank shortens or drops first, and the task stays", () => {
  expect(ids(planSections(sections, measure, 16))).toEqual([
    "task:full",
    "description:full",
    "relations:full",
    "comments:full",
  ]);
  expect(ids(planSections(sections, measure, 14))).toEqual([
    "task:full",
    "description:full",
    "relations:full",
    "comments:short",
  ]);
  expect(ids(planSections(sections, measure, 12))).toEqual([
    "task:full",
    "description:full",
    "relations:full",
  ]);
  expect(ids(planSections(sections, measure, 10))).toEqual([
    "task:full",
    "description:full",
    "relations:short",
  ]);
  expect(ids(planSections(sections, measure, 8))).toEqual([
    "task:full",
    "description:short",
    "relations:short",
  ]);
  expect(ids(planSections(sections, measure, 1))).toEqual(["task:full"]);
});

test("drops task items by rank, later items first among equals, and keeps rank 0", () => {
  const task = sections.find((section) => section.id === "task")!;
  const items = task.items.filter((item) => item.role !== "title");
  const width = () => 10;
  const roles = (columns: number) => planItems(items, width, columns, 3).map((item) => item.role);
  expect(roles(200)).toEqual([
    "key",
    "status",
    "column",
    "priority",
    "due",
    "claim",
    "claimSession",
    "labels",
  ]);
  expect(roles(80)).toEqual(["key", "status", "column", "priority", "claim", "labels"]);
  expect(roles(70)).toEqual(["key", "status", "column", "priority", "claim"]);
  expect(roles(57)).toEqual(["key", "status", "column", "priority"]);
  expect(roles(5)).toEqual(["key", "status", "column"]);
});

test("counts wrapped rows per line by terminal width", () => {
  expect(wrappedRows("abcdef", 3)).toBe(2);
  expect(wrappedRows("ab\n\ncd", 3)).toBe(3);
  expect(wrappedRows("漢字漢", 4)).toBe(2);
});

test("the short description is the first block of nonblank lines", () => {
  expect(firstParagraph("\n\n  \nFirst line\n---\nmeta.owner: x\n\nSecond block")).toBe(
    "First line --- meta.owner: x",
  );
  expect(firstParagraph("Only block")).toBe("Only block");
  expect(firstParagraph("\n \n")).toBe("");
});

const now = Date.UTC(2026, 10, 30, 12);
const claim = (overrides: Partial<TaskClaim> = {}): TaskClaim => ({
  state: "live",
  sessionId: "ses_root",
  threadId: null,
  renewedAt: now,
  leaseMs: 60_000,
  expiresAt: now + 60_000,
  ...overrides,
});
const holder = { name: "Ada", kind: "person" };
const marks = cliViews.glyphs.claimHolder;

test("marks a live claim by this session, another holder or unknown ownership", () => {
  const family = new Set(["ses_root", "ses_child"]);
  expect(claimText(views, claim(), holder, family, now)).toStartWith(`${marks.thisSession.glyph} `);
  expect(claimText(views, claim(), holder, family, now)).toContain(marks.thisSession.words);
  expect(claimText(views, claim({ sessionId: "ses_other" }), holder, family, now)).toStartWith(
    `${marks.otherHolder.glyph} `,
  );
  expect(claimText(views, claim({ sessionId: null }), holder, family, now)).toContain("Ada");
  const unknown = claimText(views, claim(), holder, undefined, now);
  expect(unknown).toStartWith(`${marks.unknownOwnership.glyph} `);
  expect(unknown).toContain("Ada");
});

test("an expired claim keeps its expiry wording and no mark", () => {
  const family = new Set(["ses_root"]);
  for (const expired of [claim({ state: "expired" }), claim({ expiresAt: now - 1 })]) {
    const text = claimText(views, expired, holder, family, now)!;
    expect(text).toContain("expired");
    for (const mark of Object.values(marks)) {
      expect(text.startsWith(mark.glyph)).toBe(false);
    }
  }
  expect(claimText(views, null, null, family, now)).toBeUndefined();
});

test("opens the claim's OpenCode session, else its OpenCode thread", () => {
  const family = new Set(["ses_root", "ses_child"]);
  expect(
    claimSessionTarget(
      claim({ sessionId: "ses_other", threadId: "ses_other_child" }),
      family,
      "ses_root",
    ),
  ).toBe("ses_other");
  expect(
    claimSessionTarget(
      claim({ sessionId: "codex-thread", threadId: "ses_other" }),
      family,
      "ses_root",
    ),
  ).toBe("ses_other");
  expect(
    claimSessionTarget(claim({ sessionId: "ses_other", state: "expired" }), family, "ses_root"),
  ).toBe("ses_other");
});

test("offers no session for other hosts' IDs, a claim without one, or no claim", () => {
  const family = new Set(["ses_root"]);
  const uuid = "6f1c2a7e-3b9d-4e2f-9a51-0c8d7e6b5a43";
  expect(
    claimSessionTarget(claim({ sessionId: uuid, threadId: uuid }), family, "ses_root"),
  ).toBeUndefined();
  expect(
    claimSessionTarget(claim({ sessionId: null, threadId: null }), family, "ses_root"),
  ).toBeUndefined();
  expect(claimSessionTarget(null, family, "ses_root")).toBeUndefined();
});

test("offers no session for this session's claim, live or expired", () => {
  const family = new Set(["ses_root", "ses_child"]);
  expect(claimSessionTarget(claim({ sessionId: "ses_child" }), family, "ses_root")).toBeUndefined();
  expect(
    claimSessionTarget(claim({ sessionId: "ses_root", state: "expired" }), family, "ses_root"),
  ).toBeUndefined();
  expect(
    claimSessionTarget(
      claim({ sessionId: "agent-uuid", threadId: "ses_child" }),
      family,
      "ses_root",
    ),
  ).toBeUndefined();
});

test("with an unknown family, offers any session but the open one", () => {
  for (const family of [undefined, new Set<string>()]) {
    expect(claimSessionTarget(claim({ sessionId: "ses_other" }), family, "ses_root")).toBe(
      "ses_other",
    );
    expect(
      claimSessionTarget(claim({ sessionId: "ses_root" }), family, "ses_root"),
    ).toBeUndefined();
  }
});

test("shows the claim's session or thread under the CLI's label", () => {
  const task = sections.find((section) => section.id === "task")!;
  expect(claimSessionLine(task.items, claim({ sessionId: "ses_root" }))).toEqual({
    label: "Holder's session",
    value: "ses_root",
  });
  expect(
    claimSessionLine(task.items, claim({ sessionId: null, threadId: "thread_other" })),
  ).toEqual({
    label: "Holder's session",
    value: "thread_other",
  });
});

test("takes the claim session label from the parsed description", () => {
  const modified = {
    ...cliViews,
    taskDetail: {
      ...cliViews.taskDetail,
      sections: cliViews.taskDetail.sections.map((section) =>
        section.id !== "task"
          ? section
          : {
              ...section,
              items: section.items.map((item) =>
                item.role === "claimSession" ? { ...item, label: "Opened session" } : item,
              ),
            },
      ),
    },
  };
  const result = parseViews(JSON.stringify({ cli: { version: "0.47.0" }, views: modified }));
  if (result.kind !== "ready") {
    throw new Error("the modified CLI description did not parse");
  }
  const task = result.views.sections.find((section) => section.id === "task")!;
  expect(claimSessionLine(task.items, claim())).toEqual({
    label: "Opened session",
    value: "ses_root",
  });
});

test("shows no claim session line without the item's role or a recorded session", () => {
  const task = sections.find((section) => section.id === "task")!;
  expect(claimSessionLine(task.items, claim({ sessionId: null, threadId: null }))).toBeUndefined();
  expect(claimSessionLine(task.items, null)).toBeUndefined();

  const viewsV1 = {
    ...cliViews,
    version: "1.0",
    taskDetail: {
      ...cliViews.taskDetail,
      sections: cliViews.taskDetail.sections.map((section) =>
        section.id !== "task"
          ? section
          : { ...section, items: section.items.filter((item) => item.role !== "claimSession") },
      ),
    },
  };
  const result = parseViews(JSON.stringify({ cli: { version: "0.46.0" }, views: viewsV1 }));
  if (result.kind !== "ready") {
    throw new Error("the views 1.0 description did not parse");
  }
  const v1Task = result.views.sections.find((section) => section.id === "task")!;
  expect(claimSessionLine(v1Task.items, claim())).toBeUndefined();
});
