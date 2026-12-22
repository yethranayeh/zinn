import type { TaskWithKey } from "../types.js";

import { randomUUID } from "node:crypto";

import { openDatabase } from "#sqlite";
import * as dbComment from "../db/comment.js";
import * as dbSearch from "../db/search.js";
import { assembleSearchEntry, SEARCH_COMMENT_SEPARATOR } from "../search-entry.js";
import { attachCommentKey } from "./shared.js";

/**
 * The FTS5 tokenizer of `task_search`. Its table definition in the baseline migration repeats it,
 *  because migration text never changes.
 * @link https://www.sqlite.org/fts5.html#unicode61_tokenizer
 */
export const SEARCH_TOKENIZER = "unicode61 remove_diacritics 2";

function quoteSearchWords(query: string) {
  return query
    .trim()
    .split(/\s+/)
    .map((word) => `"${word.replaceAll('"', '""')}"*`);
}

/** Matches every word of the query at the start of a word, in any order. */
export function getSearchMatchExpression(query: string) {
  return quoteSearchWords(query).join(" ");
}

/**
 * Matches the words of the query in order and next to each other, each at the start of a word.
 * @link https://www.sqlite.org/fts5.html#fts5_phrases
 */
export function getPhraseMatchExpression(query: string) {
  return quoteSearchWords(query).join(" + ");
}

type Highlight = [start: number, end: number];

type Excerpt = {
  snippet: string;
  /** Zero-based, end-exclusive offsets in Unicode code points within the snippet. */
  highlights: Array<Highlight>;
};

export type TaskSearchMatch = Excerpt &
  ({ field: "key" | "title" | "description" } | { field: "comment"; comment_key: string });

/** The text a field or comment held before and after an event, null where it had none. */
export type RecordedText = { old: string | null; new: string | null } & (
  | { field: "title" | "description" }
  | { field: "comment"; comment_key: string }
);

/** A field or comment where an event added or removed a query's text, with an excerpt of that side. */
export type ActivityTextMatch = Excerpt & { query: string; change: "added" | "removed" } & (
    | { field: "title" | "description" }
    | { field: "comment"; comment_key: string }
  );

const MAX_SNIPPET_LENGTH = 120;
const ELLIPSIS = "…";
// Built on first use, since a segmenter is slow to create.
let graphemeSegmenter: Intl.Segmenter | undefined;

/** Reads FTS markers into offsets in the original, unmarked text. */
function splitHighlights(markedText: string, marker: string) {
  const pieces = markedText.split(marker);
  const ranges: Array<Highlight> = [];
  let offset = 0;
  for (const [index, piece] of pieces.entries()) {
    const end = offset + piece.length;
    if (index % 2 === 1) {
      ranges.push([offset, end]);
    }
    offset = end;
  }
  return { text: pieces.join(""), ranges };
}

/** Moves cuts inward so a grapheme stays intact within the code-point budget. */
function wholeGraphemeWindow(points: Array<string>, start: number, end: number): Highlight {
  graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const segments = graphemeSegmenter.segment(points.join(""));
  const startOffset = points.slice(0, start).join("").length;
  const endOffset = startOffset + points.slice(start, end).join("").length;
  const first = segments.containing(startOffset)!;
  const last = segments.containing(endOffset);
  const leftTrim =
    first.index === startOffset
      ? 0
      : Array.from(first.segment.slice(startOffset - first.index)).length;
  const rightTrim =
    last === undefined ? 0 : Array.from(last.segment.slice(0, endOffset - last.index)).length;
  return [start + leftTrim, end - rightTrim];
}

