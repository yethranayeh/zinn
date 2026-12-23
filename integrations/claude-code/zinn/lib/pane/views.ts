import type { ClaimCtx } from "../claims";
import type { Views } from "../cli-views";
import type { BoardColumn, BoardTask, BoardView, ProjectRow } from "./board";
import type { Item, Row } from "./layouts";
import type { Span } from "./style";

// The board and the list of boards as plain rows. Pure: hooks/pane.tsx turns rows into elements. They read like
// the CLI's output: cells split by a dim bar, nothing wraps, everything is cut to the width.
import { boardMark, claimMarkOf } from "../claims";
import { priorityInitial } from "../cli-views";
import { categoryWord, isBacklog, isClosed } from "../columns";
import { closedCount, openCount } from "./board";
import { bold, cut, dim, fmtDate, markOf, sp } from "./style";

export type Ctx = { width: number; claims?: ClaimCtx };

const BAR = " │ ";
/** A pressable row starts `[n] ` when it has a digit. A row without one is indented by the same four cells. */
const LEAD_DIGIT = "  ";
const LEAD_PLAIN = "      ";
const rule = (w: number): Row => ({
  kind: "line",
  spans: [dim("─".repeat(Math.min(Math.max(20, w), 60)))],
});
const pressable = (item: Item): Row => ({
  kind: "rel",
  lead: [dim(item.n > 0 ? LEAD_DIGIT : LEAD_PLAIN)],
  item,
});

/** Rows a cut column shows before `t` is pressed. A column in flight is never cut: it is what the board is for. */
export const BACKLOG_ROWS = 10;
export const CLOSED_ROWS = 5;

/** A closed column (lib/columns.ts) reads newest first: what was just finished. Every other column keeps its board order. */
function shown(col: BoardColumn, showAll: boolean): { tasks: Array<BoardTask>; hidden: number } {
  const closed = isClosed(col);
  const all = closed
    ? [...col.tasks].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    : col.tasks;
  let cap = all.length;
  if (!showAll) {
    if (closed) {
      cap = CLOSED_ROWS;
    } else if (isBacklog(col)) {
      cap = BACKLOG_ROWS;
    }
  }
  return { tasks: all.slice(0, cap), hidden: Math.max(0, all.length - cap) };
}

/**
 * One board: a header, then each column in board order with its tasks as pressable rows. A column whose name
 * does not say its category carries the category word, so a category set wrong is visible.
 * The nine digit keys go to the tasks in flight first (neither backlog nor closed), then to the backlog, then to
 * the closed columns: on a board with a long backlog the digits still reach the work under way.
 */
