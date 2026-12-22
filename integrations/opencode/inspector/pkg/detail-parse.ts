import type { Loaded, Relation, TaskComment, TaskDetail } from "./types.ts";

import {
  asFiniteNumber,
  asString,
  asStringArray,
  errorText,
  isRecord,
  parseClaim,
} from "./parse.ts";

export function parseRelations(value: unknown): Array<Relation> {
  if (!Array.isArray(value)) {
    return [];
  }

  const out: Array<Relation> = [];

  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const task = item["task"];
    if (!isRecord(task)) {
      continue;
    }
    const key = asString(task["key"]);
    if (!key) {
      continue;
    }
    out.push({
      type: asString(item["type"]) ?? "related",
      direction: asString(item["direction"]) ?? null,
      task: {
        key,
        title: asString(task["title"]) ?? "",
        status: asString(task["status"]) ?? "",
        column: asString(task["column"]) ?? "",
        columnCategory: asString(task["column_category"]) ?? null,
      },
    });
  }
  return out;
}
export function parseComments(value: unknown): Array<TaskComment> {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: Array<TaskComment> = [];
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const key = asString(item["key"]);
    const text = asString(item["text"]);
    if (key === undefined || text === undefined) {
      continue;
    }
    out.push({ key, text, createdAt: asFiniteNumber(item["created_at"]) });
  }
  return out;
}
export function parseTaskDetail(raw: string): Loaded<TaskDetail> {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    return { ok: false, error: `bad zinn json: ${errorText(error)}` };
  }

  if (!isRecord(data)) {
    return { ok: false, error: "unexpected zinn task view shape" };
  }

  const key = asString(data["key"]);
  const title = asString(data["title"]);
  if (!key || !title) {
    return { ok: false, error: "zinn task view had no key/title" };
  }

  const claim = data["claim"];
  const holderName = isRecord(claim) ? asString(claim["actor_name"]) : undefined;
  return {
    ok: true,
    value: {
      key,
      title,
      status: asString(data["status"]) ?? "",
      column: asString(data["column"]) ?? "",
      columnCategory: asString(data["column_category"]) ?? null,
      // The CLI shows an empty stored priority like a missing one.
      priority: asString(data["priority"]) || null,
      dueAt: asFiniteNumber(data["due_at"]),
      labels: asStringArray(data["labels"]),
      claim: parseClaim(claim),
      claimHolder:
        holderName === undefined
          ? null
          : {
              name: holderName,
              kind: isRecord(claim) ? (asString(claim["actor_kind"]) ?? null) : null,
            },
      relations: parseRelations(data["relations"]),
      comments: parseComments(data["comments"]),
      description: asString(data["description"]) ?? "",
      createdAt: asFiniteNumber(data["created_at"]),
      updatedAt: asFiniteNumber(data["updated_at"]),
    },
  };
}
