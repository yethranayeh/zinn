import type { Figure, Split } from "../components/performance/performance-data";
import type { APIRoute } from "astro";

import {
  commands,
  copy,
  count,
  flows,
  memory,
  milliseconds,
  output,
  projectSizes,
  size,
  storageSplit,
} from "../components/performance/performance-data";
import { benchdownCredit } from "../components/pricing/figures";

const figureRows = (figures: Array<Figure>) =>
  figures.map((figure) => `| ${figure.label} | ${figure.value} |`).join("\n");

const splitTable = (split: Split) => {
  const rows = split.parts.map((part) => {
    const label = part.detail ? `${part.label}, ${part.detail}` : part.label;
    return `| ${label} | ${part.value} |`;
  });
  return ["| Part | Value |", "| --- | --- |", ...rows, `| Total | ${split.total} |`].join("\n");
};

const flowSections = flows
  .map((flow) => {
    const steps = flow.steps
      .map((step, index) => {
        const figures = step.figures.map((figure) => ` ${figure.label}: ${figure.value}.`).join("");
        return `${index + 1}. **${step.title}:** ${step.note}${figures}`;
      })
      .join("\n");

    return `### ${flow.name}

\`${flow.command}\`

${flow.summary}

| Figure | Value |
| --- | --- |
${figureRows(flow.figures)}

${steps}

${flow.timeSplit.label}. ${copy.timeSplit}

${splitTable(flow.timeSplit)}`;
  })
  .join("\n\n");

const commandRows = commands
  .map(
    (entry) =>
      `| \`${entry.command}\` | ${milliseconds(entry.p50)} | ${milliseconds(entry.p95)} | ${memory(entry.memoryBytes)} | ${output(entry.outputBytes)} |`,
  )
  .join("\n");

const projectRows = projectSizes
  .map(
    (entry) =>
      `| ${count(entry.tasks)} | ${size(entry.databaseBytes)} | ${milliseconds(entry.p50)} | ${memory(entry.memoryBytes)} | ${output(entry.outputBytes)} |`,
  )
  .join("\n");

export const GET: APIRoute = () =>
  new Response(
    `# Performance

${copy.title}

${copy.intro}

${copy.fixture}

## Flow

${copy.flow}

${flowSections}

## Commands

${copy.commands}

| Command | p50 | p95 | Peak memory | Output |
| --- | --- | --- | --- | --- |
${commandRows}

## Project size

${copy.projectSize}

| Tasks | Database | Time | Peak memory | Output |
| --- | --- | --- | --- | --- |
${projectRows}

## Storage

${copy.storage}

${storageSplit.label}:

${splitTable(storageSplit)}

${copy.package}

## Method

${copy.method}

${copy.energy}

${benchdownCredit.text} [${benchdownCredit.linkLabel}](${benchdownCredit.href}).
`,
    { headers: { "Content-Type": "text/markdown; charset=utf-8" } },
  );
