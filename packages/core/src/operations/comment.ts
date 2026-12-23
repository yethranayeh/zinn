import type { Actor } from "../schemas/actor.js";
import type {
  CommentCreateInput,
  CommentDeleteInput,
  CommentEditInput,
} from "../schemas/comment.js";
import type { CommentChange, CommentedClaim, CommentWithKey } from "../types.js";

import { writeTransaction } from "../db.js";
import * as dbClaim from "../db/claim.js";
import * as dbComment from "../db/comment.js";
import * as dbTask from "../db/task.js";
import { actorSchema } from "../schemas/actor.js";
import { commentCreateSchema, commentDeleteSchema, commentEditSchema } from "../schemas/comment.js";
import { validateTaskInput } from "../schemas/task.js";
import {
  getTaskByKey,
  readTaskByKey,
  getCommentByKey,
  attachCommentKey,
  attachTaskKey,
  describeOthersClaim,
  updateTaskSearchRecord,
  recordTaskActivity,
  resolveCommentText,
  requireExpectedValues,
} from "./shared.js";

const guardedCommentFields = ["text"] as const;

function describeComment(comment: CommentWithKey) {
  return { id: comment.id, key: comment.key, text: comment.text };
}

/** The live claim someone else holds on a comment's task as a field to spread into the result */
function readCommentedClaim(taskId: string, actor: Actor, now: number): CommentedClaim {
  const { key } = attachTaskKey(dbTask.getById(taskId)!);
  const othersClaim = describeOthersClaim(key, dbClaim.getByTaskId(taskId), actor, now);

  return othersClaim === undefined ? {} : { othersClaim };
}

export const comment = {
  getByKey: getCommentByKey,
  getAll: (taskKey: string) =>
    readTaskByKey(taskKey, (taskMatch) =>
      dbComment
        .getAllByTaskId(taskMatch.id)
        .map((commentMatch) => attachCommentKey(commentMatch, taskMatch.key)),
    ),
  create: (input: CommentCreateInput, actor: Actor): CommentWithKey & CommentedClaim => {
    const props = validateTaskInput(commentCreateSchema, input);
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() => {
      const taskMatch = getTaskByKey(props.taskKey);
      const counter = dbTask.incrementCommentCounterById(taskMatch.id);

      if (counter == null) {
        throw new Error(`Task comment number could not be retrieved for "${taskMatch.key}"`);
      }

      const createdComment = attachCommentKey(
        dbComment.create({
          task_id: taskMatch.id,
          number: counter.comment_count,
          text: props.text,
        })!,
        taskMatch.key,
      );
      updateTaskSearchRecord(taskMatch.id);

      recordTaskActivity(validActor, {
        taskId: taskMatch.id,
        action: "comment_create",
        changes: { comment: describeComment(createdComment) },
        createdAt: createdComment.created_at,
      });

      return {
        ...createdComment,
        ...readCommentedClaim(taskMatch.id, validActor, createdComment.created_at),
      };
    });
  },
  edit: (input: CommentEditInput, actor: Actor): CommentChange => {
    const props = validateTaskInput(commentEditSchema, input);
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() => {
      const existing = getCommentByKey(props.commentKey);
      requireExpectedValues(
        "comment",
        existing.key,
        guardedCommentFields,
        props.expected,
        existing,
      );

      const text = resolveCommentText(props.text, existing.text, `comment ${existing.key}`);

      if (existing.text === text) {
        return { comment: existing, changed: false };
      }

      const now = Date.now();
      const editedComment = {
        ...dbComment.update({ id: existing.id, text, updated_at: now })!,
        key: existing.key,
      };
      updateTaskSearchRecord(existing.task_id);

      recordTaskActivity(validActor, {
        taskId: existing.task_id,
        action: "comment_edit",
        changes: {
          comment: { id: existing.id, key: existing.key },
          text: [existing.text, editedComment.text],
        },
        createdAt: now,
      });

      return {
        comment: editedComment,
        changed: true,
        ...readCommentedClaim(existing.task_id, validActor, now),
      };
    });
  },
  delete: (input: CommentDeleteInput, actor: Actor): CommentWithKey & CommentedClaim => {
    const props = validateTaskInput(commentDeleteSchema, input);
    const validActor = validateTaskInput(actorSchema, actor);

    return writeTransaction(() => {
      const existing = getCommentByKey(props.commentKey);
      const now = Date.now();

      recordTaskActivity(validActor, {
        taskId: existing.task_id,
        action: "comment_delete",
        changes: { comment: describeComment(existing) },
        createdAt: now,
      });
      dbComment.deleteById(existing.id);
      updateTaskSearchRecord(existing.task_id);

      return { ...existing, ...readCommentedClaim(existing.task_id, validActor, now) };
    });
  },
};
