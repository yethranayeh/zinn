import { expect, test } from "bun:test";

import { replaceControlCharacters } from "./control-characters";

test("control characters print as one question mark each, keeping tabs and line breaks", () => {
  const stored = "a\x1b]0;title\x07b\x9bc\x7fd\re\tf\r\ng\nh";
  const shown = replaceControlCharacters(stored);
  expect(shown).toBe("a?]0;title?b?c?d?e\tf\r\ng\nh");
  expect(shown).toHaveLength(stored.length);
});

test("text on one line replaces tabs and line breaks too", () => {
  expect(replaceControlCharacters("a\tb\r\nc\x1b", { keepsLineBreaks: false })).toBe("a?b??c?");
});
