import {
  databaseSizes,
  groupedNumber,
  memoryLabel,
  outputLabel,
  pricingEnvironment,
  pricingRelease,
  pricingTotals,
  sizeLabel,
} from "../../config/pricing";
import {
  calculatorStops,
  energyLabel,
  energyMethodNote,
  nodeEnergyLabel,
} from "../pricing/figures";

/** Measured figures and shared copy for /performance and its Markdown twin. */

export const milliseconds = (seconds: number) => `${Math.round(seconds * 1000)} ms`;
export const memory = memoryLabel;
export const output = outputLabel;
export const size = sizeLabel;
export const count = groupedNumber;

export interface CommandBenchmark {
  command: string;
  p50: number;
  p95: number;
  memoryBytes: number;
  outputBytes: number;
}

const listCommand: CommandBenchmark = {
  command: "zinn task list",
  p50: 0.0808,
  p95: 0.0821,
  memoryBytes: 66_043_904,
  outputBytes: 6_600,
};

const listJsonCommand: CommandBenchmark = {
  command: "zinn task list --json",
  p50: 0.0807,
  p95: 0.0824,
  memoryBytes: 66_060_288,
  outputBytes: 76_795,
};

const viewCommand: CommandBenchmark = {
  command: "zinn task view BNCH-50",
  p50: 0.0792,
  p95: 0.0806,
  memoryBytes: 64_086_016,
  outputBytes: 615,
};

const createCommand: CommandBenchmark = {
  command: "zinn task create",
  p50: 0.1014,
  p95: 0.1037,
  memoryBytes: 66_224_128,
  outputBytes: 66,
};

const moveCommand: CommandBenchmark = {
  command: "zinn task move BNCH-50 TODO",
  p50: 0.1007,
  p95: 0.1021,
  memoryBytes: 65_052_672,
  outputBytes: 62,
};

const searchCommand: CommandBenchmark = {
  command: "zinn task search amarillo BNCH",
  p50: 0.1084,
  p95: 0.11,
  memoryBytes: 78_274_560,
  outputBytes: 1_293,
};

const backupCommand: CommandBenchmark = {
  command: "zinn backup",
  p50: 0.1161,
  p95: 0.1207,
  memoryBytes: 65_290_240,
  outputBytes: 137,
};

/** The 100-task fixture, 30 runs after 3 warmups, CLI 0.49.0. */
export const commands: Array<CommandBenchmark> = [
  listCommand,
  listJsonCommand,
  viewCommand,
  createCommand,
  moveCommand,
  searchCommand,
  backupCommand,
];

function calculatorStop(tasks: number) {
  const entry = calculatorStops.find((candidate) => candidate.tasks === tasks);
  if (!entry) {
    throw new Error(`Missing calculator stop: ${tasks}`);
  }
  return entry;
}

const stop100 = calculatorStop(100);
const stop1k = calculatorStop(1_000);
const stop10k = calculatorStop(10_000);

/** Commands that read no database, from the same record. */
const nodeAlone = {
  p50: 0.0381,
  memoryBytes: pricingEnvironment.nodeMemoryBytes,
};
const helpCommand = { command: "zinn --help", p50: 0.0657 };

export interface ProjectSize {
  tasks: number;
  databaseBytes: number;
  p50: number;
  memoryBytes: number;
  outputBytes: number;
}

/** `zinn task list --json` at each size, 30 runs after 3 warmups, CLI 0.49.0. */
export const projectSizes: Array<ProjectSize> = [
  {
    tasks: stop100.tasks,
    databaseBytes: stop100.databaseBytes,
    p50: listJsonCommand.p50,
    memoryBytes: listJsonCommand.memoryBytes,
    outputBytes: listJsonCommand.outputBytes,
  },
  {
    tasks: stop1k.tasks,
    databaseBytes: stop1k.databaseBytes,
    p50: 0.0906,
    memoryBytes: 78_536_704,
    outputBytes: stop1k.jsonOutputBytes,
  },
  {
    tasks: stop10k.tasks,
    databaseBytes: stop10k.databaseBytes,
    p50: 0.185,
    memoryBytes: 204_046_336,
    outputBytes: stop10k.jsonOutputBytes,
  },
];

