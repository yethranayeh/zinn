import { z } from "zod";

import { standardizeProjectKey } from "../lib.js";
import { actorSchema } from "./actor.js";
import { listLimitSchema } from "./integer.js";
import { projectCreateSchema } from "./project.js";
import { parseTaskKey, searchQuerySchema } from "./task.js";
import { timestampSchema } from "./timestamp.js";
import {
  minimumUuidReferenceLength,
  normalizeUuidReference,
  uuidReferenceSchema,
  UUID_HEX_LENGTH,
} from "./uuid-reference.js";

export { listLimitMessage as activityLimitMessage } from "./integer.js";
export const minimumActivityIdLength = minimumUuidReferenceLength;
export const activityIdentitySelectors = ["projectKey", "projectId", "taskKey", "taskId"] as const;
export const activityTimestampSchema = timestampSchema;
export const activityProjectKeySchema =
  projectCreateSchema.shape.key.transform(standardizeProjectKey);
export const activityActionSchema = z.enum([
  "create",
  "edit",
  "move",
  "order",
  "archive",
  "unarchive",
  "delete",
  "relation_create",
  "relation_delete",
  "comment_create",
  "comment_edit",
  "comment_delete",
  "claim",
  "claim_take",
  "claim_heartbeat",
  "claim_release",
  "upgrade",
]);
export const activityEntityTypeSchema = z.enum(["task", "project", "column", "label", "database"]);
export const activityChangedFieldsWithOptionalValue = ["column", "priority", "labels"] as const;
export const activityChangedFieldsWithoutValue = ["title", "description", "due_at"] as const;
const changedFieldNames = [
  ...activityChangedFieldsWithOptionalValue,
  ...activityChangedFieldsWithoutValue,
] as const;
const changedFieldMessage = `Changed field must be one of ${changedFieldNames.join(", ")}`;
export const activityChangedFieldSchema = z.enum(changedFieldNames, {
  error: changedFieldMessage,
});
export const activityChangedSchema = z.discriminatedUnion(
  "field",
  [
    z.strictObject({
      field: activityChangedFieldSchema.exclude(["priority", ...activityChangedFieldsWithoutValue]),
      value: z.string().min(1, "Changed value cannot be empty").optional(),
    }),
    z.strictObject({
      field: z.literal("priority"),
      value: z.string().min(1, "Changed value cannot be empty").nullable().optional(),
    }),
    z.strictObject({
      field: activityChangedFieldSchema.extract(activityChangedFieldsWithoutValue),
      value: z
        .never({ error: "Title, description and due_at filters match any change. Omit the value" })
        .optional(),
    }),
  ],
  { error: changedFieldMessage },
);

export type ActivityAction = z.infer<typeof activityActionSchema>;
export type ActivityEntityType = z.infer<typeof activityEntityTypeSchema>;
export type ActivityChangedField = z.infer<typeof activityChangedFieldSchema>;

export const activityTaskKeySchema = z
  .string()
  .refine((value) => parseTaskKey(value) != null, "Invalid task key. Expected format PROJECT-1")
  .transform(standardizeProjectKey);

/** Text output shows an activity ID as this mark followed by the ID's last hexadecimal digits */
export const activityIdSuffixMark = "…";
/** How many of the last digits text output shows. Lookup also reads a bare reference this long as a suffix. */
export const activityIdSuffixLength = 8;
const activityIdSuffixPattern = new RegExp(`^[\\da-f]{${activityIdSuffixLength}}$`, "i");

const uuidReference = uuidReferenceSchema(
  "Activity",
  `Invalid activity ID. Use a UUID or its left prefix, with canonical hyphens or hexadecimal digits, or ${activityIdSuffixMark} followed by its last ${activityIdSuffixLength} hexadecimal digits`,
);
/** A full ID, a canonical left prefix, or the suffix mark followed by the last digits */
const activityReferenceSchema = z.string().superRefine((value, context) => {
  if (!value.startsWith(activityIdSuffixMark)) {
    for (const issue of uuidReference.safeParse(value).error?.issues ?? []) {
      context.addIssue({ code: "custom", message: issue.message });
    }
    return;
  }

  if (!activityIdSuffixPattern.test(value.slice(activityIdSuffixMark.length))) {
    context.addIssue({
      code: "custom",
      message: `Activity ID suffixes after ${activityIdSuffixMark} need exactly ${activityIdSuffixLength} hexadecimal digits`,
    });
  }
});

