import type { PresentedActor } from "../result-schemas.js";
import type { TerminalProps } from "./color.js";
import type {
  Activity,
  ActivityAction,
  ActivityTaskIdentity,
  ActivityTextMatch,
  Actor,
} from "@zinn-dev/core";

import {
  activity,
  activityTaskIdSchema,
  activityTaskKeySchema,
  column,
  label,
  minimumActivityIdLength,
  project,
  timestampSchema,
} from "@zinn-dev/core";

import { replaceControlCharacters } from "./control-characters.js";
import { formatDescriptionPreview } from "./description-presentation.js";
import { formatSearchExcerpt } from "./excerpt-presentation.js";
import { formatCellSeparator, formatRows } from "./row-layout.js";
import { formatSection } from "./section.js";
import { formatLocalTime } from "./time.js";

type NavigationIdentity = {
  /** Undefined when the entity no longer exists and this event recorded no name for it. */
  name?: string;
  status: "current" | "archived" | "deleted";
  distinguishesTaskId?: boolean;
  showsStatus?: boolean;
};

export type PresentedActivity = {
  event: Activity;
  displayId: string;
  navigation: NavigationIdentity;
  removedTasks: Array<ActivityTaskIdentity>;
  /** Added or removed text from the event for filtering listings by changed text. */
  matches?: Array<ActivityTextMatch>;
};

const RECORDED_FIELDS = new Set([
  "id",
  "key",
  "name",
  "title",
  "description",
  "priority",
  "due_at",
  "color",
  "column",
  "columns",
  "project",
  "tasks",
  "labels",
  "added",
  "removed",
  "type",
  "source",
  "target",
  "comment",
  "text",
  "lease_ms",
  "replaced",
  "previous_expires_at",
  "claimed_at",
  "expires_at",
  "cause",
  "previous_version",
  "version",
  "zinn_version",
  "backup",
]);
const CLAIM_ACTIONS = new Set<string>(["claim", "claim_take", "claim_heartbeat", "claim_release"]);
// A released claim records its holder as actor fields, which summaries show as one holder.
const CLAIM_HOLDER_FIELDS = new Set([
  "actor_kind",
  "actor_name",
  "actor_session_id",
  "actor_thread_id",
]);
const RECORDED_TIME_FIELDS = new Set(["due_at", "previous_expires_at", "claimed_at", "expires_at"]);
// Summaries leave out a released claim's own times, which activity view shows.
const CLAIM_SPAN_FIELDS = new Set(["claimed_at", "expires_at"]);

