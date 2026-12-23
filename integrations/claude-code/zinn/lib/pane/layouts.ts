// A task's page as plain rows. Pure: hooks/pane.tsx turns rows into elements. The sections, their order and their
// words follow the CLI's views description (lib/cli-views.ts), each section under its heading.

import type { ClaimCtx } from "../claims";
import type { ViewSection, Views } from "../cli-views";
import type { Span } from "./style";
import type { Relation, TaskView } from "./task";

import { claimLine, claimSessionOf } from "../claims";
import { itemLabel, priorityWord, relationLabel, rolesFor, sectionsFor } from "../cli-views";
import { bold, cut, dim, fmtDate, markOf, sp } from "./style";
import { DESCRIPTION_MAX } from "./task";

/** What a press on an item opens: a task, or a project's board. */
export type ItemTarget = { kind: "task" | "board"; key: string };
/** A pressable row. `n` 1..9 is its digit key. 0 has none (pressed by a click, or Tab and Enter). */
export type Item = { n: number; target: ItemTarget; spans: Array<Span> };
export type Row =
  | { kind: "line"; spans: Array<Span>; wrap?: boolean }
  | { kind: "blank" }
  | { kind: "rel"; item: Item; lead: Array<Span> }
  /** The claim holder's session, pressable: a press opens it through Rex. `task` is the claimed task's key. */
  | { kind: "resume"; lead: Array<Span>; spans: Array<Span>; task: string; session: string }
  /** A block of Markdown (a description, a comment), drawn by the engine's own Markdown element. */
  | { kind: "md"; text: string };

/**
 * `claims`: who holds the task is drawn only with it (this session's id and the time).
 * `canResume`: the holder's session is pressable (Claude Code runs inside Rex, on a surface that presses).
 */
export type Ctx = { width: number; views: Views; claims?: ClaimCtx; canResume?: boolean };

/** The sections the pane draws. History is shown only on request, and the pane never requests it. */
const SECTIONS = ["task", "description", "relations", "comments", "times"] as const;
/** The highest rank drawn, for sections and for the items inside them. */
const MAX_RANK = 3;
/** A heading's rule stops at this width. */
const RULE_MAX = 60;
const BAR = " │ ";

/** The digit key of the i-th pressable row: 1..9, then none. */
export const digit = (i: number): number => (i < 9 ? i + 1 : 0);

const taskMark = (t: TaskView): Span => markOf(t.column, t.status === "Archived", t);
const isArchived = (t: TaskView): boolean => t.status === "Archived";

/** A section heading in its line: `Description ──────`. */
const heading = (text: string, width: number): Row => ({
  kind: "line",
  spans: [dim(`${text} ${"─".repeat(Math.max(0, Math.min(width, RULE_MAX) - text.length - 1))}`)],
});

function claimRow(t: TaskView, ctx: Ctx): Array<Row> {
  const spans =
    ctx.claims === undefined
      ? null
      : claimLine(t.claim, ctx.claims.me, ctx.claims.now, ctx.views.claimHolder);
  return spans === null ? [] : [{ kind: "line", spans }];
}

/**
 * The claim's recorded session under the claim line, with the label of the CLI's `claimSession` item. Nothing when
 * the views do not describe the item, or the claim records no session. Pressable when `canResume` and
 * the claim is not this session's.
 */
function claimSessionRow(t: TaskView, ctx: Ctx): Array<Row> {
  const session = claimSessionOf(t.claim);
  if (
    session === null ||
    ctx.claims === undefined ||
    !rolesFor(ctx.views, "task", MAX_RANK).includes("claimSession")
  ) {
    return [];
  }
  const label = itemLabel(ctx.views, "task", "claimSession");
  const labelSpans = label === null ? [] : [dim(`${label}: `)];
  if (ctx.canResume === true && session !== ctx.claims.me) {
    return [{ kind: "resume", lead: labelSpans, spans: [bold(session)], task: t.key, session }];
  }
  return [{ kind: "line", spans: [...labelSpans, sp(session)] }];
}

/**
 * The Task section's items in the CLI's order, as one span list each. Title and claim are left out: they have rows
 * of their own. Archived status, due and labels show only when the task has them.
 */
function itemSpans(t: TaskView, ctx: Ctx): Array<{ role: string; spans: Array<Span> }> {
  const out: Array<{ role: string; spans: Array<Span> }> = [];
  for (const role of rolesFor(ctx.views, "task", MAX_RANK)) {
    if (role === "key") {
      out.push({ role, spans: [taskMark(t), sp(" "), bold(t.key)] });
    } else if (role === "status" && isArchived(t)) {
      out.push({ role, spans: [dim(t.status)] });
    } else if (role === "column") {
      out.push({ role, spans: [sp(t.column || "(no column)", taskMark(t).style)] });
    } else if (role === "priority") {
      out.push({ role, spans: [sp(priorityWord(ctx.views, t.priority))] });
    } else if (role === "due" && t.dueAt !== null) {
      out.push({ role, spans: [sp(`Due ${fmtDate(t.dueAt)}`)] });
    } else if (role === "labels" && t.labels.length > 0) {
      out.push({ role, spans: [sp(t.labels.join(", "))] });
    }
  }
  return out;
}

const joined = (parts: Array<Array<Span>>, sep: Span): Array<Span> =>
  parts.flatMap((p, i) => (i === 0 ? p : [sep, ...p]));
