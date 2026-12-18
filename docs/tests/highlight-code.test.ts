import { expect, test } from "bun:test";

import { contrastRatio } from "../foundry/contrast";
import { codeSamples } from "../foundry/samples";
import { highlightCode } from "../src/components/ui/code/highlight";
import { codeThemes } from "../src/components/ui/code/variants";

const contentIn = (role: string, tokens: ReturnType<typeof highlightCode>) =>
  tokens.filter((token) => token.role === role).map(({ content }) => content);

const shellLanguages = ["sh", "bash"];

const sootGrounds = ["#1c1815", "#0e0c0a"];

test("highlighting keeps the code unchanged", () => {
  for (const { code, lang } of codeSamples) {
    expect(
      highlightCode(code, lang)
        .map(({ content }) => content)
        .join(""),
    ).toBe(code);
  }
});

test.each(shellLanguages)("shell flags are colored apart from their values in %s", (lang) => {
  const tokens = highlightCode(
    `zinn task create MDR --title "Use --json" --priority=high -p a-b --sort=-updated # --comment`,
    lang,
  );

  expect(contentIn("constant", tokens)).toEqual(["--title", "--priority", "-p", "--sort"]);
});

test.each(shellLanguages)("numbers are colored as whole words in %s", (lang) => {
  const tokens = highlightCode(
    "zinn task list --limit 10 --due-since 2026-10-25T17:00:00+02:00 --limit=5; zinn activity view 019abcdf-1234-7",
    lang,
  );

  expect(
    contentIn("constant", tokens)
      .map((content) => content.trim())
      .filter((content) => !content.startsWith("-")),
  ).toEqual(["10", "5"]);
});

test("the sign of a diff line has the color of its line", () => {
  const tokens = highlightCode("@@ -1,3 +1,3 @@\n same\n-old\n+new\n-\n+", "diff");

  expect(contentIn("deleted", tokens).join("")).toBe("-old-");
  expect(contentIn("inserted", tokens).join("")).toBe("+new+");
});

test("every theme color has at least 4.5:1 on both Soot grounds", () => {
  for (const theme of Object.values(codeThemes)) {
    for (const className of Object.values(theme)) {
      const color = className.match(/#[0-9a-f]{6}/i)?.[0];
      expect(color).toBeDefined();

      for (const ground of sootGrounds) {
        expect(contrastRatio(color!, ground)).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});
