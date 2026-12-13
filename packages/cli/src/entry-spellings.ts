// Kept free of imports: the entry in index.ts reads it before anything else loads
export const helpSpellings: Readonly<Array<string>> = ["-h", "--help"];
export const versionSpellings: Readonly<Array<string>> = ["-v", "--version"];
/** Every word that names the discovery command, with its aliases */
export const discoverySpellings: Readonly<Array<string>> = ["capabilities"];

export function isHelpFlag(flag: string) {
  return helpSpellings.includes(flag);
}

/** True when any argument names the discovery command. A false match only costs the compile cache */
export function mayBeDiscovery(args: Readonly<Array<string>>) {
  return args.some((arg) => discoverySpellings.includes(arg));
}
