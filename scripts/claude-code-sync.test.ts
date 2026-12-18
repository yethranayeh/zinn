import { expect, test } from "bun:test";

import { parseViews } from "../integrations/claude-code/zinn/lib/cli-views.ts";
import { CATEGORY_LOOK, isClosed } from "../integrations/claude-code/zinn/lib/columns.ts";
import { VIEWS } from "../integrations/claude-code/zinn/tests/pane-fixtures.ts";
import { views } from "../packages/cli/src/views.ts";
import {
  CLOSED_COLUMN_CATEGORIES,
  columnCategorySchema,
} from "../packages/core/src/schemas/column.ts";

// The zinn Claude Code plugin loads without a build step, so it keeps its own copy of core's column categories.
// Its tests keep a copy of the CLI's views description, which the plugin reads from `zinn capabilities --json`.

test("the Claude Code plugin marks every column category core defines, and no other", () => {
  expect(Object.keys(CATEGORY_LOOK).sort()).toEqual([...columnCategorySchema.options].sort());
});

test("the Claude Code plugin closes the same categories as core", () => {
  const closed = columnCategorySchema.options.filter((category) =>
    isClosed({ category, isFirst: false, isLast: false }),
  );
  expect(closed.sort()).toEqual([...CLOSED_COLUMN_CATEGORIES].sort());
});

test("the Claude Code plugin's test copy of the views description is the CLI's", () => {
  expect(VIEWS).toEqual(JSON.parse(JSON.stringify(views)));
});

test("the Claude Code plugin reads the CLI's views description", () => {
  const read = parseViews(JSON.stringify({ views }));
  expect(read.ok).toBe(true);
});