export function boardRows(b: BoardView, ctx: Ctx & { showAll: boolean; views: Views }): Array<Row> {
  const w = Math.max(20, ctx.width);
  const rows: Array<Row> = [];
  const head: Array<Span> = [
    bold(b.key),
    dim(BAR),
    sp(cut(b.name, 40)),
    dim(BAR),
    sp(`${openCount(b)} open`),
    dim(BAR),
    sp(`${closedCount(b)} closed`),
  ];
  if (b.archivedCount > 0) {
    head.push(dim(BAR), dim(`${b.archivedCount} archived`));
  }
  rows.push({ kind: "line", spans: head });
  rows.push(rule(w));
  const cols = b.columns.map((col) => ({ col, ...shown(col, ctx.showAll) }));
  // Digits, in the order of who needs them: in flight, then the first column, then the last.
  const digits = new Map<string, number>();
  const rank = (c: BoardColumn): number => {
    if (isClosed(c)) {
      return 2;
    }
    return isBacklog(c) ? 1 : 0;
  };
  for (const c of [...cols].sort((x, y) => rank(x.col) - rank(y.col))) {
    for (const t of c.tasks) {
      if (digits.size < 9) {
        digits.set(t.key, digits.size + 1);
      }
    }
  }
  const kw = Math.max(0, ...cols.flatMap((c) => c.tasks.map((t) => t.key.length)));
  // A mark cell after the key (the CLI's claim marks), only on a board where some task holds a live claim.
  const claims = ctx.claims;
  const isHeld = (t: BoardTask): boolean =>
    claims !== undefined && claimMarkOf(t.claim, claims.me, claims.now) !== null;
  const markCell = cols.some((c) => c.tasks.some(isHeld));
  const mw = markCell ? 2 : 0;
  for (const { col, tasks, hidden } of cols) {
    const mark = markOf(col.name, false, col);
    const count = dim(` ${col.tasks.length}`);
    const name = col.name || "(no column)";
    const word =
      col.category !== null && categoryWord(col.category) !== name.toLowerCase()
        ? [dim(` (${categoryWord(col.category)})`)]
        : [];
    rows.push({
      kind: "line",
      spans: [
        mark,
        sp(" "),
        sp(name, col.tasks.length === 0 ? mark.style : { ...mark.style, bold: true }),
        ...word,
        count,
      ],
    });
    for (const t of tasks) {
      // lead (6) + key + mark cell + bar (3) + priority (1) + bar (3)
      const room = w - (6 + kw + mw + 3 + 1 + 3);
      const tail = [t.dueAt === null ? "" : `due ${fmtDate(t.dueAt)}`, t.labels.join(", ")]
        .filter(Boolean)
        .join(" · ");
      const fits = tail !== "" && t.title.length + 3 + tail.length <= room;
      const cell: Array<Span> = markCell
        ? [sp(" "), boardMark(t.claim, claims!.me, claims!.now, ctx.views.claimHolder)]
        : [];
      const spans: Array<Span> = [
        sp(t.key.padEnd(kw), { bold: true }),
        ...cell,
        dim(BAR),
        sp(priorityInitial(ctx.views, t.priority)),
        dim(BAR),
        sp(cut(t.title, room)),
      ];
      if (fits) {
        spans.push(dim(BAR), dim(tail));
      }
      rows.push(
        pressable({ n: digits.get(t.key) ?? 0, target: { kind: "task", key: t.key }, spans }),
      );
    }
    if (hidden > 0) {
      rows.push({ kind: "line", spans: [dim(`${LEAD_PLAIN}… ${hidden} more`)] });
    }
  }
  if (b.columns.length === 0) {
    rows.push({ kind: "line", spans: [dim("no columns")] });
  }
  return rows;
}

/** True when some column of the board is cut, so the `all` switch has something to do. */
export const boardIsCut = (b: BoardView): boolean =>
  b.columns.some((c) => shown(c, false).hidden > 0);

/** The list of boards: each one a pressable row that opens its board. */
export function projectRows(projects: ReadonlyArray<ProjectRow>, ctx: Ctx): Array<Row> {
  const w = Math.max(20, ctx.width);
  const rows: Array<Row> = [];
  rows.push({ kind: "line", spans: [bold("Boards"), dim(` ${projects.length}`)] });
  rows.push(rule(w));
  if (projects.length === 0) {
    rows.push({ kind: "line", spans: [dim("no boards in this store")] });
  }
  const kw = Math.max(0, ...projects.map((p) => p.key.length));
  const aw = Math.max(0, ...projects.map((p) => String(p.active).length));
  const nw = Math.max(
    8,
    Math.min(Math.max(0, ...projects.map((p) => p.name.length)), w - (6 + kw + 3 + 3 + aw + 7)),
  );
  projects.forEach((p, i) => {
    const spans: Array<Span> = [
      sp(p.key.padEnd(kw), { bold: true }),
      dim(BAR),
      sp(cut(p.name, nw).padEnd(nw)),
      dim(BAR),
      sp(`${String(p.active).padStart(aw)} active`),
    ];
    if (p.archived > 0) {
      spans.push(dim(BAR), dim(`${p.archived} archived`));
    }
    rows.push(pressable({ n: i < 9 ? i + 1 : 0, target: { kind: "board", key: p.key }, spans }));
  });
  return rows;
}
