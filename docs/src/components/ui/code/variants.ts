import type { CodeRole } from "./highlight";

// The colors are fixed, because Code always sits on Soot in both site themes.
export const codeThemes = {
  "full-color": {
    keyword: "text-[#c16d4a]",
    function: "text-[#cca15e]",
    type: "text-[#cca15e]",
    string: "text-[#4b917f]",
    constant: "text-[#e15647]",
    comment: "text-[#908876]",
    inserted: "text-[#4b917f]",
    deleted: "text-[#e15647]",
  },
  duotone: {
    keyword: "text-[#cca15e]",
    function: "text-[#cca15e]",
    type: "text-[#9c7c4a]",
    string: "text-[#9c7c4a]",
    constant: "text-[#9c7c4a]",
    comment: "text-[#888276]",
    inserted: "text-[#cca15e]",
    deleted: "text-[#888276]",
  },
} as const satisfies Record<string, Record<CodeRole, string>>;

export type CodeTheme = keyof typeof codeThemes;

export const defaultCodeTheme: CodeTheme = "full-color";
