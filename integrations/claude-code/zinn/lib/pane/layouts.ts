// The three layouts of a task's overview, as plain rows. Pure: hooks/pane.tsx turns rows into elements. Every
// layout follows the section order and words of the CLI's views description (lib/cli-views.ts) and differs in how
// it spends the room: `card` drops the higher ranks and uses the short forms, `sectioned` and `table` keep every
// section the pane draws.

import type { ClaimCtx } from "../claims";
import type { ViewSection, Views } from "../cli-views";
import type { Layout } from "./resolve";
import type { Span } from "./style";
import type { Comment, Relation, TaskView } from "./task";

import { claimLine, claimSessionOf } from "../claims";
import { itemLabel, priorityWord, relationLabel, rolesFor, sectionsFor } from "../cli-views";
import { bold, cut, dim, fmtDate, markOf, sp } from "./style";
import { firstParagraph } from "./task";

/** What a press on an item opens: a task, or a project's board. */
export type ItemTarget = { kind: "task" | "board"; key: string };
/** A pressable row. `n` 1..9 is its digit key. 0 has none (pressed by a click, or Tab and Enter). */
export type Item = { n: number; target: ItemTarget; spans: Array<Span> };
export type Row =
  | { kind: "line"; spans: Array<Span>; wrap?: boolean }
  | { kind: "blank" }
  /** Items in one wrapped row, after an optional lead. */
  | { kind: "rels"; items: Array<Item>; lead?: Array<Span> }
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
/** The highest rank each layout keeps, for sections and for the items inside them. */
const MAX_RANK: Record<Layout, number> = { card: 1, sectioned: 3, table: 3 };

export const DESC_MAX: Record<Layout, number> = { card: 160, sectioned: 600, table: 240 };
/** The latest comment's short form is cut to this many characters. */
const LATEST_MAX = 300;
/** A heading's rule stops at this width. */
const RULE_MAX = 60;
const BAR = " │ ";

/** The digit key of the i-th pressable row: 1..9, then none. */
export const digit = (i: number): number => (i < 9 ? i + 1 : 0);

export function commentWord(n: number): string {
  if (n === 0) {
    return "no comments";
  }
  if (n === 1) {
    return "1 comment";
  }
  return `${n} comments`;
}
const taskMark = (t: TaskView): Span => markOf(t.column, t.status === "Archived", t);
const isArchived = (t: TaskView): boolean => t.status === "Archived";

/** A section heading in its line: `Description ──────`. */
const heading = (text: string, width: number): Row => ({
  kind: "line",
  spans: [dim(`${text} ${"─".repeat(Math.max(0, Math.min(width, RULE_MAX) - text.length - 1))}`)],
});

function claimRow(t: TaskView, ctx: Ctx, lead: Array<Span> = []): Array<Row> {
  const spans =
    ctx.claims === undefined
      ? null
      : claimLine(t.claim, ctx.claims.me, ctx.claims.now, ctx.views.claimHolder);
  return spans === null ? [] : [{ kind: "line", spans: [...lead, ...spans] }];
}

/**
 * The claim's recorded session under the claim line, with the label of the CLI's `claimSession` item. Nothing when
 * the views do not describe the item at this rank, or the claim records no session. Pressable when `canResume` and
 * the claim is not this session's.
 */
