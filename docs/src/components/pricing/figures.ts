import {
  databaseSizes,
  exactBytes,
  groupedNumber,
  largeListCost,
  memoryLabel,
  pricingCommands,
  pricingEnvironment,
  pricingRelease,
  pricingTotals,
  sizeLabel,
  telemetryCost,
} from "../../config/pricing";

/**
 * Calculator stops: one comment per task sharing the pricing config's fixture and method.
 * 100, 1_000 and 10_000 tasks come from the same run as the command figures.
 * Only `markedStops` get a mark.
 */
export const calculatorStops = [
  {
    tasks: 1,
    databaseBytes: 126_976,
    seconds: 0.08,
    memoryBytes: 64_397_312,
    outputBytes: 64,
    jsonOutputBytes: 770,
  },
  {
    tasks: 10,
    databaseBytes: 159_744,
    seconds: 0.08,
    memoryBytes: 64_913_408,
    outputBytes: 650,
    jsonOutputBytes: 7_674,
  },
  {
    tasks: 100,
    databaseBytes: 491_520,
    seconds: 0.08,
    memoryBytes: 66_043_904,
    outputBytes: 6_600,
    jsonOutputBytes: 76_795,
  },
  {
    tasks: 1_000,
    databaseBytes: 3_137_536,
    seconds: 0.09,
    memoryBytes: 75_980_800,
    outputBytes: 67_000,
    jsonOutputBytes: 768_896,
  },
  {
    tasks: 1_585,
    databaseBytes: 4_845_568,
    seconds: 0.1,
    memoryBytes: 84_008_960,
    outputBytes: 106_195,
    jsonOutputBytes: 1_219_346,
  },
  {
    tasks: 2_512,
    databaseBytes: 7_585_792,
    seconds: 0.11,
    memoryBytes: 91_119_616,
    outputBytes: 168_304,
    jsonOutputBytes: 1_933_136,
  },
  {
    tasks: 3_981,
    databaseBytes: 11_902_976,
    seconds: 0.12,
    memoryBytes: 113_655_808,
    outputBytes: 266_727,
    jsonOutputBytes: 3_064_266,
  },
  {
    tasks: 6_310,
    databaseBytes: 18_796_544,
    seconds: 0.15,
    memoryBytes: 132_268_032,
    outputBytes: 422_770,
    jsonOutputBytes: 4_857_596,
  },
  {
    tasks: 7_943,
    databaseBytes: 23_613_440,
    seconds: 0.17,
    memoryBytes: 162_807_808,
    outputBytes: 532_181,
    jsonOutputBytes: 6_115_006,
  },
  {
    tasks: 10_000,
    databaseBytes: 29_597_696,
    seconds: largeListCost.seconds,
    memoryBytes: largeListCost.memoryBytes,
    outputBytes: largeListCost.output,
    jsonOutputBytes: 7_698_897,
  },
];

export const defaultStop = 2;

/** The slider draws a mark at these stops */
export const markedStops = [1, 10, 100, 1_000, 10_000];

/** Zinn's own code as a share of the whole download */
export const netShare = pricingTotals.softwareDownload / pricingTotals.download;

/**
 * Estimated processor energy above idle, 100-task fixture, M4 MacBook Pro on AC, on the CLI
 * release `pricingEnvironment` names. Median of five 20-second blocks per command, measured
 * with `powermetrics`.
 */
export const energyPerCommand: Record<string, string> = {
  "zinn task list": "0.15 mWh",
  "zinn task list --json": "0.15 mWh",
  "zinn task view": "0.15 mWh",
  "zinn task create": "0.16 mWh",
};

/** `node -e 0`, measured the same way. */
export const nodeEnergyLabel = "0.06 mWh";

export const energyMethodNote = "Estimated processor energy above idle, on an M4 MacBook Pro.";

/** The energy figure measurement tool credit */
export const benchdownCredit = {
  text: "Processor energy measured with",
  linkLabel: "benchdown",
  href: "https://www.aktasalper.com/benchdown/",
};

export const energyLabel = (command: string) => energyPerCommand[command] ?? "Measuring";

