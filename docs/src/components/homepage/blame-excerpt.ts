import { credits, description, fields, outputLines, task } from "../blame/example";

const ELLIPSIS = "...";

const priority = fields.find((field) => field.name === "Priority")!;
const agentCredit = credits.find((credit) => credit.ref === description[1]!.ref)!;
const eventStart = outputLines.indexOf(agentCredit.ref);

const shownLines = new Set([
  outputLines.indexOf(`${priority.name}: ${priority.value} [${priority.ref}]`),
  ...description.map((row) => outputLines.indexOf(`${row.line} | [${row.ref}] | ${row.text}`)),
  eventStart,
  ...[
    agentCredit.name,
    `Kind: ${agentCredit.kind}`,
    `Session: ${agentCredit.session}`,
    `Model: ${agentCredit.model}`,
  ].map((line) => outputLines.indexOf(line, eventStart)),
]);

if (shownLines.has(-1)) {
  throw new Error("The blame excerpt no longer matches the output.");
}

export const blameCommand = `zinn task blame ${task.key}`;

/** The lines that explain one agent edit, up to the last of them. An ellipsis line stands for each run of lines left out before it. */
export const blameExcerpt = outputLines
  .slice(0, Math.max(...shownLines) + 1)
  .reduce<Array<string>>((lines, line, index) => {
    if (shownLines.has(index)) {
      lines.push(line);
    } else if (lines.at(-1) !== ELLIPSIS) {
      lines.push(ELLIPSIS);
    }
    return lines;
  }, []);

export function isEllipsis(line: string): boolean {
  return line === ELLIPSIS;
}