// TODO: add the 100,000-task row once measured. The fixture is about 286 MB.

export interface Figure {
  label: string;
  value: string;
}

export interface SplitPart {
  label: string;
  detail?: string;
  value: string;
  /** Width in the bar, in the unit the other parts use */
  amount: number;
  /** Background utility for the bar segment and its legend mark */
  color: string;
}

export interface Split {
  label: string;
  total: string;
  parts: Array<SplitPart>;
}

const commentBytes = stop10k.tasks * databaseSizes.comment;
const taskBytes = stop10k.databaseBytes - databaseSizes.empty - commentBytes;

/** The largest measured database, by what fills it. */
export const storageSplit: Split = {
  label: `${count(stop10k.tasks)} tasks, one comment each`,
  total: size(stop10k.databaseBytes),
  parts: [
    {
      label: "Tasks",
      detail: `${size(databaseSizes.task)} each`,
      value: size(taskBytes),
      amount: taskBytes,
      color: "bg-verdigris",
    },
    {
      label: "Comments",
      detail: `${size(databaseSizes.comment)} each`,
      value: size(commentBytes),
      amount: commentBytes,
      color: "bg-bronze",
    },
    {
      label: "Empty database",
      value: size(databaseSizes.empty),
      amount: databaseSizes.empty,
      color: "bg-pewter",
    },
  ],
};

export interface FlowStep {
  id: string;
  title: string;
  /** What the step does, in a few words */
  action: string;
  note: string;
  /** Measured values only. The first one leads. */
  figures: Array<Figure>;
  input: string;
  output: string;
}

export type FlowId = "read" | "write";

export interface Flow {
  id: FlowId;
  name: string;
  command: string;
  summary: string;
  figures: Array<Figure>;
  timeSplit: Split;
  steps: Array<FlowStep>;
}

function flowFigures(entry: CommandBenchmark): Array<Figure> {
  return [
    { label: "Time", value: milliseconds(entry.p50) },
    { label: "Peak memory", value: memory(entry.memoryBytes) },
    { label: "Output", value: output(entry.outputBytes) },
    { label: "Energy above idle", value: energyLabel(entry.command) },
  ];
}

/** Splits a command's time by what it adds over Node alone and over `zinn --help`. */
function timeSplit(entry: CommandBenchmark): Split {
  const node = Math.round(nodeAlone.p50 * 1000);
  const help = Math.round(helpCommand.p50 * 1000);
  const total = Math.round(entry.p50 * 1000);

  return {
    label: "Time split",
    total: `${total} ms`,
    parts: [
      { label: "Node alone", value: `${node} ms`, amount: node, color: "bg-pewter" },
      {
        label: `${helpCommand.command} adds`,
        value: `${help - node} ms`,
        amount: help - node,
        color: "bg-clay",
      },
      {
        label: "This command adds",
        value: `${total - help} ms`,
        amount: total - help,
        color: "bg-bronze",
      },
    ],
  };
}

const nodeStep: FlowStep = {
  id: "node",
  title: "Node",
  action: "Starts",
  note: "Node starts before any Zinn code runs. These figures are for Node with nothing to do.",
  figures: [
    { label: "Time alone", value: milliseconds(nodeAlone.p50) },
    { label: "Memory alone", value: memory(nodeAlone.memoryBytes) },
  ],
  input: "Command",
  output: "Process",
};

const readFlow: Flow = {
  id: "read",
  name: "Read",
  command: listJsonCommand.command,
  summary: "An agent asks for a project's tasks and reads them as JSON.",
  figures: flowFigures(listJsonCommand),
  timeSplit: timeSplit(listJsonCommand),
  steps: [
    {
      id: "agent",
      title: "Agent",
      action: "Runs the command",
      note: "The agent runs one command and waits for it to exit.",
      figures: [{ label: "Waits", value: milliseconds(listJsonCommand.p50) }],
      input: "Tasks",
      output: "Command",
    },
    nodeStep,
    {
      id: "cli",
      title: "CLI",
      action: "Reads the arguments",
      note: "The CLI loads, reads the arguments and picks the operation to run.",
      figures: [],
      input: "Arguments",
      output: "Operation",
    },
    {
      id: "core",
      title: "Core",
      action: "Checks the request",
      note: "Core checks the request and asks the database for the project's tasks.",
      figures: [],
      input: "Operation",
      output: "Query",
    },
    {
      id: "sqlite",
      title: "SQLite",
      action: "Finds the tasks",
      note: "SQLite reads the tasks from one file on your disk.",
      figures: [
        { label: "Database", value: size(stop100.databaseBytes) },
        { label: "Tasks", value: count(stop100.tasks) },
      ],
      input: "Query",
      output: "Rows",
    },
    {
      id: "output",
      title: "Output",
      action: "Prints JSON",
      note: "The CLI prints the tasks as JSON for the agent to read. Then the process exits.",
      figures: [{ label: "JSON", value: output(listJsonCommand.outputBytes) }],
      input: "Rows",
      output: "Tasks",
    },
  ],
};

