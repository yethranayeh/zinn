import type { Database } from "../sqlite/database.js";
import type { Task } from "../types.js";
import type { ClaimSelection } from "./claim.js";

import { randomUUID } from "node:crypto";

import { openDatabase } from "#sqlite";
import { DB_TABLE } from "../constant.js";
import { getDb } from "../db.js";
import { TASK_SEARCH_DEFINITION } from "../migrations/baseline.js";
import { getClaimSelectionCondition } from "./claim.js";

export function addTask(entry: {
  taskId: string;
  title: string;
  description: string | null;
  comments: string;
}) {
  getDb()
    .query(`INSERT INTO ${DB_TABLE.taskSearch} (task_id, title, description, comments)
    VALUES ($taskId, $title, $description, $comments);`)
    .run({
      $taskId: entry.taskId,
      $title: entry.title,
      $description: entry.description,
      $comments: entry.comments,
    });
}

export function removeTask(taskId: string) {
  getDb()
    .query(`DELETE FROM ${DB_TABLE.taskSearch} WHERE task_id = $taskId;`)
    .run({ $taskId: taskId });
}

export function searchTasks(
  props: ClaimSelection & {
    match: string;
    projectId?: string;
  },
) {
  const bindings: Record<string, string | number> = { $match: props.match };
  let projectClause = "";
  let claimClause = "";

  if (props.projectId != null) {
    projectClause = `AND ${DB_TABLE.task}.project_id = $project_id`;
    bindings.$project_id = props.projectId;
  }

  const claimCondition = getClaimSelectionCondition(DB_TABLE.task, props);
  if (claimCondition === null) {
    return [];
  }

  if (claimCondition !== undefined) {
    claimClause = `AND ${claimCondition.sql}`;
    Object.assign(bindings, claimCondition.bindings);
  }

  return getDb()
    .query<
      Task & { project_key: string; search_rowid: number },
      Record<string, string | number>
    >(`SELECT
      ${DB_TABLE.task}.*,
      ${DB_TABLE.project}.key AS project_key,
      ${DB_TABLE.taskSearch}.rowid AS search_rowid
    FROM ${DB_TABLE.taskSearch}
    INNER JOIN ${DB_TABLE.task} ON ${DB_TABLE.task}.id = ${DB_TABLE.taskSearch}.task_id
    INNER JOIN ${DB_TABLE.project} ON ${DB_TABLE.project}.id = ${DB_TABLE.task}.project_id
    WHERE ${DB_TABLE.taskSearch} MATCH $match
      ${projectClause}
      ${claimClause}
    ORDER BY bm25(${DB_TABLE.taskSearch}, 0.0, 3.0, 1.0, 1.0) ASC,
      ${DB_TABLE.project}.key ASC,
      ${DB_TABLE.task}.number ASC`)
    .all(bindings);
}

type SearchText = {
  title: string;
  description: string | null;
  comments: string;
};

type SearchHighlightRow = SearchText & {
  rowid: number;
  task_id: string;
  has_marker: number;
  has_nul: number;
  original?: SearchText;
};

function readHighlights(database: Database, match: string, rowIds: Array<number>, marker: string) {
  return database
    .query<SearchHighlightRow>(`SELECT rowid, task_id,
      highlight(${DB_TABLE.taskSearch}, 1, $marker, $marker) AS title,
      highlight(${DB_TABLE.taskSearch}, 2, $marker, $marker) AS description,
      highlight(${DB_TABLE.taskSearch}, 3, $marker, $marker) AS comments,
      instr(title, $marker) > 0 OR instr(coalesce(description, ''), $marker) > 0
        OR instr(comments, $marker) > 0 AS has_marker,
      instr(title, char(0)) > 0 OR instr(coalesce(description, ''), char(0)) > 0
        OR instr(comments, char(0)) > 0 AS has_nul
    FROM ${DB_TABLE.taskSearch}
    WHERE ${DB_TABLE.taskSearch} MATCH $match AND rowid IN (SELECT value FROM json_each($rowIds))`)
    .all({ $match: match, $rowIds: JSON.stringify(rowIds), $marker: marker });
}

function readHighlightsWithNul(
  database: Database,
  match: string,
  rowIds: Array<number>,
  marker: string,
) {
  const sources = database
    .query<
      SearchText & { rowid: number; task_id: string }
    >(`SELECT rowid, task_id, title, description, comments
    FROM ${DB_TABLE.taskSearch} WHERE rowid IN (SELECT value FROM json_each($rowIds))`)
    .all({ $rowIds: JSON.stringify(rowIds) });

  const scratch = openDatabase(":memory:");
  try {
    scratch.exec(TASK_SEARCH_DEFINITION);
    const insert = scratch.query(`INSERT INTO ${DB_TABLE.taskSearch}
      (rowid, task_id, title, description, comments) VALUES (?, ?, ?, ?, ?)`);
    // FTS5 can drop text after NUL when highlighting. Both characters delimit tokens without changing offsets.
    const replaceNul = (text: string) => text.replaceAll("\0", "\u0003");
    for (const source of sources) {
      insert.run(
        source.rowid,
        source.task_id,
        replaceNul(source.title),
        source.description === null ? null : replaceNul(source.description),
        replaceNul(source.comments),
      );
    }
    const originalsByRowId = new Map(sources.map((source) => [source.rowid, source]));
    return readHighlights(scratch, match, rowIds, marker).map((row) => ({
      ...row,
      original: originalsByRowId.get(row.rowid)!,
    }));
  } finally {
    scratch.close();
  }
}

export function getTaskHighlights(match: string, rowIds: Array<number>) {
  const database = getDb();
  // The distinct end characters prevent a marker from overlapping an adjacent source character.
  const newMarker = () => `\u0001${randomUUID()}\u0002`;
  let marker = newMarker();
  let rows = readHighlights(database, match, rowIds, marker);
  while (rows.some((row) => row.has_marker)) {
    marker = newMarker();
    rows = readHighlights(database, match, rowIds, marker);
  }

  const nulRowIds = rows.filter((row) => row.has_nul).map((row) => row.rowid);
  if (nulRowIds.length > 0) {
    const recovered = readHighlightsWithNul(database, match, nulRowIds, marker);
    rows = [...rows.filter((row) => !row.has_nul), ...recovered];
  }
  return { marker, rows };
}
