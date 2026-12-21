import type { BoardWriteResult } from "../board-write.ts";

export { boardWriteConfirmation, type BoardWriteConfirmation } from "../board-write.ts";

/** Runs a write, then refreshes the board once, whether the write took or was refused. */
export async function applyBoardWrite(input: {
  write: () => Promise<BoardWriteResult>;
  refresh: () => Promise<void>;
}): Promise<BoardWriteResult> {
  const result = await input.write();
  await input.refresh();
  return result;
}