const writeFlow: Flow = {
  id: "write",
  name: "Write",
  command: createCommand.command,
  summary: "An agent creates one task and gets a short confirmation.",
  figures: flowFigures(createCommand),
  timeSplit: timeSplit(createCommand),
  steps: [
    {
      id: "agent",
      title: "Agent",
      action: "Runs the command",
      note: "The agent sends the new task and waits for the command to exit.",
      figures: [{ label: "Waits", value: milliseconds(createCommand.p50) }],
      input: "Confirmation",
      output: "Command",
    },
    nodeStep,
    {
      id: "cli",
      title: "CLI",
      action: "Reads the arguments",
      note: "The CLI loads, reads the title and other fields, and picks the operation to run.",
      figures: [],
      input: "Arguments",
      output: "Operation",
    },
    {
      id: "core",
      title: "Core",
      action: "Checks the fields",
      note: "Core checks the fields before anything is written.",
      figures: [],
      input: "Operation",
      output: "New task",
    },
    {
      id: "sqlite",
      title: "SQLite",
      action: "Saves the task",
      note: "SQLite saves the task to one file on your disk.",
      figures: [{ label: "Database", value: size(stop100.databaseBytes) }],
      input: "New task",
      output: "Saved task",
    },
    {
      id: "output",
      title: "Output",
      action: "Prints a confirmation",
      note: "The CLI prints the new task on one line. Then the process exits.",
      figures: [{ label: "Text", value: output(createCommand.outputBytes) }],
      input: "Saved task",
      output: "Confirmation",
    },
  ],
};

export const flows: Array<Flow> = [readFlow, writeFlow];

const releaseNote =
  pricingRelease.cli === pricingEnvironment.cli
    ? `Measured with CLI ${pricingEnvironment.cli}`
    : `Package sizes are from CLI ${pricingRelease.cli}. Everything else was measured with CLI ${pricingEnvironment.cli}`;

export const copy = {
  title: `A task list takes ${milliseconds(listJsonCommand.p50)}.`,
  intro: `Zinn runs when you call it, does its work and exits. Starting Node alone takes ${milliseconds(nodeAlone.p50)}.`,
  fixture: `${pricingEnvironment.tasks} tasks, 1 comment each. CLI ${pricingEnvironment.cli}, ${pricingEnvironment.platform}.`,
  flow: "From an agent to SQLite and back.",
  timeSplit: "Each part is the median time of a separate command, minus the one before it.",
  commands: `Each command runs against ${pricingEnvironment.tasks} tasks with one comment each. p50 is the median time. 95% of runs finish within p95.`,
  projectSize: `Every row lists the whole project as JSON. Each task has one comment.`,
  storage: "Zinn keeps every project in one SQLite file. It grows with each task and comment.",
  package: `The CLI package downloads ${size(pricingTotals.download)} and unpacks to ${size(pricingTotals.unpacked)} in ${count(pricingTotals.files)} files.`,
  method: `${releaseNote} on Node ${pricingEnvironment.node}, ${pricingEnvironment.platform}. Times and peak memory are medians of 30 runs, and p95 is the nearest rank of those 30. Runs start with the compile cache already written. Each task has a ${pricingEnvironment.titleChars}-character title, a ${pricingEnvironment.descriptionChars}-character description and one ${pricingEnvironment.commentChars}-character comment.`,
  energy: `${energyMethodNote} Node alone uses ${nodeEnergyLabel}.`,
};
