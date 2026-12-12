// Kept free of imports so the version check in index.ts loads nothing else
export const helpSpellings: Readonly<Array<string>> = ["-h", "--help"];
export const versionSpellings: Readonly<Array<string>> = ["-v", "--version"];

export function isHelpFlag(flag: string) {
  return helpSpellings.includes(flag);
}