export const comparison = [
  ["Monetary charge", "None"],
  ["License", "MIT"],
  ["Accounts", "None to create"],
  ["Seats", "None to find"],
  ["Agents", "Bring your own"],
  ["Renewal", "Updates, when you want them"],
  ["Annual discount", "Nothing to discount"],
  ["Your data", "On your machine"],
];

const largestStop = calculatorStops[calculatorStops.length - 1];

export const questions: Array<{ q: string; a: string; code?: string; after?: string }> = [
  {
    q: "Can I cancel anytime?",
    a: "Yes.",
    code: "npm uninstall -g @zinn-dev/cli",
    after: "Uninstalling leaves your data in place, in the Zinn directory.",
  },
  {
    q: "Is there a free trial?",
    a: "You are free to try, and encouraged to keep using it.",
  },
  {
    q: "Do you offer annual billing?",
    a: "Billing happens when you update, and you choose when.",
    code: "npm i -g @zinn-dev/cli@latest",
  },
  {
    q: "What are the overage charges?",
    a: `Commands cost more as a project grows. Listing ${groupedNumber(largestStop.tasks)} tasks takes ${largestStop.seconds.toFixed(2)} seconds and ${memoryLabel(largestStop.memoryBytes)}. The calculator above has the other sizes.`,
  },
  {
    q: "Do you offer refunds?",
    a: "You can uninstall and your lost disk bytes come back. Memory already comes back every time a command exits. The electricity does not come back.",
  },
  {
    q: "Does it cost anything when I am not using it?",
    a: "No. Zinn runs only when you call it. No background process, no memory, no writes.",
  },
];

const releaseNote =
  pricingRelease.cli === pricingEnvironment.cli
    ? `All figures are from CLI ${pricingEnvironment.cli}.`
    : `Package and compile cache sizes are from CLI ${pricingRelease.cli}. Database sizes, memory, time, output and electricity are from CLI ${pricingEnvironment.cli}.`;

export const measurementNote = `${releaseNote} Memory and time are medians of 30 runs on Node ${pricingEnvironment.node}, ${pricingEnvironment.platform}, with the compile cache already written. Each task has a ${pricingEnvironment.titleChars}-character title, a ${pricingEnvironment.descriptionChars}-character description and one ${pricingEnvironment.commentChars}-character comment.`;

export const storageNote = `An empty database is ${sizeLabel(databaseSizes.empty)}. In large projects, a task adds about ${sizeLabel(databaseSizes.task)} and a comment about ${sizeLabel(databaseSizes.comment)}.`;

/** Records differ by a few dozen bytes between commands, so the note rounds to tens */
const recordBytesShown = Math.round(telemetryCost.recordBytes / 10) * 10;

/** The usage record note, split around its link so the page and its markdown twin each render the link */
export const telemetryNote = {
  text: `Each task command also appends about ${sizeLabel(recordBytesShown)} to a local usage record, up to ${telemetryCost.maxMegabytes} MB and kept ${telemetryCost.maxAgeDays} days.`,
  linkLabel: "Telemetry settings",
  href: "/docs/data/telemetry",
  after: "turn it off.",
};

const firstCommand = pricingCommands[0];

/** fill is how much of the step's bar is drawn, from 0 to 1 */
export const storySteps = [
  {
    name: "Download",
    figure: sizeLabel(pricingTotals.download),
    text: `Over your connection, once per update. ${exactBytes(pricingTotals.download)} in one compressed package.`,
    fill: 1 / 3,
  },
  {
    name: "Unpack",
    figure: sizeLabel(pricingTotals.unpacked),
    text: `On your disk, in ${groupedNumber(pricingTotals.files)} files. Running Zinn adds a compile cache of about ${sizeLabel(pricingTotals.compileCache)}, so later commands start faster.`,
    fill: 2 / 3,
  },
  {
    name: "First command",
    figure: `${memoryLabel(firstCommand.memoryBytes)}, ${firstCommand.seconds.toFixed(2)} s`,
    text: "Memory and time for one task list. Memory comes back when it exits.",
    fill: 1,
  },
  {
    name: "Idle",
    figure: "Nothing",
    text: "The command has exited. No background process, no memory, and no writes until you call it again.",
    fill: 0,
  },
];
