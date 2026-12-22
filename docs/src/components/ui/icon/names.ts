// The symbols in public/icons.svg that Icon can currenlty show
export const iconNames = [
  "external-link",
  "copy",
  "check",
  "arrow-left",
  "arrow-right",
  "download",
  "close",
  "search",
  "menu",
  "play",
  "pause",
  "volume",
  "volume-x",
  // Drawn for zinn.sh, not part of Pixelarticons
  "maximize",
  "minimize",
  "plus",
] as const;

export type IconName = (typeof iconNames)[number];
