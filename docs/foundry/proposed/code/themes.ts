import type { ComponentProps } from "astro/types";
import type { Theme } from "@pierre/highlights";
import type { Code as ShikiCode } from "astro:components";

import { contrastRatio, paletteFrom } from "../../contrast";
import colorsCss from "../../../src/styles/colors.css?raw";
import darkCss from "../../../src/styles/dark.css?raw";

type Ink = {
  /** Palette token name, such as `bronze` */
  color: string;
  /** Percentage of the color that covers the ground */
  strength: number;
};

/** What each role colors. Everything else keeps the foreground. */
export const codeRoles = {
  keyword: "Keywords",
  function: "Functions and commands",
  type: "Types",
  string: "Strings",
  constant: "Numbers, booleans and flags",
  comment: "Comments",
  inserted: "Inserted lines",
  deleted: "Deleted lines",
} as const;

export type CodeRole = keyof typeof codeRoles;

const ink = (color: string, strength = 100): Ink => ({ color, strength });

const duotone = (accent: string, foreground: string): Record<CodeRole, Ink> => ({
  keyword: ink(accent),
  function: ink(accent),
  type: ink(accent, 70),
  string: ink(accent, 70),
  constant: ink(accent, 70),
  comment: ink(foreground, 50),
  inserted: ink(accent),
  deleted: ink(foreground, 50),
});

export const codeThemes = {
  duotone: {
    soot: duotone("bronze", "limestone"),
    limestone: duotone("cinnabar", "soot"),
  },
  "full-color": {
    soot: {
      keyword: ink("clay"),
      function: ink("bronze"),
      type: ink("bronze"),
      string: ink("verdigris"),
      constant: ink("cinnabar"),
      comment: ink("soot-muted-foreground"),
      inserted: ink("verdigris"),
      deleted: ink("cinnabar"),
    },
    limestone: {
      keyword: ink("cinnabar"),
      function: ink("pewter"),
      type: ink("pewter"),
      string: ink("verdigris"),
      constant: ink("clay"),
      comment: ink("muted-foreground"),
      inserted: ink("verdigris"),
      deleted: ink("cinnabar"),
    },
  },
} satisfies Record<string, Record<string, Record<CodeRole, Ink>>>;

export type CodeTheme = keyof typeof codeThemes;
export type CodeGround = keyof (typeof codeThemes)[CodeTheme];

export const codeHighlighters = ["shiki", "pierre"] as const;
export type CodeHighlighter = (typeof codeHighlighters)[number];

const lightPalette = paletteFrom(colorsCss);
// A Soot panel is dark in both site themes, so its inks come from the dark palette
const sootPalette: Record<string, string> = { ...paletteFrom(darkCss), soot: lightPalette.soot };

export function inkColor({ color, strength }: Ink, ground: CodeGround) {
  const value = ground === "soot" ? sootPalette[color] : `var(--color-${color})`;

  return strength === 100 ? value : `color-mix(in srgb, ${value} ${strength}%, transparent)`;
}

/** Contrast of an ink on its ground, in the light site theme */
export function inkContrast({ color, strength }: Ink, ground: CodeGround) {
  const palette = ground === "soot" ? sootPalette : lightPalette;

  return contrastRatio(mixHex(palette[color], palette[ground], strength), palette[ground]);
}

function mixHex(color: string, ground: string, strength: number) {
  const channels = (hex: string) => hex.match(/[0-9a-f]{2}/g)!.map((part) => parseInt(part, 16));
  const groundChannels = channels(ground);
  const mixed = channels(color).map((value, index) =>
    Math.round((value * strength + groundChannels[index] * (100 - strength)) / 100),
  );

  return `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/** The custom properties that both highlighters' themes read */
export function codeThemeProperties(theme: CodeTheme, ground: CodeGround) {
  return Object.fromEntries(
    Object.entries(codeThemes[theme][ground]).map(([role, value]) => [
      `--code-${role}`,
      inkColor(value, ground),
    ]),
  );
}

// TextMate scopes per role
const shikiScopes: Record<CodeRole, Array<string>> = {
  keyword: ["keyword.control", "keyword.operator.new", "keyword.operator.expression", "storage"],
  function: ["entity.name.function", "entity.name.command", "support.function"],
  type: ["entity.name.type", "support.type.primitive", "support.type.builtin", "support.class"],
  string: ["string.quoted", "string.template", "constant.character.escape"],
  constant: ["constant.numeric", "constant.language", "constant.other.option"],
  comment: ["comment", "punctuation.definition.comment"],
  inserted: ["markup.inserted"],
  deleted: ["markup.deleted"],
};

// Scopes inside a keyword or string that keep the foreground
const shikiForegroundScopes = [
  "storage.type.function.arrow",
  "meta.template.expression",
  "string.quoted variable.other",
  "string.quoted punctuation.definition.variable",
];

export const shikiTheme: ComponentProps<typeof ShikiCode>["theme"] = {
  name: "zinn-code",
  type: "dark",
  fg: "var(--code-foreground)",
  bg: "transparent",
  settings: [
    ...Object.entries(shikiScopes).map(([role, scope]) => ({
      scope,
      settings: { foreground: `var(--code-${role})` },
    })),
    { scope: shikiForegroundScopes, settings: { foreground: "var(--code-foreground)" } },
  ],
};

// Token types per role. A name also covers the types under it, such as keyword.control.
const pierreTokens: Record<CodeRole, Array<string>> = {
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
export const pierreTheme: Theme = {
  name: "zinn-code",
  appearance: "dark",
  cssVariables: { prefix: "--code-" },
  style: {
    syntax: Object.fromEntries(
      Object.entries(pierreTokens).flatMap(([role, tokens]) =>
        tokens.map((token) => [token, { color: role }]),
      ),
    ),
  },
};
