import type { BoardWrite, BoardWriteResult } from "../board-write.ts";

export type BoardWriteConfirmation = { title: string; description: string; confirm: string };

export function boardWriteConfirmation(write: BoardWrite, title: string): BoardWriteConfirmation {
  if (write.kind === "move") {
    return { title: `Move ${write.key} to ${write.to}?`, description: title, confirm: "Move" };
  }
  return { title: `Archive ${write.key}?`, description: title, confirm: "Archive" };
}

/** Runs a write, then refreshes the board once, whether the write took or was refused. */
export async function applyBoardWrite(input: {
  write: () => Promise<BoardWriteResult>;
  refresh: () => Promise<void>;
}): Promise<BoardWriteResult> {
  const result = await input.write();
  await input.refresh();
  return result;
}
