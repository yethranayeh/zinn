import { expect, test } from "bun:test";

import { CATEGORY_TONE } from "../presentation.ts";
import { columnInk } from "./column-ink.ts";

test("maps every column category to its desktop ink", () => {
  const expected: Record<string, string> = {
    info: "--icon-info-base",
    warning: "--icon-warning-base",
    success: "--icon-success-base",
    muted: "--text-weak",
  };
  for (const [category, tone] of Object.entries(CATEGORY_TONE)) {
    const ink = columnInk(category);
    if (tone === "normal") {
      expect(ink).toEqual({ color: "inherit", opacity: 1 });
      continue;
    }
    expect(String(ink.color)).toContain(expected[tone!]!);
    expect(ink.opacity).toBe(tone === "muted" ? 0.6 : 1);
  }
  expect(columnInk("Shipped")).toEqual({ color: "inherit", opacity: 1 });
  expect(columnInk(null)).toEqual({ color: "inherit", opacity: 1 });
});
