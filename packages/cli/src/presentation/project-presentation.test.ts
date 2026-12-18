import type { PresentedProjectView } from "../result-schemas";

import { expect, test } from "bun:test";

import { withEnvironment } from "../../../core/src/testing";
import { formatProjectDetail } from "./project-presentation";

const plainProject: PresentedProjectView = {
  id: "project-1",
  key: "APP",
  name: "App",
  description: null,
  columns: [],
  archivedTaskCount: 0,
};

function render(
  project: PresentedProjectView,
  terminal?: Parameters<typeof formatProjectDetail>[1],
) {
  return withEnvironment({ FORCE_COLOR: "0" }, () => formatProjectDetail(project, terminal));
}

/** The first line of each blank-line separated section after the project row */
function sectionHeadings(text: string) {
  return text
    .split("\n\n")
    .slice(1)
    .map((section) => section.split("\n")[0]);
}

test("project detail shows only the project row when it has no description or columns", () => {
  expect(render(plainProject)).toBe("APP | App");
});

test("project detail shows the full description and column counts as sections without rules", () => {
  const description = "First line\n  indented line";
  const text = render({
    ...plainProject,
    description,
    columns: [
      {
        id: "column-1",
        name: "Backlog",
        is_first: true,
        is_last: true,
        category: "backlog",
        taskCount: 2,
      },
    ],
    archivedTaskCount: 1,
  });
  expect(sectionHeadings(text)).toEqual(["Description:", "Columns:"]);
  expect(text.split("\n")[0]).toBe("APP | App");
  expect(text).toContain(description);
  expect(text).toContain("Backlog");
  expect(text).toContain("Archived");
  expect(text).not.toMatch(/^-+$/m);
});

test("project detail leaves out the description section when only columns are present", () => {
  const text = render({
    ...plainProject,
    columns: [
      {
        id: "column-1",
        name: "Backlog",
        is_first: true,
        is_last: true,
        category: "backlog",
        taskCount: 0,
      },
    ],
  });
  expect(sectionHeadings(text)).toEqual(["Columns:"]);
});

test("project detail headings sit in a rule that fills the line in a terminal", () => {
  const text = render(
    {
      ...plainProject,
      description: "Text",
      columns: [
        {
          id: "column-1",
          name: "Backlog",
          is_first: true,
          is_last: true,
          category: "backlog",
          taskCount: 0,
        },
      ],
    },
    { isTerminal: true, terminalWidth: 30 },
  );
  expect(sectionHeadings(text)).toEqual([
    `Description ${"-".repeat(18)}`,
    `Columns ${"-".repeat(22)}`,
  ]);
});
