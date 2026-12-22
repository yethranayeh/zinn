import type { SessionKey } from "../rpc.ts";

export type CardRow = { kind: "key"; entry: SessionKey } | { kind: "more"; hidden: number };

/** The card's rows: the entries in order, then a final more row when any are hidden. */
export const cardRows = (entries: ReadonlyArray<SessionKey>, hidden: number): Array<CardRow> => {
  const rows: Array<CardRow> = entries.map((entry) => ({ kind: "key", entry }));
  if (hidden > 0) {
    rows.push({ kind: "more", hidden });
  }
  return rows;
};

/** The task key a row opens, or undefined for the more row. */
export const cardRowKey = (row: CardRow): string | undefined =>
  row.kind === "key" ? row.entry.key : undefined;
