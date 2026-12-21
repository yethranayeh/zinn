/**
 * Package sizes come from the CLI release `pricingRelease` names, commands and databases from the
 *  release `pricingEnvironment` names.
 * The CLI is one package that bundles its core and libraries. Each part's download is its share of
 *  the compressed tarball, so the parts add up to the bytes a client downloads. Unpacked bytes are
 *  what npm writes to disk.
 * The fixture is one project whose tasks each have a
 *  40-character title, a 200-character description and one 200-character
 *  comment. Memory is the node process's peak resident set size and, like time,
 *  the median of five runs on the Node and platform `pricingEnvironment` names.
 * File sizes are read after the writing process exits.
 *
 * The per-part figures are the measurement record. The page presents Zinn's
 *  package as a whole, so it renders the totals only and names no dependency.
 */
export interface PricingPackage {
  name: string;
  version: string;
  /** Compressed bytes of this part in the registry tarball */
  download: number;
  /** Bytes npm writes to disk */
  unpacked: number;
  /** True for the packages Zinn publishes */
  zinn: boolean;
}

export const pricingPackages: Array<PricingPackage> = [
  {
    name: "@zinn-dev/cli",
    version: "0.48.0",
    download: 89_036,
    unpacked: 367_099,
    zinn: true,
  },
  {
    name: "@zinn-dev/core",
    version: "0.37.0",
    download: 71_864,
    unpacked: 321_512,
    zinn: true,
  },
  {
    name: "zod",
    version: "4.6.7",
    download: 41_534,
    unpacked: 214_949,
    zinn: false,
  },
  {
    name: "uuid",
    version: "14.0.3",
    download: 1_365,
    unpacked: 4_142,
    zinn: false,
  },
  {
    name: "fractional-indexing",
    version: "4.0.0",
    download: 4_394,
    unpacked: 14_880,
    zinn: false,
  },
];

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const zinnPackages = pricingPackages.filter((entry) => entry.zinn);

export const pricingTotals = {
  download: sum(pricingPackages.map((entry) => entry.download)),
  unpacked: sum(pricingPackages.map((entry) => entry.unpacked)),
  files: 9,
  /** Node's compile cache for the CLI, which Zinn keeps in the Zinn folder */
  compileCache: 208_100,
  /** Zinn's own parts alone, without the libraries bundled with them. */
  softwareDownload: sum(zinnPackages.map((entry) => entry.download)),
};

/** The release the package and compile cache sizes come from */
export const pricingRelease = {
  cli: "0.48.0",
  /** From the registry metadata of the published package */
  integrity:
    "sha512-hDE9CmVpuAW6+W/VKwNkudAQn6OWOBFuXY98P9BkMTSA0WgKemkXXcKbwckYkOdXQjfjZbrkOpKw/I0m054EIg==",
};

export const pricingEnvironment = {
  measured: "2026-11-08",
  cli: "0.44.0",
  node: "26.13.0",
  platform: "macOS arm64",
  tasks: 100,
  comments: 100,
  titleChars: 40,
  descriptionChars: 200,
  commentChars: 200,
  /** Peak memory of `node -e 0`, Node with no script loaded. */
  nodeMemoryBytes: 38_125_568,
};

export interface CommandCost {
  command: string;
  /** Peak resident set size of the node process. */
  memoryBytes: number;
  seconds: number;
  /** Bytes written to stdout. */
  output: number;
}

/** Against the fixture at 100 tasks with 100 comments. */
export const pricingCommands: CommandCost[] = [
  { command: "zinn task list", memoryBytes: 81_920_000, seconds: 0.12, output: 6_600 },
  { command: "zinn task list --json", memoryBytes: 82_280_448, seconds: 0.12, output: 71_495 },
  { command: "zinn task view", memoryBytes: 79_429_632, seconds: 0.11, output: 737 },
  { command: "zinn task create", memoryBytes: 80_887_808, seconds: 0.16, output: 66 },
];

/** `zinn task list` against the fixture at 10_000 tasks with 10_000 comments. */
export const largeListCost: CommandCost = {
  command: "zinn task list",
  memoryBytes: 187_957_248,
  seconds: 3.7,
  output: 680_000,
};

export const databaseSizes = {
  /** The database file once the schema and one project exist */
  empty: 122_880,
  /** Growth per task from 1_000 to 10_000 tasks without comments */
  task: 1_561,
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
