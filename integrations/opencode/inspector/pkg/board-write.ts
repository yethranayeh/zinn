import type { DetailRunner } from "./detail-reader.ts";

import { runWithCli } from "./detail-reader.ts";

export type BoardWrite =
  | { kind: "move"; key: string; from: string; to: string }
  | { kind: "archive"; key: string };

export type BoardWriteResult = { kind: "done" | "failed"; error: string };

export type BoardWriterOptions = { run?: DetailRunner };

export type BoardWriter = {
  write(directory: string, write: BoardWrite): Promise<BoardWriteResult>;
};

export function boardWriteArgv(write: BoardWrite): Array<string> {
  if (write.kind === "move") {
    return ["task", "move", write.key, write.to, "--from", write.from, "--json"];
  }
  return ["task", "archive", write.key, "--json"];
}

export type BoardWriteConfirmation = { title: string; description: string; confirm: string };

export function boardWriteConfirmation(write: BoardWrite, title: string): BoardWriteConfirmation {
  if (write.kind === "move") {
    return { title: `Move ${write.key} to ${write.to}?`, description: title, confirm: "Move" };
  }
  return { title: `Archive ${write.key}?`, description: title, confirm: "Archive" };
}

/** The board's other column names in board order, for a move from `current`. */
export function moveTargets(
  columns: ReadonlyArray<{ name: string }>,
  current: string,
): Array<string> {
  const targets: Array<string> = [];
  for (const column of columns) {
    if (column.name === current) {
      continue;
    }
    targets.push(column.name);
  }
  return targets;
}

/** Runs one board write through the CLI and reports whether it took. */
export function createBoardWriter(options: BoardWriterOptions = {}): BoardWriter {
  const run = options.run ?? runWithCli;

  const write = async (directory: string, request: BoardWrite): Promise<BoardWriteResult> => {
    const result = await run(directory, boardWriteArgv(request));
    if (!result.ok) {
      return { kind: "failed", error: result.error };
    }
    return { kind: "done", error: "" };
  };

  return { write };
}