const ENTITY_PREVIEW_LENGTH = 24;
const SESSION_ID_SUFFIX_LENGTH = 8;
const UNKNOWN_ACTOR_NAME = "unknown";
const ACTOR_DETAIL_FIELDS = [
  { key: "actor_kind", label: "Kind" },
  { key: "actor_email", label: "Email" },
  { key: "actor_source", label: "Source" },
  { key: "actor_session_id", label: "Session" },
  { key: "actor_thread_id", label: "Thread" },
  { key: "actor_agent", label: "Agent" },
  { key: "actor_model", label: "Model" },
  { key: "actor_effort", label: "Effort" },
  { key: "actor_client", label: "Client" },
  { key: "actor_directory", label: "Directory" },
] as const;
const ACTION_LABELS: Record<ActivityAction, string> = {
  create: "created",
  edit: "edited",
  move: "moved",
  order: "reordered",
  archive: "archived",
  unarchive: "unarchived",
  delete: "deleted",
  relation_create: "added relation",
  relation_delete: "removed relation",
  comment_create: "added comment",
  comment_edit: "edited comment",
  comment_delete: "deleted comment",
  claim: "claimed",
  claim_take: "took over claim",
  claim_heartbeat: "renewed claim",
  claim_release: "released claim",
  upgrade: "upgraded",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function commonPrefixLength(left: string, right: string) {
  let length = 0;
  while (length < left.length && length < right.length && left[length] === right[length]) {
    length++;
  }

  return length;
}

function canonicalPrefix(id: string, hexLength: number) {
  let digits = 0;

  for (let index = 0; index < id.length; index++) {
    if (id[index] !== "-") {
      digits++;
    }
    if (digits === hexLength) {
      return id.slice(0, index + 1);
    }
  }
  return id;
}

/** Neighbors in sorted UUID order determine the shortest globally unique left prefix. */
export function abbreviateActivityIds(ids: Array<string>) {
  const sorted = ids
    .map((id) => ({ id, hex: id.replaceAll("-", "").toLowerCase() }))
    .sort((left, right) => left.hex.localeCompare(right.hex));
  const prefixes = new Map<string, string>();

  for (const [index, entry] of sorted.entries()) {
    const previous = sorted[index - 1]?.hex ?? "";
    const next = sorted[index + 1]?.hex ?? "";
    const length = Math.max(
      minimumActivityIdLength,
      commonPrefixLength(entry.hex, previous) + 1,
      commonPrefixLength(entry.hex, next) + 1,
    );
    prefixes.set(entry.id, canonicalPrefix(entry.id, length));
  }

  return prefixes;
}

function getTaskNavigation(
  pageEvents: Array<Activity>,
  {
    navigationEvents,
    taskKey,
    taskId,
  }: {
    navigationEvents?: Array<Activity>;
    taskKey?: string;
    taskId?: string;
  },
) {
  if (taskId !== undefined) {
    return activity.getTaskIdentities({ taskId });
  }

  if (taskKey !== undefined) {
    return activity.getTaskIdentities({ taskKey, showDeleted: true });
  }

  // A project selection counts only keys its own deletions recorded. Other pages check every key.
  const selectionKeys = navigationEvents === undefined ? undefined : new Set<string>();
  const deletionEvents = navigationEvents ?? pageEvents;
  function addKey(key: unknown) {
    const parsed = activityTaskKeySchema.safeParse(key);
    if (parsed.success) {
      selectionKeys?.add(parsed.data);
    }
  }

  for (const event of navigationEvents ?? []) {
    if (event.action !== "delete") {
      continue;
    }

    if (event.entity_type === "task") {
      addKey(event.changes?.key);
    } else if (event.entity_type === "project" && Array.isArray(event.changes?.tasks)) {
      for (const snapshot of event.changes.tasks) {
        if (isRecord(snapshot)) {
          addKey(snapshot.key);
        }
      }
    }
  }

  const isHistoricalKey = (key: string) => selectionKeys?.has(key) ?? true;
  const needsTaskIdentities =
    (selectionKeys?.size ?? 0) > 0 || pageEvents.some((event) => event.entity_type === "task");
  if (!needsTaskIdentities) {
    return [];
  }

  /** A deleted task's recorded identity, when it is complete and holds a historical key. */
  function toSnapshot(id: unknown, key: unknown, title: unknown): Array<ActivityTaskIdentity> {
    const parsedKey = activityTaskKeySchema.safeParse(key);
    const isMatchingSnapshot =
      typeof id === "string" &&
      typeof key === "string" &&
      typeof title === "string" &&
      parsedKey.success &&
      isHistoricalKey(parsedKey.data);
    return isMatchingSnapshot ? [{ id, key, title, status: "deleted" }] : [];
  }

  const snapshots = deletionEvents.flatMap((event) => {
    if (event.action !== "delete") {
      return [];
    }

    if (event.entity_type === "task") {
      return toSnapshot(event.entity_id, event.changes?.key, event.changes?.title);
    }

    if (event.entity_type === "project" && Array.isArray(event.changes?.tasks)) {
      return event.changes.tasks
        .filter(isRecord)
        .flatMap((snapshot) => toSnapshot(snapshot.id, snapshot.key, snapshot.title));
    }

    return [];
  });

  // Current tasks the page names, removes or shares a deleted key with.
  const referencedIds = new Set<unknown>(snapshots.map((snapshot) => snapshot.id));
  const pageTaskIds = new Set<string>();
  for (const event of pageEvents) {
    if (event.entity_type === "task") {
      referencedIds.add(event.entity_id);
      pageTaskIds.add(event.entity_id);
    } else if (
      event.entity_type === "project" &&
      event.action === "delete" &&
      Array.isArray(event.changes?.tasks)
    ) {
      for (const snapshot of event.changes.tasks.filter(isRecord)) {
        referencedIds.add(snapshot.id);
      }
    }
  }

  // Current identities come first, recorded deletions fill the gaps
  const identities = new Map<string, ActivityTaskIdentity>();
  function addIdentities(items: Array<ActivityTaskIdentity>) {
    for (const item of items) {
      if (!identities.has(item.id)) {
        identities.set(item.id, item);
      }
    }
  }

  function addDeletedIdentities(items: Array<ActivityTaskIdentity>) {
    addIdentities(
      items.flatMap((item) =>
        item.status === "deleted" ? toSnapshot(item.id, item.key, item.title) : [],
      ),
    );
  }

  addIdentities(activity.getCurrentTaskIdentities({ taskIds: parseTaskIds(referencedIds) }));
  addIdentities(snapshots);
  if (selectionKeys?.size === 0) {
    return [...identities.values()];
  }

  // A page task deleted outside the deletion events above can still hold a historical key.
  addDeletedIdentities(
    activity.getDeletedTaskIdentities({
      taskIds: parseTaskIds(pageTaskIds).filter((id) => !identities.has(id)),
    }),
  );

  // A historical key on the page needs every identity in the database that holds it
  const pageKeys = new Set<string>();
  for (const id of pageTaskIds) {
    const parsedKey = activityTaskKeySchema.safeParse(identities.get(id)?.key);
    if (parsedKey.success && isHistoricalKey(parsedKey.data)) {
      pageKeys.add(parsedKey.data);
    }
  }
  addIdentities(activity.getCurrentTaskIdentities({ taskKeys: [...pageKeys] }));

  // Two identities already settle that a key is shared.
  const identityCounts = new Map<string, number>();
  for (const identity of identities.values()) {
    identityCounts.set(identity.key, (identityCounts.get(identity.key) ?? 0) + 1);
  }

  addDeletedIdentities(
    activity.getDeletedTaskIdentities({
      taskKeys: [...pageKeys].filter((key) => (identityCounts.get(key) ?? 0) < 2),
    }),
  );

  return [...identities.values()];
}

/** The valid task IDs among the given values */
function parseTaskIds(values: Iterable<unknown>) {
  return [...values].flatMap((value) => {
    const parsed = activityTaskIdSchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
}

export function presentActivities(
  events: Array<Activity>,
  options: {
    projectKey?: string;
    projectId?: string;
    showDeleted?: boolean;
    taskKey?: string;
    taskId?: string;
    showsFullIds?: boolean;
    /** Only deletions among the events mark a reused key, as in one current task's history */
    keysFromEventsOnly?: boolean;
    matchesByEventId?: ReadonlyMap<string, Array<ActivityTextMatch>>;
  } = {},
): Array<PresentedActivity> {
  if (events.length === 0) {
    return [];
  }

  const prefixes = options.showsFullIds
    ? new Map<string, string>()
    : abbreviateActivityIds(activity.getIds());
  const hasProjectSelector = options.projectKey !== undefined || options.projectId !== undefined;
  // Recorded names and deleted task keys come only from create and delete snapshots
  const navigationEvents = hasProjectSelector
    ? activity.getAll({
        projectKey: options.projectKey,
        projectId: options.projectId,
        showDeleted: options.showDeleted,
        actions: ["create", "delete"],
      }).events
    : events;
  const tasks = getTaskNavigation(events, {
    navigationEvents:
      hasProjectSelector || options.keysFromEventsOnly ? navigationEvents : undefined,
    taskKey: options.taskKey,
    taskId: options.taskId,
  });
  const tasksById = new Map(tasks.map((identity) => [identity.id, identity]));
  const taskIdsByKey = new Map<string, number>();

  for (const identity of tasks) {
    taskIdsByKey.set(identity.key, (taskIdsByKey.get(identity.key) ?? 0) + 1);
  }

  const projectsById = new Map(project.getAll().map((item) => [item.id, item]));
  const labelsById = events.some((event) => event.entity_type === "label")
    ? new Map(label.getAll().map((item) => [item.id, item]))
    : new Map();
  const navigationByEntity = new Map<string, NavigationIdentity | undefined>();
  const recordedNames = new Map<string, string>();
  if (hasProjectSelector) {
    for (const event of navigationEvents) {
      const isSnapshot = event.action === "create" || event.action === "delete";
      if (!isSnapshot) {
        continue;
      }
      const name = event.changes?.key ?? event.changes?.name;
      const entityKey = `${event.entity_type}:${event.entity_id}`;
      if (typeof name === "string" && !recordedNames.has(entityKey)) {
        recordedNames.set(entityKey, name);
      }
      if (event.entity_type === "project" && Array.isArray(event.changes?.columns)) {
        for (const snapshot of event.changes.columns) {
          if (
            isRecord(snapshot) &&
            typeof snapshot.id === "string" &&
            typeof snapshot.name === "string"
          ) {
            const columnKey = `column:${snapshot.id}`;
            if (!recordedNames.has(columnKey)) {
              recordedNames.set(columnKey, snapshot.name);
            }
          }
        }
      }
    }
  }

  return events.map((event) => {
    const entityKey = `${event.entity_type}:${event.entity_id}`;
    let navigation = navigationByEntity.get(entityKey);

    if (!navigationByEntity.has(entityKey)) {
      switch (event.entity_type) {
        case "task": {
          const identity = tasksById.get(event.entity_id);
          if (identity !== undefined) {
            navigation = {
              name: identity.key,
              status: identity.status === "active" ? "current" : identity.status,
              distinguishesTaskId:
                options.taskId !== undefined || taskIdsByKey.get(identity.key)! > 1,
              showsStatus: options.taskId !== undefined,
            };
          }
          break;
        }
        case "project": {
          const current = projectsById.get(event.entity_id);
          if (current !== undefined) {
            navigation = { name: current.key, status: "current" };
          }
          break;
        }
        case "column": {
          const current = column.getById(event.entity_id);
          if (current != null) {
            navigation = { name: current.name, status: "current" };
          }
          break;
        }
        case "label": {
          const current = labelsById.get(event.entity_id);
          if (current !== undefined) {
            navigation = { name: current.name, status: "current" };
          }
          break;
        }
        case "database":
          navigation = { status: "current" };
          break;
      }
      navigationByEntity.set(entityKey, navigation);
    }
    const isSnapshot = event.action === "create" || event.action === "delete";
    const recordedName = event.changes?.key ?? event.changes?.name;

    // Every existing entity was found above, so it means that a missing one has been *deleted*.
    if (navigation === undefined) {
      navigation = {
        name:
          recordedNames.get(entityKey) ??
          (isSnapshot && typeof recordedName === "string" ? recordedName : undefined),
        status: "deleted",
      };
    }

    const isProjectDeletion = event.entity_type === "project" && event.action === "delete";
    const removedTaskIds =
      isProjectDeletion && Array.isArray(event.changes?.tasks)
        ? new Set(event.changes.tasks.filter(isRecord).map((snapshot) => snapshot.id))
        : new Set();

    return {
      event,
      displayId: options.showsFullIds ? event.id : prefixes.get(event.id)!,
      navigation,
      removedTasks:
        !hasProjectSelector && options.taskKey === undefined && options.taskId === undefined
          ? []
          : tasks.filter((identity) => removedTaskIds.has(identity.id)),
      matches: options.matchesByEventId?.get(event.id),
    };
  });
}

function formatNavigation(entry: PresentedActivity, options: { showsFullNames?: boolean } = {}) {
  const { event, navigation } = entry;
  const identity = navigation.distinguishesTaskId ? `; ${event.entity_id}` : "";
  let name = event.entity_id;
  if (navigation.name !== undefined) {
    name = options.showsFullNames ? navigation.name : formatDescriptionPreview(navigation.name);
  }
  return `${event.entity_type} ${name} [${navigation.status}${identity}]`;
}

function summarizeValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (isRecord(value)) {
    const name = value.key ?? value.name ?? value.title ?? value.id;
    if (typeof name === "string") {
      return name;
    }
  }

  return JSON.stringify(value);
}

function isRecordedChangePair(event: Activity, value: unknown): value is [unknown, unknown] {
  return (
    ["edit", "move", "comment_edit"].includes(event.action) &&
    Array.isArray(value) &&
    value.length === 2
  );
}

function formatDeadline(value: unknown) {
  const parsed = timestampSchema.safeParse(value);
  return parsed.success
    ? formatLocalTime(parsed.data, { includesSeconds: true })
    : summarizeValue(value);
}

/**
 * Summarizes a claim action's holder, replaced claim and times.
 * Returns `null` to leave the field out, or `undefined` for the usual summary.
 */
function summarizeClaimChange(
  changes: Record<string, unknown>,
  field: string,
  value: unknown,
): string | null | undefined {
  if (CLAIM_HOLDER_FIELDS.has(field)) {
    const holder = changes as Pick<PresentedActor, "actor_name" | "actor_kind">;
    return field === "actor_kind" ? `holder: ${formatActorLabel(holder)}` : null;
  }

  if (CLAIM_SPAN_FIELDS.has(field)) {
    return null;
  }

  if (field === "replaced") {
    return isRecord(value)
      ? `replaced: ${formatActorLabel(value as Pick<PresentedActor, "actor_name" | "actor_kind">)}`
      : null;
  }

  if (RECORDED_TIME_FIELDS.has(field)) {
    return `${field}: ${formatDeadline(value)}`;
  }

  return undefined;
}

function formatRemovedTasks(entry: PresentedActivity) {
  return entry.removedTasks.map((identity) => `removed ${identity.key} (${identity.id})`);
}

function formatChangeSummary(
  entry: PresentedActivity,
  options: { showsRemovedTasks?: boolean; omitsIdentity?: boolean } = {},
) {
  const { event } = entry;
  const changes = event.changes;
  let summary = "";
  const isDatabaseUpgrade =
    event.entity_type === "database" &&
    event.action === "upgrade" &&
    typeof changes?.previous_version === "number" &&
    typeof changes.version === "number";

  if (isDatabaseUpgrade) {
    summary = `schema ${changes.previous_version} to ${changes.version}`;
  } else if (changes !== null) {
    summary = Object.entries(changes)
      .map(([field, value]) => {
        const isSnapshot = event.action === "create" || event.action === "delete";
        if (isSnapshot && value === null) {
          return null;
        }

        if (CLAIM_ACTIONS.has(event.action)) {
          const claimSummary = summarizeClaimChange(changes, field, value);
          if (claimSummary !== undefined) {
            return claimSummary;
          }
        }

        const repeatsIdentity =
          options.omitsIdentity &&
          isSnapshot &&
          (field === "key" || field === "name") &&
          value === entry.navigation.name;
        if (repeatsIdentity) {
          return null;
        }

        if (!RECORDED_FIELDS.has(field)) {
          return `${field}: ${JSON.stringify(value)}`;
        }

        if (field === "description") {
          return event.action === "edit" ? "description changed" : "description recorded";
        }

        if (field === "title" && options.omitsIdentity && isSnapshot) {
          return summarizeValue(value);
        }

        if (field === "due_at") {
          return isRecordedChangePair(event, value)
            ? `${field}: ${formatDeadline(value[0])} -> ${formatDeadline(value[1])}`
            : `${field}: ${formatDeadline(value)}`;
        }

        if (isRecordedChangePair(event, value)) {
          return `${field}: ${summarizeValue(value[0])} -> ${summarizeValue(value[1])}`;
        }

        if (Array.isArray(value)) {
          if (field === "labels" && value.length === 0) {
            return null;
          }
          return `${field}: ${value.length}`;
        }

        if (field === "labels" && isRecord(value)) {
          const additions =
            Array.isArray(value.added) && value.added.length > 0
              ? `added labels ${value.added.map(summarizeValue).join(", ")}`
              : "";
          const removals =
            Array.isArray(value.removed) && value.removed.length > 0
              ? `removed labels ${value.removed.map(summarizeValue).join(", ")}`
              : "";
          return (
            [additions, removals].filter((part) => part.length > 0).join("; ") ||
            `labels: ${JSON.stringify(value)}`
          );
        }

        if (field === "comment" && isRecord(value)) {
          return `${summarizeValue(value)}${typeof value.text === "string" ? `: ${value.text}` : ""}`;
        }
        return `${field}: ${summarizeValue(value)}`;
      })
      .filter((part) => part !== null)
      .join("; ");
  }
  const removed = options.showsRemovedTasks === false ? "" : formatRemovedTasks(entry).join("; ");
  return [formatDescriptionPreview(summary), removed].filter((part) => part.length > 0).join("; ");
}

function formatActivityAction(event: Activity) {
  const previousExpiry = event.changes?.previous_expires_at;
  const resumedExpiredClaim =
    event.action === "claim_heartbeat" &&
    typeof previousExpiry === "number" &&
    previousExpiry <= event.created_at;

  return resumedExpiredClaim
    ? "resumed expired claim"
    : (ACTION_LABELS[event.action] ?? event.action);
}

function formatActivityContent(entry: PresentedActivity) {
  const { event, navigation } = entry;
  const name = navigation.name ?? event.entity_id;
  const shortName = formatDescriptionPreview(name, { maxLength: ENTITY_PREVIEW_LENGTH });
  const entityType =
    event.entity_type === "task" && navigation.name !== undefined ? "" : `${event.entity_type} `;
  const isMutableCurrentName =
    navigation.status === "current" &&
    (event.entity_type === "label" || event.entity_type === "column");
  let marker = "";
  if (navigation.status === "deleted" || navigation.showsStatus) {
    marker = ` [${navigation.status}]`;
  } else if (isMutableCurrentName) {
    marker = " [current name]";
  }
  const action = formatActivityAction(event);
  const summary = formatChangeSummary(entry, { showsRemovedTasks: false, omitsIdentity: true });
  // Keep the content cells together so only metadata aligns across rows.
  // The database has no name of its own, so its type alone names it.
  const entity =
    event.entity_type === "database" ? event.entity_type : `${entityType}${shortName}${marker}`;
  const cells = [entity, action];
  if (summary.length > 0) {
    cells.push(summary);
  }
  const lines = [cells.join(formatCellSeparator())];

  if (shortName !== name) {
    let nameLabel = "Entity ID";
    if (navigation.name !== undefined) {
      const field =
        event.entity_type === "task" || event.entity_type === "project" ? "key" : "name";
      nameLabel = `Full ${event.entity_type} ${field}`;
    }
    lines.push(`${nameLabel}: ${name}`);
  }
  if (navigation.distinguishesTaskId) {
    lines.push(`Task ID: ${event.entity_id}`);
  }
  lines.push(...formatRemovedTasks(entry));
  lines.push(...(entry.matches ?? []).map(formatChangedTextExcerpt));
  return lines.join("\n");
}

const CHANGED_TEXT_SOURCE_LABELS = { title: "Title", description: "Description" };

function formatChangedTextExcerpt(match: ActivityTextMatch) {
  const source =
    match.field === "comment"
      ? `Comment ${match.comment_key}`
      : CHANGED_TEXT_SOURCE_LABELS[match.field];
  return formatSearchExcerpt(`${source} ${match.change}`, match);
}

function formatRecordedValue(value: unknown): string {
  if (typeof value === "string") {
    return replaceControlCharacters(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "[]";
    }
    return value
      .map((item, index) => formatSection(`Item ${index + 1}`, formatRecordedValue(item)))
      .join("\n\n");
  }
  if (isRecord(value)) {
    return (
      Object.entries(value)
        .map(([field, item]) =>
          formatSection(
            field,
            RECORDED_FIELDS.has(field)
              ? formatRecordedValue(item)
              : replaceControlCharacters(JSON.stringify(item, null, 2)),
          ),
        )
        .join("\n\n") || "{}"
    );
  }
  return replaceControlCharacters(JSON.stringify(value));
}

function formatRecordedChanges(event: Activity) {
  if (event.changes === null) {
    return "null";
  }

  const sections: Array<string> = [];
  const unknownFields: Record<string, unknown> = {};
  const isClaimAction = CLAIM_ACTIONS.has(event.action);

  for (const [field, value] of Object.entries(event.changes)) {
    const isRecordedField =
      RECORDED_FIELDS.has(field) || (isClaimAction && CLAIM_HOLDER_FIELDS.has(field));
    if (!isRecordedField) {
      unknownFields[field] = value;
      continue;
    }

    const formatValue = RECORDED_TIME_FIELDS.has(field) ? formatDeadline : formatRecordedValue;
    const body = isRecordedChangePair(event, value)
      ? `${formatSection("From", formatValue(value[0]))}\n\n${formatSection("To", formatValue(value[1]))}`
      : formatValue(value);

    sections.push(formatSection(field, body));
  }
  if (Object.keys(unknownFields).length > 0) {
    sections.push(
      formatSection("Raw JSON", replaceControlCharacters(JSON.stringify(unknownFields, null, 2))),
    );
  }
  return sections.join("\n\n") || "{}";
}

export function presentActor(actor: Actor): PresentedActor {
  return {
    actor_name: actor.name,
    actor_email: actor.email,
    actor_kind: actor.kind,
    actor_source: actor.source ?? null,
    actor_session_id: actor.sessionId ?? null,
    actor_thread_id: actor.threadId ?? null,
    actor_agent: actor.agent ?? null,
    actor_model: actor.model ?? null,
    actor_effort: actor.effort ?? null,
    actor_client: actor.client ?? null,
    actor_directory: actor.directory ?? null,
  };
}

export function formatActor(actor: PresentedActor) {
  return [
    actor.actor_name ?? UNKNOWN_ACTOR_NAME,
    ...ACTOR_DETAIL_FIELDS.map(({ key, label }) => `${label}: ${actor[key] ?? "null"}`),
  ].join("\n");
}

/** An actor's name and kind, as activity rows show who acted */
export function formatActorLabel(actor: Pick<PresentedActor, "actor_name" | "actor_kind">) {
  return `${actor.actor_name ?? UNKNOWN_ACTOR_NAME} (${actor.actor_kind})`;
}

/** The last characters of a session or thread ID after an ellipsis, or the whole ID when it is that short */
export function formatShortSessionId(id: string) {
  const characters = [...id];
  return characters.length <= SESSION_ID_SUFFIX_LENGTH
    ? id
    : `…${characters.slice(-SESSION_ID_SUFFIX_LENGTH).join("")}`;
}

/** The actor label, followed by the short session ID, or thread ID when no session is recorded */
export function formatActorWithSession(
  actor: Pick<PresentedActor, "actor_name" | "actor_kind" | "actor_session_id" | "actor_thread_id">,
) {
  const id = actor.actor_session_id ?? actor.actor_thread_id;
  return id === null
    ? formatActorLabel(actor)
    : `${formatActorLabel(actor)} ${formatShortSessionId(id)}`;
}

export function formatActivityList(
  entries: Array<PresentedActivity>,
  options: { showsDetails?: boolean } & TerminalProps = {},
) {
  const rows = entries.map((entry) => {
    const metadata = [
      { text: entry.displayId },
      { text: formatLocalTime(entry.event.created_at), style: "dim" as const },
      { text: formatActorWithSession(entry.event) },
      { text: entry.event.actor_client ?? "null" },
    ];

    if (!options.showsDetails) {
      return [...metadata, { text: formatActivityContent(entry) }];
    }

    return [
      ...metadata,
      { text: formatNavigation(entry, { showsFullNames: true }) },
      {
        text:
          entry.event.action === "claim_heartbeat"
            ? `${entry.event.action} (${formatActivityAction(entry.event)})`
            : entry.event.action,
      },
      { text: formatChangeSummary(entry) || "-" },
    ];
  });
  if (!options.showsDetails) {
    return formatRows(rows, { indentsContinuationLines: true });
  }
  return entries
    .map((entry, index) =>
      [
        formatRows([rows[index]!]),
        formatSection("Entity", `${entry.event.entity_type} ${entry.event.entity_id}`, options),
        ...(entry.navigation.name === undefined
          ? []
          : [
              formatSection(
                "Navigation",
                formatNavigation(entry, { showsFullNames: true }),
                options,
              ),
            ]),
        formatSection("Actor", formatActor(entry.event), options),
        formatSection("Changes", formatRecordedChanges(entry.event), options),
      ].join("\n\n"),
    )
    .join("\n\n");
}
