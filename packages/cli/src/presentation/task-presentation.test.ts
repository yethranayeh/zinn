import type { PresentedTaskDetail } from "../result-schemas";
import type { PresentedActivity } from "./activity-presentation";

import { expect, test } from "bun:test";
import { withEnvironment } from "../../../core/src/testing";
import { formatRelationList } from "./relation-presentation";
import { formatTaskDetail, taskPriorityCell } from "./task-presentation";

const PIPED_SEPARATOR_WIDTH = 60;
const NO_LABEL_COLORS = new Map<string, string>();

const plainTask: PresentedTaskDetail = {
  id: "task-1",
  key: "APP-1",
  project_id: "project-1",
  status: "Active",
  column: "Backlog",
  column_id: "column-1",
  is_first: true,
  is_last: false,
  column_category: "backlog",
  title: "Plain task",
  description: null,
  priority: null,
  due_at: null,
  labels: [],
  label_ids: [],
  created_at: 1,
  updated_at: 2,
  claim: null,
  relations: [],
  comments: [],
};

const fullTask: PresentedTaskDetail = {
  ...plainTask,
  description: "First line\n  indented line",
  relations: [
    {
      id: "relation-1",
      type: "related",
      direction: null,
      task: {
        id: "task-2",
        key: "APP-2",
        project_id: "project-1",
        column: "Backlog",
        column_id: "column-1",
        is_first: true,
        is_last: false,
        column_category: "backlog",
        title: "Other task",
        status: "Active",
      },
    },
  ],
  comments: [
    { id: "comment-1", key: "APP-1-C1", task_id: "task-1", text: "A comment", created_at: 3, updated_at: 3 },
  ],
};

const historyEntry: PresentedActivity = {
  event: {
    id: "019abcdf-1234-7000-8000-123456abcde1", created_at: 1,
    actor_name: "Test", actor_email: null, actor_kind: "human",
    actor_source: null, actor_session_id: null, actor_thread_id: null, actor_agent: null, actor_model: null, actor_effort: null, actor_client: null, actor_directory: null,
    entity_type: "task", entity_id: "task-1", action: "create", changes: null,
  },
  displayId: "019abcdf",
  removedTasks: [],
  navigation: { name: "APP-1", status: "current" },
};

/** The heading under each section rule, in output order */
function sectionHeadings(text: string, separatorWidth: number) {
  const lines = text.split("\n");
  const rule = "-".repeat(separatorWidth);
  return lines.flatMap((line, index) => (line === rule ? [lines[index + 1]!] : []));
}

function render(task: PresentedTaskDetail, options: Parameters<typeof formatTaskDetail>[1] = {}) {
  return withEnvironment({ FORCE_COLOR: "0" }, () =>
    formatTaskDetail(task, { labelColorsByName: NO_LABEL_COLORS, ...options }),
  );
}

test("task detail shows only the task row and timestamps when the task has no other content", () => {
  const text = render(plainTask);
  expect(sectionHeadings(text, PIPED_SEPARATOR_WIDTH)).toEqual([]);
  expect(text.split("\n\n")).toHaveLength(2);
  expect(text.startsWith("APP-1 |")).toBe(true);
  expect(text).not.toContain("Active");
});

test("task detail shows description, relations and comments sections when present, in that order", () => {
  const text = render(fullTask);
  expect(sectionHeadings(text, PIPED_SEPARATOR_WIDTH)).toEqual([
    "Description:",
    "Relations:",
    "Comments:",
  ]);
  expect(text).toContain(fullTask.description!);
  expect(text).toContain("APP-2");
  expect(text).toContain("A comment");
});

test("task detail shows each section on its own when only that content is present", () => {
  const onlyComments = render({ ...plainTask, comments: fullTask.comments });
  expect(sectionHeadings(onlyComments, PIPED_SEPARATOR_WIDTH)).toEqual(["Comments:"]);
  const onlyRelations = render({ ...plainTask, relations: fullTask.relations });
  expect(sectionHeadings(onlyRelations, PIPED_SEPARATOR_WIDTH)).toEqual(["Relations:"]);
});

test("task detail shows a history section only when history entries are given", () => {
  expect(sectionHeadings(render(fullTask, { history: [] }), PIPED_SEPARATOR_WIDTH)).not.toContain(
    "History:",
  );
  const withHistory = render(fullTask, { history: [historyEntry] });
  expect(sectionHeadings(withHistory, PIPED_SEPARATOR_WIDTH).at(-1)).toBe("History:");
  expect(withHistory).toContain(historyEntry.displayId);
});

test("task detail shows the status only for an archived task", () => {
  const archived = render({ ...plainTask, status: "Archived" });
  expect(archived.split("\n")[0]!.split(" | ").slice(0, 2)).toEqual(["APP-1", "Archived"]);
  expect(render(plainTask).split("\n")[0]!.split(" | ")[1]).toBe("Backlog");
});

test("text output retains fallbacks for unknown stored priorities and relation types", () => {
  expect(taskPriorityCell("constructor", true).text).toBe("Constructor");
  expect(taskPriorityCell("constructor", false).text).toBe("C");
  const relation = { ...fullTask.relations[0]!, type: "constructor", direction: "outgoing" } as const;
  expect(formatRelationList([relation])).toStartWith("constructor | APP-2");
});

test("task detail rules span the terminal width when given one and the piped width otherwise", () => {
  for (const terminalWidth of [20, 120]) {
    const text = render(fullTask, { terminalWidth });
    expect(sectionHeadings(text, terminalWidth)).toHaveLength(3);
  }
  for (const terminalWidth of [undefined, 0]) {
    const text = render(fullTask, { terminalWidth });
    expect(sectionHeadings(text, PIPED_SEPARATOR_WIDTH)).toHaveLength(3);
  }
});
