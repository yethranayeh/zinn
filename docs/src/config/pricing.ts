/**
 * Package sizes come from the CLI release `pricingRelease` names, commands and databases from the
 *  release `pricingEnvironment` names.
 * The CLI is one package that bundles its core and libraries. Each part's download is its share of
 *  the compressed tarball, so the parts add up to the bytes a client downloads. Unpacked bytes are
 *  what npm writes to disk.
 * The fixture is one project whose tasks each have a
 *  40-character title, a 200-character description and one 200-character
 *  comment. Memory is the node process's peak resident set size and, like time,
 *  the median of 30 runs on the Node and platform `pricingEnvironment` names.
 * File sizes are read after the writing process exits.
 *
 * The per-part figures are the measurement record. The page presents Zinn's
 *  package as a whole, so it renders the totals only and names no dependency.
 */
export type PricingPackage = {
  name: string;
  version: string;
  /** Compressed bytes of this part in the registry tarball */
  download: number;
  /** Bytes npm writes to disk */
  unpacked: number;
  /** True for the packages Zinn publishes */
  zinn: boolean;
};

export const pricingPackages: Array<PricingPackage> = [
  {
    name: "@zinn-dev/cli",
    version: "0.49.0",
    download: 91_376,
    unpacked: 375_498,
    zinn: true,
  },
  {
    name: "@zinn-dev/core",
    version: "0.38.0",
    download: 73_266,
    unpacked: 327_930,
    zinn: true,
  },
  {
    name: "zod",
    version: "4.6.7",
    download: 41_536,
    unpacked: 214_949,
    zinn: false,
  },
  {
    name: "uuid",
    version: "14.0.3",
    download: 1_318,
    unpacked: 4_142,
    zinn: false,
  },
  {
    name: "fractional-indexing",
    version: "4.0.0",
    download: 4_459,
    unpacked: 14_880,
    zinn: false,
  },
];

const sum = (values: Array<number>) => values.reduce((total, value) => total + value, 0);
const zinnPackages = pricingPackages.filter((entry) => entry.zinn);

export const pricingTotals = {
  download: sum(pricingPackages.map((entry) => entry.download)),
  unpacked: sum(pricingPackages.map((entry) => entry.unpacked)),
  files: 9,
  /** Node's compile cache for the CLI, which Zinn keeps in the Zinn folder */
  compileCache: 211_052,
  /** Zinn's own parts alone, without the libraries bundled with them. */
  softwareDownload: sum(zinnPackages.map((entry) => entry.download)),
};

/** The release the package and compile cache sizes come from */
export const pricingRelease = {
  cli: "0.49.0",
  /** From the registry metadata of the published package */
  integrity:
    "sha512-0EWD7nu1Vioem0SmzLYey95jCov7740PcN9auzmNY4yNWIGVZ0/3qpkWDafItQb3KLqIHeFTQfWoX7Puyqs3lA==",
};

export const pricingEnvironment = {
  measured: "2026-12-22",
  cli: "0.49.0",
  node: "26.13.0",
  platform: "macOS arm64",
  tasks: 100,
  comments: 100,
  titleChars: 40,
  descriptionChars: 200,
  commentChars: 200,
  /** Peak memory of `node -e 0`, Node with no script loaded. */
  nodeMemoryBytes: 38_150_144,
};

export type CommandCost = {
  command: string;
  /** Peak resident set size of the node process. */
  memoryBytes: number;
  seconds: number;
  /** Bytes written to stdout. */
  output: number;
};

/** Against the fixture at 100 tasks with 100 comments. */
export const pricingCommands: Array<CommandCost> = [
  { command: "zinn task list", memoryBytes: 66_043_904, seconds: 0.08, output: 6_600 },
  { command: "zinn task list --json", memoryBytes: 66_060_288, seconds: 0.08, output: 76_795 },
  { command: "zinn task view", memoryBytes: 64_086_016, seconds: 0.08, output: 615 },
  { command: "zinn task create", memoryBytes: 66_224_128, seconds: 0.1, output: 66 },
];

/** `zinn task list` against the fixture at 10_000 tasks with 10_000 comments. */
export const largeListCost: CommandCost = {
  command: "zinn task list",
  memoryBytes: 180_461_568,
  seconds: 0.19,
  output: 680_000,
};

export const databaseSizes = {
  /** The database file once the schema and one project exist */
  empty: 126_976,
  /** Growth per task from 1_000 to 10_000 tasks without comments */
  task: 1_616,
  /** Growth per comment, 10_000 tasks with their comments against 10_000 without */
  comment: 1_324,
};

/** Local usage records as shipped. recordBytes is what one `zinn task list` against the fixture appends. */
export const telemetryCost = {
  recordBytes: 369,
  maxMegabytes: 100,
  maxAgeDays: 90,
};

export { exactBytes, groupedNumber, memoryLabel, outputLabel, sizeLabel } from "./pricing-labels";
