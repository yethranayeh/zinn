import type { Theme } from "@pierre/highlights";

import { codeToTokens } from "@pierre/highlights";

/** What each role colors. Everything else keeps the foreground. */
export type CodeRole =
  | "keyword"
  | "function"
  | "type"
  | "string"
  | "constant"
  | "comment"
  | "inserted"
  | "deleted";

type CodeToken = {
  content: string;
  /** Unset for code that keeps the foreground */
  role?: CodeRole;
};

// Token types per role. A name also covers the types under it, such as keyword.control.
const roleTokens: Record<CodeRole, Array<string>> = {
  keyword: ["keyword"],
  function: ["function", "constructor"],
  type: ["type"],
  string: ["string"],
  constant: ["number", "boolean", "constant"],
  comment: ["comment"],
  inserted: ["diff.plus"],
  deleted: ["diff.minus"],
};

// With a palette prefix, a color is the name of a custom property after the prefix
const theme: Theme = {
  name: "zinn-code",
  appearance: "dark",
  cssVariables: { prefix: "--code-" },
  style: {
    syntax: Object.fromEntries(
      Object.entries(roleTokens).flatMap(([role, tokens]) =>
        tokens.map((token) => [token, { color: role }]),
      ),
    ),
  },
};

// A short or long flag at the start of a word, such as -r or --title
const flagPattern = /(?<!\S)--?[a-z][\w-]*/gi;

const shellLanguages = new Set(["sh", "bash", "shell"]);

// The highlighter returns each role as a prefixed custom property
function colorRole(color: string | undefined): CodeRole | undefined {
  const match = color?.match(/^var\(--code-([a-z]+)\)$/);

  return match?.[1] as CodeRole | undefined;
}

/** Splits code into tokens, each with the role that colors it */
export function highlightCode(code: string, lang: string): Array<CodeToken> {
  const isShell = shellLanguages.has(lang);
  const flags = isShell ? [...code.matchAll(flagPattern)] : [];

  const { tokens: lines, fg } = codeToTokens(code, { lang, theme });

  return lines.flatMap((line, lineIndex) => {
    const tokens = line.flatMap(({ content, offset, color }, tokenIndex): Array<CodeToken> => {
      if (color !== fg) {
        const role = colorRole(color);
        const isPartOfWord =
          isShell && role === "constant" && !isWholeWord(code, offset, content.trimEnd());

        return [{ content, role: isPartOfWord ? undefined : role }];
      }

      if (lang === "diff" && tokenIndex === 0) {
        return [{ content, role: diffLineRole(content) }];
      }

      return colorFlags(content, offset, flags);
    });

    return lineIndex === 0 ? tokens : [{ content: "\n" }, ...tokens];
  });
}

// The highlighter colors the digits inside a timestamp or an ID as numbers
function isWholeWord(code: string, offset: number, word: string) {
  const before = code.slice(0, offset);
  const after = code.slice(offset + word.length);

  return /(^|[\s=])$/.test(before) && /^($|[\s;|&)])/.test(after);
}

// The highlighter gives the leading + or - of a diff line no color of its own
function diffLineRole(content: string): CodeRole | undefined {
  if (content.startsWith("+")) {
    return "inserted";
  }

  return content.startsWith("-") ? "deleted" : undefined;
}

// The highlighter returns shell flags together with the plain arguments around them
function colorFlags(
  content: string,
  offset: number,
  flags: Array<RegExpExecArray>,
): Array<CodeToken> {
  const tokens: Array<CodeToken> = [];
  let position = 0;

  for (const { 0: flag, index } of flags) {
    const start = index - offset;
    if (start < position || start >= content.length) {
      continue;
    }

    const end = start + flag.length;
    tokens.push(
      { content: content.slice(position, start) },
      { content: content.slice(start, end), role: "constant" },
    );
    position = end;
  }

  return [...tokens, { content: content.slice(position) }].filter((token) => token.content);
}