const cells = (items: Array<{ spans: Array<Span> }>, sep: Span): Array<Span> =>
  joined(
    items.map((i) => i.spans),
    sep,
  );
/** Due and labels: the items under the title. */
const isTail = (role: string): boolean => role === "due" || role === "labels";

/** The relation's label as the CLI words it from this task's side: `Depends on`, `Subtask`, `Related to`. */
const labelOf = (v: Views, r: Relation): string => relationLabel(v, r.type, r.direction);

/** The times as the CLI labels them: `Task created at: 2026-11-30`. A time the task lacks is left out. */
function timeSpans(t: TaskView, ctx: Ctx): Array<Span> {
  const parts: Array<Array<Span>> = [];
  for (const role of rolesFor(ctx.views, "times", MAX_RANK)) {
    let at = null;
    if (role === "createdAt") {
      at = t.createdAt;
    } else if (role === "updatedAt") {
      at = t.updatedAt;
    }
    const label = itemLabel(ctx.views, "times", role);
    if (at !== null && label !== null) {
      parts.push([dim(`${label}: ${fmtDate(at)}`)]);
    }
  }
  return joined(parts, dim(BAR));
}

/** The whole description, as the Markdown it is written in. */
function descriptionRows(t: TaskView): Array<Row> {
  if (t.description.trim() === "") {
    return [];
  }
  const rows: Array<Row> = [{ kind: "md", text: t.description }];
  if (t.description.length >= DESCRIPTION_MAX) {
    rows.push({
      kind: "line",
      spans: [dim(`cut at ${DESCRIPTION_MAX} characters: zinn task view ${t.key}`)],
    });
  }
  return rows;
}

/** One pressable row per relation. The title is cut so that the row, its keycap included, fits the width. */
function relationRows(t: TaskView, ctx: Ctx, width: number): Array<Row> {
  const labelWidth = Math.max(0, ...t.relations.map((r) => labelOf(ctx.views, r).length)) + 2;
  return t.relations.map((r, i) => {
    // label column + "[n] " + key + space + mark (1) + gap (2)
    const used = labelWidth + 4 + r.key.length + 1 + 1 + 2;
    return {
      kind: "rel",
      lead: [dim(labelOf(ctx.views, r).padEnd(labelWidth))],
      item: {
        n: digit(i),
        target: { kind: "task", key: r.key },
        spans: [
          bold(r.key),
          sp(" "),
          markOf(r.column, r.isArchived, r),
          dim("  "),
          sp(cut(r.title, width - used)),
        ],
      },
    };
  });
}

/** The kept comments, newest first: a line with the comment's key and day, then its text as Markdown. */
function commentRows(t: TaskView): Array<Row> {
  const rows = t.comments.flatMap((c, i): Array<Row> => {
    const day = fmtDate(c.createdAt);
    return [
      ...(i === 0 ? [] : [{ kind: "blank" } as const]),
      { kind: "line", spans: [bold(c.key || "#"), ...(day === "" ? [] : [dim(` · ${day}`)])] },
      { kind: "md", text: c.text },
    ];
  });
  const older = t.commentCount - t.comments.length;
  if (older > 0) {
    rows.push(
      { kind: "blank" },
      { kind: "line", spans: [dim(`${older} older: zinn task view ${t.key}`)] },
    );
  }
  return rows;
}

function headRows(t: TaskView, ctx: Ctx): Array<Row> {
  const items = itemSpans(t, ctx);
  const tail = items.filter((i) => isTail(i.role));
  const rows: Array<Row> = [
    {
      kind: "line",
      spans: cells(
        items.filter((i) => !isTail(i.role)),
        dim(" · "),
      ),
    },
    { kind: "line", spans: [bold(t.title)], wrap: true },
  ];
  if (tail.length > 0) {
    rows.push({ kind: "line", spans: cells(tail, dim(" · ")) });
  }
  return [...rows, ...claimRow(t, ctx), ...claimSessionRow(t, ctx)];
}

/** One task, whole. A section with nothing in it is left out, as the CLI leaves it out. */
export function taskRows(t: TaskView, ctx: Ctx): Array<Row> {
  const width = Math.max(20, ctx.width);
  const under = (s: ViewSection, rows: Array<Row>): Array<Row> =>
    rows.length === 0 ? [] : [{ kind: "blank" }, heading(s.heading ?? "", width), ...rows];
  const draw: Record<(typeof SECTIONS)[number], (s: ViewSection) => Array<Row>> = {
    task: () => headRows(t, ctx),
    description: (s) => under(s, descriptionRows(t)),
    relations: (s) => under(s, relationRows(t, ctx, width)),
    comments: (s) => under(s, commentRows(t)),
    times: () => {
      const spans = timeSpans(t, ctx);
      return spans.length === 0 ? [] : [{ kind: "blank" }, { kind: "line", spans }];
    },
  };
  return sectionsFor(ctx.views, SECTIONS, MAX_RANK).flatMap((s) =>
    draw[s.id as keyof typeof draw](s),
  );
}

export function rowText(r: Row): string {
  if (r.kind === "blank") {
    return "";
  }
  if (r.kind === "md") {
    return r.text;
  }
  if (r.kind === "line") {
    return r.spans.map((s) => s.s).join("");
  }
  if (r.kind === "resume") {
    return r.lead.map((s) => s.s).join("") + r.spans.map((s) => s.s).join("");
  }
  return r.lead.map((s) => s.s).join("") + r.item.spans.map((s) => s.s).join("");
}
