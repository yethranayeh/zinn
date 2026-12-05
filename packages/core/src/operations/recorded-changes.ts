// Readers of the `changes` JSON stored on activity events. Unrecognized shapes yield no values.

import type { Activity } from "../types.js";
import type { RecordedText } from "./search.js";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The new value in a `[before, after]` change. */
export function getRecordedNewValue(value: unknown): unknown {
  if (!Array.isArray(value) || value.length !== 2) {
    return undefined;
  }

  return value[1];
}

/** The old value in a `[before, after]` change */
export function getRecordedOldValue(value: unknown): unknown {
  if (!Array.isArray(value) || value.length !== 2) {
    return undefined;
  }

  return value[0];
}

export function getRecordedNullableText(value: unknown): Array<string | null> {
  if (value !== null && typeof value !== "string") {
    return [];
  }

  return [value];
}

export function getRecordedLabelNames(value: unknown): Array<string> {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((name): name is string => typeof name === "string");
}

export function getChangedLabelNames(value: unknown, change: "added" | "removed"): Array<string> {
  if (!isRecord(value)) {
    return [];
  }

  return getRecordedLabelNames(value[change]);
}

function asText(value: unknown) {
  return typeof value === "string" ? value : null;
}

/** The key of the comment a comment event records, such as `APP-1#2` */
export function getRecordedCommentKey(changes: Activity["changes"]) {
  const recorded = changes?.comment;
  return isRecord(recorded) && typeof recorded.key === "string" ? recorded.key : undefined;
}

/** The text a comment create or delete records with its comment */
export function getRecordedCommentText(changes: Activity["changes"]) {
  const recorded = changes?.comment;
  return isRecord(recorded) ? asText(recorded.text) : null;
}

/**
 * The title, description and comment text a task event records before and after it.
 * A create counts its text as new. A task or comment deletion counts its text as old.
 */
export function getRecordedTexts(event: Activity): Array<RecordedText> {
  if (event.entity_type !== "task") {
    return [];
  }

  const changes = event.changes;
  const texts: Array<RecordedText> = [];
  const addText = (text: RecordedText) => {
    if (text.old !== null || text.new !== null) {
      texts.push(text);
    }
  };
  const commentKey = getRecordedCommentKey(changes);

  switch (event.action) {
    case "create":
      addText({ field: "title", old: null, new: asText(changes?.title) });
      addText({ field: "description", old: null, new: asText(changes?.description) });
      break;
    case "edit":
      for (const field of ["title", "description"] as const) {
        addText({
          field,
          old: asText(getRecordedOldValue(changes?.[field])),
          new: asText(getRecordedNewValue(changes?.[field])),
        });
      }
      break;
    case "delete":
      addText({ field: "title", old: asText(changes?.title), new: null });
      break;
    case "comment_create":
      if (commentKey !== undefined) {
        addText({
          field: "comment",
          comment_key: commentKey,
          old: null,
          new: getRecordedCommentText(changes),
        });
      }
      break;
    case "comment_edit":
      if (commentKey !== undefined) {
        addText({
          field: "comment",
          comment_key: commentKey,
          old: asText(getRecordedOldValue(changes?.text)),
          new: asText(getRecordedNewValue(changes?.text)),
        });
      }
      break;
    case "comment_delete":
      if (commentKey !== undefined) {
        addText({
          field: "comment",
          comment_key: commentKey,
          old: getRecordedCommentText(changes),
          new: null,
        });
      }
      break;
  }

  return texts;
}