function makeExcerpt(text: string, sourceRanges: Array<Highlight>): Excerpt | null {
  if (sourceRanges.length === 0) {
    return null;
  }

  const points: Array<string> = [];
  const ranges: Array<Highlight> = [];
  let offset = 0;
  let rangeIndex = 0;
  let previousRange: Highlight | undefined;
  let pendingSpace = false;
  for (const point of text) {
    while (rangeIndex < sourceRanges.length && offset >= sourceRanges[rangeIndex]![1]) {
      rangeIndex++;
    }
    const range = sourceRanges[rangeIndex];
    const currentRange = range !== undefined && offset >= range[0] ? range : undefined;
    offset += point.length;
    if (/\s/u.test(point)) {
      pendingSpace = points.length > 0;
      continue;
    }
    if (pendingSpace) {
      points.push(" ");
      pendingSpace = false;
    }
    points.push(point);
    if (currentRange !== undefined) {
      if (currentRange === previousRange) {
        ranges.at(-1)![1] = points.length;
      } else {
        ranges.push([points.length - 1, points.length]);
      }
    }
    previousRange = currentRange;
  }

  const first = ranges[0];
  if (first === undefined) {
    return null;
  }
  if (points.length <= MAX_SNIPPET_LENGTH) {
    return { snippet: points.join(""), highlights: ranges };
  }

  // Leave one character for each ellipsis when choosing the context around the first hit.
  const context = Math.floor(Math.max(0, MAX_SNIPPET_LENGTH - 2 - (first[1] - first[0])) / 2);
  const windowStart = Math.max(
    0,
    Math.min(first[0] - context, points.length - MAX_SNIPPET_LENGTH + 1),
  );
  const prefix = windowStart > 0 ? ELLIPSIS : "";
  const endWithoutSuffix = windowStart + MAX_SNIPPET_LENGTH - prefix.length;
  const suffix = endWithoutSuffix < points.length ? ELLIPSIS : "";
  const windowEnd = Math.min(points.length, endWithoutSuffix - suffix.length);
  const [start, end] = wholeGraphemeWindow(points, windowStart, windowEnd);
  const highlights: Array<Highlight> = [];
  for (const [rangeStart, rangeEnd] of ranges) {
    const visibleStart = Math.max(start, rangeStart);
    const visibleEnd = Math.min(end, rangeEnd);
    if (visibleStart < visibleEnd) {
      highlights.push([visibleStart - start + prefix.length, visibleEnd - start + prefix.length]);
    }
  }
  if (highlights.length === 0) {
    return null;
  }
  return { snippet: prefix + points.slice(start, end).join("") + suffix, highlights };
}

export function getSearchMatches(
  tasks: Array<TaskWithKey>,
  match: string,
  rowIdsByTaskId: ReadonlyMap<string, number>,
  pinnedTaskId: string | undefined,
) {
  const byTaskId = new Map<string, Array<TaskSearchMatch>>();
  const rowIds: Array<number> = [];
  for (const task of tasks) {
    byTaskId.set(
      task.id,
      task.id === pinnedTaskId
        ? [{ field: "key", snippet: task.key, highlights: [[0, task.key.length]] }]
        : [],
    );
    const rowId = rowIdsByTaskId.get(task.id);
    if (rowId !== undefined) {
      rowIds.push(rowId);
    }
  }
  if (rowIds.length === 0) {
    return byTaskId;
  }

  const { marker, rows } = dbSearch.getTaskHighlights(match, rowIds);
  const rowsByTaskId = new Map(rows.map((row) => [row.task_id, row]));
  const commentTaskIds = rows
    .filter((row) => row.comments.includes(marker))
    .map((row) => row.task_id);
  const comments = commentTaskIds.length === 0 ? [] : dbComment.getAllByTaskIds(commentTaskIds);
  const commentsByTaskId = Map.groupBy(comments, (comment) => comment.task_id);

  for (const task of tasks) {
    const row = rowsByTaskId.get(task.id);
    if (row === undefined) {
      continue;
    }
    const matches = byTaskId.get(task.id)!;
    const title = splitHighlights(row.title, marker);
    const titleExcerpt = makeExcerpt(row.original?.title ?? title.text, title.ranges);
    if (titleExcerpt !== null) {
      matches.push({ field: "title", ...titleExcerpt });
    }
    if (row.description !== null) {
      const description = splitHighlights(row.description, marker);
      const excerpt = makeExcerpt(
        row.original?.description ?? description.text,
        description.ranges,
      );
      if (excerpt !== null) {
        matches.push({ field: "description", ...excerpt });
      }
    }

    const taskComments = commentsByTaskId.get(task.id);
    if (taskComments === undefined) {
      continue;
    }
    const { text, ranges } = splitHighlights(row.comments, marker);
    const current = assembleSearchEntry(
      task,
      taskComments.map((comment) => comment.text),
    );
    if ((row.original?.comments ?? text) !== current.comments) {
      continue;
    }
    let start = 0;
    let rangeIndex = 0;
    // The separator can also occur in real text. Locate boundaries using the stored comments.
    for (const comment of taskComments) {
      const end = start + comment.text.length;
      const commentRanges: Array<Highlight> = [];
      for (; rangeIndex < ranges.length; rangeIndex++) {
        const [rangeStart, rangeEnd] = ranges[rangeIndex]!;
        if (rangeStart >= end) {
          break;
        }
        if (rangeStart >= start && rangeEnd <= end) {
          commentRanges.push([rangeStart - start, rangeEnd - start]);
        }
      }
      const excerpt = makeExcerpt(comment.text, commentRanges);
      if (excerpt !== null) {
        matches.push({
          field: "comment",
          comment_key: attachCommentKey(comment, task.key).key,
          ...excerpt,
        });
      }
      start = end + SEARCH_COMMENT_SEPARATOR.length;
    }
  }

  return byTaskId;
}