/** Normalizes full UUIDs and canonical left prefixes to lowercase hex, and suffixes to the mark plus lowercase hex. */
export const activityIdSchema = activityReferenceSchema.transform((value) =>
  value.startsWith(activityIdSuffixMark) ? value.toLowerCase() : normalizeUuidReference(value),
);

/** Accepts the full UUID spellings used by activity lookup, without any prefixes */
function fullActivityEntityIdSchema(entity: string) {
  return z.string({ error: `${entity} ID must be a string` }).transform((value, context) => {
    const parsed = activityIdSchema.safeParse(value);
    if (!parsed.success || parsed.data.length !== UUID_HEX_LENGTH) {
      context.addIssue({
        code: "custom",
        message: `Invalid ${entity.toLowerCase()} ID. Use a full UUID with canonical hyphens or 32 hexadecimal digits`,
      });
      return z.NEVER;
    }

    return parsed.data.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  });
}

export const activityTaskIdSchema = fullActivityEntityIdSchema("Task");
export const activityProjectIdSchema = fullActivityEntityIdSchema("Project");

const activitySessionSchema = z.union([
  z.string().min(1, "Session ID cannot be empty"),
  actorSchema,
]);

export const activityListSchema = z
  .strictObject({
    projectKey: activityProjectKeySchema.optional(),
    projectId: activityProjectIdSchema.optional(),
    taskKey: activityTaskKeySchema.optional(),
    taskId: activityTaskIdSchema.optional(),
    showDeleted: z.boolean().optional(),
    /**
     * Pass an ID to get the events of that session. If an event has no session, its thread ID is compared instead.
     * Pass an actor to get that actor's own events, by the same rule as claims.
     */
    sessionId: activitySessionSchema.optional(),
    /** Pass an ID or an actor to leave out the events that `sessionId` selects with the same value. */
    excludeSessionId: activitySessionSchema.optional(),
    threadId: z.string().min(1, "Thread ID cannot be empty").optional(),
    client: z.string().min(1, "Client name cannot be empty").optional(),
    actions: z.array(activityActionSchema).optional(),
    changed: z.array(activityChangedSchema).optional(),
    changedText: z.array(searchQuerySchema).optional(),
    includeMatches: z.boolean().optional(),
    since: activityTimestampSchema.optional(),
    until: activityTimestampSchema.optional(),
    limit: listLimitSchema.optional(),
    startingAfter: activityReferenceSchema.optional(),
  })
  .superRefine((value, context) => {
    const hasReversedBounds =
      value.since !== undefined && value.until !== undefined && value.since > value.until;
    if (hasReversedBounds) {
      context.addIssue({
        code: "custom",
        path: ["until"],
        message: "Activity until must be at or after since",
      });
    }

    const suppliedSelectors = activityIdentitySelectors.filter(
      (selector) => value[selector] !== undefined,
    );

    if (suppliedSelectors.length > 1) {
      context.addIssue({
        code: "custom",
        path: [suppliedSelectors[1]!],
        message: "Use one of projectKey, projectId, taskKey or taskId",
      });
    }

    const hasUnscopedDeletedSelection =
      value.showDeleted !== undefined &&
      value.taskKey === undefined &&
      value.projectKey === undefined;

    if (hasUnscopedDeletedSelection) {
      context.addIssue({
        code: "custom",
        path: ["showDeleted"],
        message: "showDeleted requires projectKey or taskKey",
      });
    }
  });

export type ActivityListInput = z.input<typeof activityListSchema>;

export const activityFollowSchema = activityListSchema.safeExtend({
  limit: z.never({ error: "Activity followers do not accept limit" }).optional(),
});

export const activityTaskIdentitiesSchema = z.strictObject({
  taskIds: z.array(activityTaskIdSchema).optional(),
  taskKeys: z.array(activityTaskKeySchema).optional(),
});

export type ActivityTaskIdentitiesInput = z.input<typeof activityTaskIdentitiesSchema>;
