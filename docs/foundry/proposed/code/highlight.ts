import type { Theme } from "@pierre/highlights";
import type { CodeRole } from "./themes";

import { codeToTokens } from "@pierre/highlights";

export type CodeLanguage = "bash" | "diff" | "json" | "ts";

type CodeToken = {
  content: string;
  /** Unset for code that keeps the foreground */
  color?: string;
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

const roleColor = (role: CodeRole) => `var(--code-${role})`;

/** Splits code into tokens, each with the color of its role */
export function highlightCode(code: string, lang: CodeLanguage): CodeToken[] {
  const flags = lang === "bash" ? [...code.matchAll(flagPattern)] : [];

  const { tokens: lines, fg } = codeToTokens(code, { lang, theme });

  return lines.flatMap((line, lineIndex) => {
    const tokens = line.flatMap(({ content, offset, color }, tokenIndex): CodeToken[] => {
      if (color !== fg) {
        return [{ content, color }];
      }

      if (lang === "diff" && tokenIndex === 0) {
        return [{ content, color: diffLineColor(content) }];
      }

      return colorFlags(content, offset, flags);
    });

    return lineIndex === 0 ? tokens : [{ content: "\n" }, ...tokens];
  });
}

// The highlighter gives the leading + or - of a diff line no color of its own
function diffLineColor(content: string) {
  if (content.startsWith("+")) {
    return roleColor("inserted");
  }

  return content.startsWith("-") ? roleColor("deleted") : undefined;
}

// The highlighter returns shell flags together with the plain arguments around them
function colorFlags(content: string, offset: number, flags: RegExpExecArray[]): CodeToken[] {
  const tokens: CodeToken[] = [];
  let position = 0;

  for (const { 0: flag, index } of flags) {
    const start = index - offset;
    if (start < position || start >= content.length) {
      continue;
    }

    const end = start + flag.length;
    tokens.push(
      { content: content.slice(position, start) },
      { content: content.slice(start, end), color: roleColor("constant") },
    );
    position = end;
  }

  return [...tokens, { content: content.slice(position) }].filter((token) => token.content);
}
