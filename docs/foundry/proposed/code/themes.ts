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
  duotone: {
    soot: duotone("bronze", "limestone"),
    limestone: duotone("cinnabar", "soot"),
  },
} satisfies Record<string, Record<string, Record<CodeRole, Ink>>>;

export type CodeTheme = keyof typeof codeThemes;
export type CodeGround = keyof (typeof codeThemes)[CodeTheme];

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

/** The custom properties that color the tokens, one per role */
export function codeThemeProperties(theme: CodeTheme, ground: CodeGround) {
  return Object.fromEntries(
    Object.entries(codeThemes[theme][ground]).map(([role, value]) => [
      `--code-${role}`,
      inkColor(value, ground),
    ]),
  );
}
