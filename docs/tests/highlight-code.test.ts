import { expect, test } from "bun:test";
import { highlightCode } from "../foundry/proposed/code/highlight";
import { codeSamples } from "../foundry/proposed/code/samples";

const contentIn = (role: string, tokens: ReturnType<typeof highlightCode>) =>
  tokens.filter(({ color }) => color === `var(--code-${role})`).map(({ content }) => content);

test("highlighting keeps the code unchanged", () => {
  for (const { code, lang } of codeSamples) {
    expect(
      highlightCode(code, lang)
        .map(({ content }) => content)
        .join(""),
    ).toBe(code);
  }
});

test("shell flags are colored apart from their values", () => {
  const tokens = highlightCode(
    `zinn task create MDR --title "Use --json" --priority=high -p a-b --sort=-updated # --comment`,
    "bash",
  );

  expect(contentIn("constant", tokens)).toEqual(["--title", "--priority", "-p", "--sort"]);
});

test("the sign of a diff line has the color of its line", () => {
  const tokens = highlightCode("@@ -1,3 +1,3 @@\n same\n-old\n+new\n-\n+", "diff");

  expect(contentIn("deleted", tokens).join("")).toBe("-old-");
  expect(contentIn("inserted", tokens).join("")).toBe("+new+");
});