function claimSessionRow(t: TaskView, ctx: Ctx, maxRank: number): Array<Row> {
  const session = claimSessionOf(t.claim);
  if (
    session === null ||
    ctx.claims === undefined ||
    !rolesFor(ctx.views, "task", maxRank).includes("claimSession")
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
 * The Task section's items in the CLI's order, as one span list each. Title and claim are left out: every layout
 * gives them a row of their own. Archived status, priority, due and labels show only when the task has them.
 */
function itemSpans(
  t: TaskView,
  ctx: Ctx,
  maxRank: number,
  emptyPriority: boolean,
): Array<{ role: string; spans: Array<Span> }> {
  const out: Array<{ role: string; spans: Array<Span> }> = [];
  for (const role of rolesFor(ctx.views, "task", maxRank)) {
    if (role === "key") {
      out.push({ role, spans: [taskMark(t), sp(" "), bold(t.key)] });
    } else if (role === "status" && isArchived(t)) {
      out.push({ role, spans: [dim(t.status)] });
    } else if (role === "column") {
      out.push({ role, spans: [sp(t.column || "(no column)")] });
    } else if (role === "priority" && (t.priority !== "" || emptyPriority)) {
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
/** Due and labels: the items the sectioned layout puts under the title. */
const isTail = (role: string): boolean => role === "due" || role === "labels";

/** The relation's label as the CLI words it from this task's side: `Depends on`, `Subtask`, `Related to`. */
const labelOf = (v: Views, r: Relation): string => relationLabel(v, r.type, r.direction);
const relSpans = (r: Relation): Array<Span> => [
  sp(r.key, { bold: true }),
  sp(" "),
  markOf(r.column, r.isArchived, r),
];
const relTarget = (r: Relation, i: number): Pick<Item, "n" | "target"> => ({
  n: digit(i),
  target: { kind: "task", key: r.key },
});

/** The latest comment, the one the CLI lists last. `comments` holds the newest first. */
const latest = (t: TaskView): Comment | undefined => t.comments[0];

/** The times as the CLI labels them: `Task created at: 2026-11-30`. A time the task lacks is left out. */
function timeSpans(t: TaskView, ctx: Ctx, maxRank: number): Array<Span> {
  const parts: Array<Array<Span>> = [];
  for (const role of rolesFor(ctx.views, "times", maxRank)) {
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

/** Each layout draws a section by id. A section with nothing in it is left out, as the CLI leaves it out. */
type Drawers = Record<(typeof SECTIONS)[number], (s: ViewSection) => Array<Row>>;

function bySections(layout: Layout, ctx: Ctx, draw: Drawers): Array<Row> {
  return sectionsFor(ctx.views, SECTIONS, MAX_RANK[layout]).flatMap((s) =>
    draw[s.id as keyof Drawers](s),
  );
}

export function layoutRows(layout: Layout, t: TaskView, ctx: Ctx): Array<Row> {
  if (layout === "card") {
    return card(t, ctx);
  }
  if (layout === "sectioned") {
    return sectioned(t, ctx);
  }
  return table(t, ctx);
}

/** A. compact card: rank 0 and 1 only, the description's first paragraph, relations as keys. No headings. */
function card(t: TaskView, ctx: Ctx): Array<Row> {
  const max = MAX_RANK.card;
  return bySections("card", ctx, {
    task: () => {
      const meta: Array<Span> = cells(itemSpans(t, ctx, max, false), dim(" · "));
      const title: Array<Row> = rolesFor(ctx.views, "task", max).includes("title")
        ? [{ kind: "line", spans: [bold(t.title)], wrap: true }]
        : [];
      return [
        { kind: "line", spans: meta },
        ...(rolesFor(ctx.views, "task", max).includes("claim") ? claimRow(t, ctx) : []),
        ...title,
      ];
    },
    description: () => {
      const d = firstParagraph(t.description, DESC_MAX.card).text;
      return d === "" ? [] : [{ kind: "line", spans: [dim(d)], wrap: true }];
    },
    relations: (s) =>
      t.relations.length === 0
        ? []
        : [
            {
              kind: "rels",
              lead: [dim(`${s.heading ?? ""} `)],
              items: t.relations.map((r, i) => ({ ...relTarget(r, i), spans: relSpans(r) })),
            },
          ],
    comments: () => [],
    times: () => [],
  });
}

/** B. sectioned detail: each section under its heading, relations with their titles, a longer description. */
function sectioned(t: TaskView, ctx: Ctx): Array<Row> {
  const max = MAX_RANK.sectioned;
  const w = Math.max(20, ctx.width);
  const under = (s: ViewSection): Array<Row> => [{ kind: "blank" }, heading(s.heading ?? "", w)];
  return bySections("sectioned", ctx, {
    task: () => {
      const items = itemSpans(t, ctx, max, true);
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
      return [...rows, ...claimRow(t, ctx), ...claimSessionRow(t, ctx, max)];
    },
    description: (s) => {
      const d = firstParagraph(t.description, DESC_MAX.sectioned);
      return d.text === "" ? [] : [...under(s), { kind: "line", spans: [sp(d.text)], wrap: true }];
    },
    relations: (s) => {
      if (t.relations.length === 0) {
        return [];
      }
      const lw = Math.max(...t.relations.map((r) => labelOf(ctx.views, r).length));
      return [
        ...under(s),
        ...t.relations.map((r, i): Row => ({
          kind: "rel",
          lead: [dim(labelOf(ctx.views, r).padEnd(lw + 2))],
          item: { ...relTarget(r, i), spans: [...relSpans(r), dim("  "), sp(r.title)] },
        })),
      ];
    },
    comments: (s) => {
      const c = latest(t);
      if (c === undefined) {
        return [];
      }
      return [
        ...under(s),
        {
          kind: "line",
          spans: [
            dim(`${commentWord(t.commentCount)} · latest `),
            bold(c.key || "#"),
            dim(` · ${fmtDate(c.createdAt)}`),
          ],
        },
        { kind: "line", spans: [sp(firstParagraph(c.text, LATEST_MAX).text)], wrap: true },
      ];
    },
    times: () => {
      const spans = timeSpans(t, ctx, max);
      return spans.length === 0 ? [] : [{ kind: "blank" }, { kind: "line", spans }];
    },
  });
}

/** C. dense table: cells split by a bar, headings in their line, nothing wraps but the description. */
function table(t: TaskView, ctx: Ctx): Array<Row> {
  const max = MAX_RANK.table;
  const w = Math.max(20, ctx.width);
  return bySections("table", ctx, {
    task: () => {
      const rows: Array<Row> = [
        { kind: "line", spans: cells(itemSpans(t, ctx, max, true), dim(BAR)) },
      ];
      rows.push(...claimRow(t, ctx), ...claimSessionRow(t, ctx, max));
      rows.push({ kind: "line", spans: [bold(cut(t.title, w))] });
      return rows;
    },
    description: (s) => {
      const d = firstParagraph(t.description, Math.min(DESC_MAX.table, w * 2 - 2));
      return d.text === ""
        ? []
        : [heading(s.heading ?? "", w), { kind: "line", spans: [dim(d.text)], wrap: true }];
    },
    relations: (s) => {
      if (t.relations.length === 0) {
        return [];
      }
      const lw = Math.max(...t.relations.map((r) => labelOf(ctx.views, r).length));
      const kw = Math.max(...t.relations.map((r) => r.key.length));
      const used = lw + kw + 14; // label + bar + "[n] " + key + bar + mark + bar
      return [
        heading(s.heading ?? "", w),
        ...t.relations.map((r, i): Row => ({
          kind: "rel",
          lead: [dim(labelOf(ctx.views, r).padEnd(lw) + BAR)],
          item: {
            ...relTarget(r, i),
            spans: [
              sp(r.key.padEnd(kw), { bold: true }),
              dim(BAR),
              markOf(r.column, r.isArchived, r),
              dim(BAR),
              sp(cut(r.title, w - used)),
            ],
          },
        })),
      ];
    },
    comments: (s) => {
      const c = latest(t);
      if (c === undefined) {
        return [];
      }
      const lead = `${commentWord(t.commentCount)}${BAR}${c.key || "#"}${BAR}${fmtDate(c.createdAt)}${BAR}`;
      return [
        heading(s.heading ?? "", w),
        {
          kind: "line",
          spans: [dim(lead), sp(cut(firstParagraph(c.text, LATEST_MAX).text, w - lead.length))],
        },
      ];
    },
    times: () => {
      const spans = timeSpans(t, ctx, max);
      return spans.length === 0 ? [] : [{ kind: "line", spans }];
    },
  });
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
  if (r.kind === "rels") {
    return [
      ...(r.lead ?? []).map((s) => s.s),
      r.items.map((i) => i.spans.map((s) => s.s).join("")).join("  "),
    ].join("");
  }
  return r.lead.map((s) => s.s).join("") + r.item.spans.map((s) => s.s).join("");
}
