import type { Relation, TaskClaim, TaskDetail } from "./types.ts";

import { expect, test } from "bun:test";

import { views as cliViews } from "../../../../packages/cli/src/views.ts";
import {
  claimSessionLine,
  claimSessionTarget,
  claimText,
  commentRail,
  commentRows,
  detailRows,
  detailSectionRows,
  listedSections,
  planItems,
  sectionHasContent,
  wrappedRows,
} from "./detail.ts";
import { parseViews } from "./views.ts";

const parsed = parseViews(JSON.stringify({ cli: { version: "0.47.0" }, views: cliViews }));
if (parsed.kind !== "ready") {
  throw new Error("the CLI description did not parse");
}
const views = parsed.views;
const sections = views.sections;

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

test("budgets the detail body below the host dialog's quarter-height top offset and chrome", () => {
  expect(detailSectionRows(40, 10)).toBe(20);
  expect(detailSectionRows(45, 10)).toBe(23);
  expect(detailSectionRows(8, 10)).toBe(0);
});

test("counts wrapped rows per line by terminal width", () => {
  expect(wrappedRows("abcdef", 3)).toBe(2);
  expect(wrappedRows("ab\n\ncd", 3)).toBe(3);
  expect(wrappedRows("漢字漢", 4)).toBe(2);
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
        section.id === "task"
          ? {
              ...section,
              items: section.items.map((item) =>
                item.role === "claimSession" ? { ...item, label: "Opened session" } : item,
              ),
            }
          : section,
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
        section.id === "task"
          ? { ...section, items: section.items.filter((item) => item.role !== "claimSession") }
          : section,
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

const relatedRelation: Relation = {
  type: "related",
  direction: null,
  task: { key: "APP-2", title: "Other", status: "Active", column: "Doing", columnCategory: null },
};
const taskComment = { key: "APP-1#1", text: "First comment", createdAt: now };

test("draws a comment rail with corners on the first and last rows", () => {
  expect(commentRail(2)).toBe("┏\n┗");
  expect(commentRail(3)).toBe("┏\n│\n┗");
  expect(commentRail(4)).toBe("┏\n│\n│\n┗");
});

test("counts a comment's header and wrapped text as its rows", () => {
  const comment = { key: "APP-1#1", text: "abcdefghij", createdAt: now };
  expect(commentRows(comment, 40)).toBe(2);
  expect(commentRows(comment, 4)).toBe(10);
});
const fullDetail = (overrides: Partial<TaskDetail> = {}): TaskDetail => ({
  key: "APP-1",
  title: "A full task",
  status: "Archived",
  column: "Done",
  columnCategory: "done",
  priority: "high",
  dueAt: now + 3_600_000,
  labels: ["backend", "urgent"],
  claim: claim({ sessionId: "ses_root" }),
  claimHolder: holder,
  relations: [relatedRelation],
  comments: [taskComment],
  description: "The task body",
  createdAt: now,
  updatedAt: now + 1_000,
  ...overrides,
});

test("composes the dialog rows in the CLI's order", () => {
  const detail = fullDetail();
  const rows = detailRows(detail, views, "Claimed by Ada");
  expect(rows.map((row) => row.kind)).toEqual([
    "meta",
    "description",
    "relations",
    "comments",
    "times",
  ]);

  const meta = rows[0]!;
  if (meta.kind !== "meta") {
    throw new Error("expected a meta row");
  }
  const task = sections.find((section) => section.id === "task")!;
  // The claim's session draws on its own line, so the meta cells leave it out.
  const roles = task.items
    .map((item) => item.role)
    .filter((role) => role !== "title" && role !== "claimSession");
  expect(meta.cells.map((cell) => cell.role)).toEqual(roles);
  expect(meta.columnCategory).toBe("done");

  const labels = meta.cells.find((cell) => cell.role === "labels")!;
  expect(labels.text).toBe("backend, urgent");
  const priority = meta.cells.find((cell) => cell.role === "priority")!;
  expect(priority.text).toBe(views.priorities["high"]!.word);

  const relationsRow = rows[2]!;
  if (relationsRow.kind !== "relations") {
    throw new Error("expected a relations row");
  }
  expect(relationsRow.rows.map((row) => row.word)).toEqual(["Related to"]);

  const timesRow = rows[4]!;
  if (timesRow.kind !== "times") {
    throw new Error("expected a times row");
  }
  expect(timesRow.text).toContain("Task created at");
  expect(timesRow.text).toContain("Task updated at");
});

test("lists the drawn sections and leaves out the on-request history", () => {
  const ids = listedSections(views).map((section) => section.id);
  expect(ids).not.toContain("history");
  expect(ids).toEqual(["task", "description", "relations", "comments", "times"]);
});

test("a section has content only when it has something to show", () => {
  const task = sections.find((section) => section.id === "task")!;
  const description = sections.find((section) => section.id === "description")!;
  const relationsSection = sections.find((section) => section.id === "relations")!;
  const commentsSection = sections.find((section) => section.id === "comments")!;
  const timesSection = sections.find((section) => section.id === "times")!;

  expect(sectionHasContent(fullDetail(), task)).toBe(true);
  expect(sectionHasContent(fullDetail(), description)).toBe(true);

  const empty = fullDetail({
    description: "   ",
    relations: [],
    comments: [],
    createdAt: null,
    updatedAt: null,
  });
  expect(sectionHasContent(empty, description)).toBe(false);
  expect(sectionHasContent(empty, relationsSection)).toBe(false);
  expect(sectionHasContent(empty, commentsSection)).toBe(false);
  expect(sectionHasContent(empty, timesSection)).toBe(false);
});