const CHANGED_TEXT_TABLE = "changed_text";

/** A marker that occurs in none of the texts, with distinct end characters as `getTaskHighlights` uses. */
function newUnusedMarker(texts: Array<string>) {
  let marker: string;
  do {
    marker = `\u{1}${randomUUID()}\u{2}`;
  } while (texts.some((text) => text.includes(marker)));
  return marker;
}

/**
 * Finds where each event changed how often a query occurs, counting phrase matches as `git log -S` counts strings.
 * Loads the texts into a throwaway in-memory FTS5 table with the tokenizer of `task_search`.
 * Returns the matches of each event with at least one, by event ID.
 * @link https://git-scm.com/docs/git-log#Documentation/git-log.txt--Sltstringgt
 */
export function findChangedText(
  textsByEventId: ReadonlyMap<string, Array<RecordedText>>,
  queries: ReadonlyArray<string>,
) {
  const sources: Array<string> = [];
  const entries: Array<{
    eventId: string;
    text: RecordedText;
    oldRowId: number | undefined;
    newRowId: number | undefined;
  }> = [];
  const addSource = (text: string | null) => {
    if (text === null) {
      return undefined;
    }
    sources.push(text);
    return sources.length;
  };
  for (const [eventId, texts] of textsByEventId) {
    for (const text of texts) {
      entries.push({ eventId, text, oldRowId: addSource(text.old), newRowId: addSource(text.new) });
    }
  }

  const matchesByEventId = new Map<string, Array<ActivityTextMatch>>();
  if (sources.length === 0) {
    return matchesByEventId;
  }

  const marker = newUnusedMarker(sources);
  const scratch = openDatabase(":memory:");
  try {
    scratch.exec(
      `CREATE VIRTUAL TABLE ${CHANGED_TEXT_TABLE} USING fts5(text, tokenize = '${SEARCH_TOKENIZER}')`,
    );
    const insert = scratch.query(`INSERT INTO ${CHANGED_TEXT_TABLE} (rowid, text) VALUES (?, ?)`);
    scratch
      .transaction(() => {
        // FTS5 can drop text after NUL when highlighting. Both characters delimit tokens without changing offsets.
        for (const [index, text] of sources.entries()) {
          insert.run(index + 1, text.replaceAll("\0", "\u{3}"));
        }
      })
      .immediate();

    const selectHighlights = scratch.query<{ rowid: number; marked: string }>(
      `SELECT rowid, highlight(${CHANGED_TEXT_TABLE}, 0, $marker, $marker) AS marked
      FROM ${CHANGED_TEXT_TABLE} WHERE ${CHANGED_TEXT_TABLE} MATCH $match`,
    );
    for (const query of queries) {
      const rangesByRowId = new Map(
        selectHighlights
          .all({ $marker: marker, $match: getPhraseMatchExpression(query) })
          .map((row) => [row.rowid, splitHighlights(row.marked, marker).ranges]),
      );
      for (const { eventId, text, oldRowId, newRowId } of entries) {
        const oldRanges = (oldRowId === undefined ? undefined : rangesByRowId.get(oldRowId)) ?? [];
        const newRanges = (newRowId === undefined ? undefined : rangesByRowId.get(newRowId)) ?? [];
        if (oldRanges.length === newRanges.length) {
          continue;
        }

        const isAdded = newRanges.length > oldRanges.length;
        const excerpt = makeExcerpt(
          (isAdded ? text.new : text.old)!,
          isAdded ? newRanges : oldRanges,
        );
        if (excerpt === null) {
          continue;
        }
        const { old: _old, new: _new, ...source } = text;
        const matches = matchesByEventId.get(eventId) ?? [];
        matches.push({ ...source, query, change: isAdded ? "added" : "removed", ...excerpt });
        matchesByEventId.set(eventId, matches);
      }
    }
  } finally {
    scratch.close();
  }

  return matchesByEventId;
}
