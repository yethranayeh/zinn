/** The short tables printed after a time or profile run. */

import type { ProfileSummary } from "./profile.ts";

import { PROFILE_STAGES } from "./profile-stages.ts";

const BYTES_PER_MEBIBYTE = 1_024 * 1_024;
const MILLISECONDS_PER_SECOND = 1_000;
const PERCENT = 100;
const COMMAND_COLUMN_WIDTH = 10;
const TIME_COLUMN_WIDTH = 9;
const MEMORY_COLUMN_WIDTH = 10;
const BYTES_COLUMN_WIDTH = 13;

export type TimingTableRow = {
  command: string;
  p50WallSeconds: number;
  p95WallSeconds: number;
  medianPeakBytes: number;
  stdoutBytes: number;
};

export function formatTimingTable(
  tasks: number,
  fixtureName: string,
  rows: ReadonlyArray<TimingTableRow>,
): Array<string> {
  const lines = [`${tasks} tasks (${fixtureName})`];
  lines.push(
    [
      "command".padEnd(COMMAND_COLUMN_WIDTH),
      "p50 ms".padStart(TIME_COLUMN_WIDTH),
      "p95 ms".padStart(TIME_COLUMN_WIDTH),
      "peak MiB".padStart(MEMORY_COLUMN_WIDTH),
      "stdout bytes".padStart(BYTES_COLUMN_WIDTH),
    ].join(" "),
  );
  for (const row of rows) {
    lines.push(
      [
        row.command.padEnd(COMMAND_COLUMN_WIDTH),
        formatSecondsAsMilliseconds(row.p50WallSeconds).padStart(TIME_COLUMN_WIDTH),
        formatSecondsAsMilliseconds(row.p95WallSeconds).padStart(TIME_COLUMN_WIDTH),
        formatBytesAsMebibytes(row.medianPeakBytes).padStart(MEMORY_COLUMN_WIDTH),
        String(row.stdoutBytes).padStart(BYTES_COLUMN_WIDTH),
      ].join(" "),
    );
  }
  return lines;
}

const STAGE_COLUMN_WIDTH = 16;
const PROFILE_COLUMN_GAP = "  ";

/** One column per command: wall times in milliseconds, then each stage's share of the profile. */
export function formatProfileTable(
  tasks: number,
  commands: ReadonlyArray<ProfileSummary & { command: string }>,
): Array<string> {
  function formatRow(label: string, cells: ReadonlyArray<string>): string {
    const padded = cells.map((cell, index) =>
      cell.padStart(Math.max(commands[index]!.command.length, TIME_COLUMN_WIDTH)),
    );
    return [label.padEnd(STAGE_COLUMN_WIDTH), ...padded].join(PROFILE_COLUMN_GAP);
  }
  return [
    formatRow(
      `${tasks} tasks`,
      commands.map((entry) => entry.command),
    ),
    formatRow(
      "plain ms",
      commands.map((entry) => entry.plainWallMs.toFixed(1)),
    ),
    formatRow(
      "profiled ms",
      commands.map((entry) => entry.profiledWallMs.toFixed(1)),
    ),
    formatRow(
      "in profile ms",
      commands.map((entry) => entry.profileMs.toFixed(1)),
    ),
    ...PROFILE_STAGES.map((stage) =>
      formatRow(
        stage,
        commands.map((entry) => `${(entry.shares[stage] * PERCENT).toFixed(1)}%`),
      ),
    ),
  ];
}

function formatSecondsAsMilliseconds(seconds: number): string {
  return (seconds * MILLISECONDS_PER_SECOND).toFixed(1);
}

function formatBytesAsMebibytes(bytes: number): string {
  return (bytes / BYTES_PER_MEBIBYTE).toFixed(1);
}
