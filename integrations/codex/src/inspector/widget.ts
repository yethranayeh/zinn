import type { PresentedTaskDetail } from "../../../../packages/cli/src/result-schemas.js";
import type { TaskViews, ViewSection } from "./capabilities";
import type { InspectorClaim } from "./claims";
import type { ConflictChoices, EditField, EditValues } from "./edit-draft";
import type { RecentRead } from "./references";
import type { RexResumeResult, RexSession } from "./rex";
import type { InspectorRead, SelectionSave } from "./selection";
import type {
  TaskColumnsRead,
  TaskActionRead,
  TaskEdits,
  TaskEditOptionsRead,
} from "./task-actions";
import type { TaskRead } from "./task-reader";

import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";

import { INSPECTOR_VERSION, RECENT_POLL_MS } from "../runtime";
import { argvKeys } from "../shared/keys";
import { ClaimNotices } from "./claim-notices";
import { claimSessionId, isLiveClaim } from "./claims";
import { EDIT_FIELDS, applyConflictChoices, changedEdits, editValues } from "./edit-draft";
import { firstParagraph, priorityWord, relationWord, taskDetailLayout } from "./task-detail";

const revealView = document.body.dataset.view === "reveal";
const app = new App({
  name: revealView ? "Zinn task view" : "Zinn task inspector",
  version: INSPECTOR_VERSION,
});
const detail = document.querySelector<HTMLElement>("#detail")!;
const keyInput = document.querySelector<HTMLInputElement>("#key")!;
const refresh = document.querySelector<HTMLButtonElement>("#refresh")!;
const lookup = document.querySelector<HTMLFormElement>("#lookup")!;
const status = document.querySelector<HTMLElement>("#status")!;
const selectionStatus = document.querySelector<HTMLElement>("#selection-status")!;
const store = document.querySelector<HTMLElement>("#store")!;
const recentList = document.querySelector<HTMLElement>("#recent-list")!;
const recentStatus = document.querySelector<HTMLElement>("#recent-status")!;
const recentCount = document.querySelector<HTMLElement>("#recent-count")!;
const referencesToggle = document.querySelector<HTMLButtonElement>("#references-toggle")!;
const held = document.querySelector<HTMLElement>("#held")!;
const heldList = document.querySelector<HTMLElement>("#held-list")!;
const claimNoticeList = document.querySelector<HTMLElement>("#claim-notices")!;
const discardPrompt = document.querySelector<HTMLElement>("#discard-prompt")!;
const keepEditing = document.querySelector<HTMLButtonElement>("#keep-editing")!;
// Keep the selected task near the lookup even when a chat has many references.
const COLLAPSED_REFERENCE_COUNT = 3;

if (revealView) {
  document.title = "Zinn task view";
  document.querySelector<HTMLElement>("#view-title")!.textContent = "Task view";
  lookup.querySelector<HTMLLabelElement>("label")!.hidden = true;
  lookup.querySelector<HTMLButtonElement>("#open-task")!.hidden = true;
  document.querySelector<HTMLElement>("#recent")!.hidden = true;
}

let revealRequest: { key: string; scope: string } | { error: string } | undefined;
let selected: string | undefined;
let selectionVersion = 0;
let userNavigated = false;
let connected = false;
let disposed = false;
let recentLoading = false;
let recentPending = false;
let recentVersion = 0;
let taskLinksSignature = "";
let referencesExpanded = false;
let moving = false;
let polling: ReturnType<typeof setInterval> | undefined;
let claimExpiry: ReturnType<typeof setTimeout> | undefined;
let recentValue: RecentRead | undefined;
let rexSessions: Array<RexSession> = [];
let detailClaim:
  | {
      taskId: string;
      article: HTMLElement;
      claim: InspectorClaim | null;
      marks: TaskViews["glyphs"]["claimHolder"];
    }
  | undefined;
let historyRequested = false;
let claimClockRunning = false;
const claimNotices = new ClaimNotices();
let selectionSave = Promise.resolve();
let selectionIntentVersion = 0;
let draft: { form: HTMLFormElement; changes(): TaskEdits } | undefined;
let saving = false;
let afterDiscard: (() => void) | undefined;

function leaveDraft(action: () => void) {
  if (saving) {
    return;
  }
  if (draft && Object.keys(draft.changes()).length > 0) {
    afterDiscard = action;
    discardPrompt.hidden = false;
    keepEditing.focus();
    return;
  }
  draft = undefined;
  action();
}

keepEditing.addEventListener("click", () => {
  afterDiscard = undefined;
  discardPrompt.hidden = true;
  draft?.form.querySelector<HTMLInputElement>("input")?.focus();
});
document.querySelector("#discard-changes")!.addEventListener("click", () => {
  const action = afterDiscard;
  afterDiscard = undefined;
  discardPrompt.hidden = true;
  draft = undefined;
  action?.();
});

function markSelection() {
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    "#recent-list button, #held-list button",
  )) {
    button.setAttribute("aria-current", String(button.dataset.key === selected));
  }
}

function template<T extends HTMLElement>(id: string): T {
  const source = document.querySelector<HTMLTemplateElement>(`#${id}`)!;
  return (source.content.cloneNode(true) as DocumentFragment).firstElementChild as T;
}

function showReferences() {
  const buttons = [...recentList.querySelectorAll<HTMLButtonElement>("button")];
  buttons.forEach((button, index) => {
    button.hidden = !referencesExpanded && index >= COLLAPSED_REFERENCE_COUNT;
  });
  referencesToggle.hidden = buttons.length <= COLLAPSED_REFERENCE_COUNT;
  referencesToggle.setAttribute("aria-expanded", String(referencesExpanded));
  referencesToggle.textContent = referencesExpanded
    ? "Show fewer references"
    : `Show all ${buttons.length} references`;
}

function renderRecent(value: RecentRead, requestedDetail?: typeof detailClaim) {
  recentValue = value;
  if (value.claimSnapshot) {
    const { scope, watched } = value.claimSnapshot;
    const claims = [...value.held, ...watched];
    claimNotices.observe(scope, claims, Date.now());
    claimClockRunning = true;
    if (requestedDetail && requestedDetail === detailClaim) {
      const { taskId, article, claim, marks } = requestedDetail;
      const latestClaim = claims.find(({ id }) => id === taskId)?.claim ?? null;
      if (JSON.stringify(claim) !== JSON.stringify(latestClaim)) {
        renderTaskClaim(article, taskId, latestClaim, marks);
        updateTaskLayout(article);
      }
    }
  } else if (value.kind === "absent_metadata" || value.kind === "conflicting_metadata") {
    claimNotices.reset();
    claimClockRunning = true;
  }
  const messages: Record<RecentRead["kind"], string> = {
    ready: value.references.length
      ? "Observed CLI calls, dispatches and completed replies."
      : "No observed task references in this chat yet.",
    absent_metadata: "The host did not identify this chat. Manual lookup is available.",
    conflicting_metadata: "The host supplied conflicting chat IDs. Manual lookup is available.",
    no_feed: "No observer feed is available for this chat yet.",
    error: value.error ?? "Could not read recent references.",
  };

  const warnings = [];
  if (value.replyFailures) {
    warnings.push(
      `${value.replyFailures} completed replies could not be checked against this store.`,
    );
  }

  if (value.incomplete) {
    warnings.push(`${value.incomplete} incomplete observer records.`);
  }

  if (value.atCapacity) {
    warnings.push("Observer capacity reached. Newer references may be absent.");
  }

  recentStatus.textContent = [messages[value.kind], ...warnings].join(" ");
  recentCount.textContent = value.references.length ? String(value.references.length) : "";
  updateClaimDisplays();
}

type TaskLinkRow = {
  key: string;
  title: string;
  meta?: string;
  ownership?: InspectorClaim["ownership"];
};

const claimMarks = {
  chat: { symbol: "◆", label: "Live claim held by this chat" },
  other: { symbol: "◇", label: "Live claim held by another holder" },
  unknown: { symbol: "◇", label: "Live claim" },
};

function renderTaskLinks(list: HTMLElement, rows: Array<TaskLinkRow>) {
  const existing = new Map(
    [...list.querySelectorAll<HTMLButtonElement>("button")].map((button) => [
      button.dataset.key!,
      button,
    ]),
  );
  rows.forEach(({ key, title, meta, ownership }, index) => {
    let button = existing.get(key);
    if (!button) {
      button = template<HTMLButtonElement>("reference-template");
      button.dataset.key = key;
      button.addEventListener("click", () => {
        void openTask(key, { focusHeading: true, remember: true });
      });
    }
    button.querySelector<HTMLElement>("[data-key]")!.textContent = key;
    button.querySelector<HTMLElement>("[data-title]")!.textContent = title;
    const metadata = button.querySelector<HTMLElement>("[data-meta]")!;
    metadata.textContent = meta ?? "";
    metadata.hidden = meta === undefined;
    const mark = button.querySelector<HTMLElement>("[data-claim-mark]")!;
    const presentation = ownership === undefined ? undefined : claimMarks[ownership];
    mark.hidden = presentation === undefined;
    mark.querySelector<HTMLElement>("[aria-hidden]")!.textContent = presentation?.symbol ?? "";
    mark.querySelector<HTMLElement>(".sr-only")!.textContent = presentation?.label ?? "";
    mark.title = presentation?.label ?? "";
    button.title = title;
    existing.delete(key);
    if (list.children[index] !== button) {
      list.insertBefore(button, list.children[index] ?? null);
    }
  });
  for (const button of existing.values()) {
    button.remove();
  }
}

function renderRecentAndHeld(value: RecentRead, now: number) {
  const referenceRows = value.references.map(({ key, task }): TaskLinkRow => ({
    key,
    title: task?.title ?? (value.kind === "ready" ? "Not in this store" : "Cannot verify"),
    meta: task?.status === "Archived" ? "Archived" : task?.column,
    ownership: isLiveClaim(task?.claim, now) ? task.claim.ownership : undefined,
  }));
  const heldRows = value.held
    .filter((task) => isLiveClaim(task.claim, now))
    .map(({ key, title }): TaskLinkRow => ({ key, title }));
  const signature = JSON.stringify([referenceRows, heldRows]);
  if (signature === taskLinksSignature) {
    return;
  }
  taskLinksSignature = signature;

  const focused = document.activeElement as HTMLElement;
  const focusedReference = recentList.contains(focused);
  const focusedHeld = heldList.contains(focused);
  const hadListFocus =
    (focusedReference || focusedHeld || focused === referencesToggle) && document.hasFocus();
  renderTaskLinks(recentList, referenceRows);
  renderTaskLinks(heldList, heldRows);
  held.hidden = heldRows.length === 0;
  if (focusedReference && [...recentList.children].indexOf(focused) >= COLLAPSED_REFERENCE_COUNT) {
    referencesExpanded = true;
  }
  showReferences();
  markSelection();
  if (hadListFocus && document.activeElement === document.body) {
    if (focused.isConnected && !focused.hidden) {
      focused.focus({ preventScroll: true });
    } else {
      const equivalent = focusedHeld
        ? [...recentList.querySelectorAll<HTMLButtonElement>("button")].find(
            (button) => button.dataset.key === focused.dataset.key && !button.hidden,
          )
        : undefined;
      (equivalent ?? recentStatus).focus({ preventScroll: true });
    }
  }
}

function renderClaimNotices(now: number) {
  const { notices, nextAt } = claimNotices.update(now);
  const existing = new Map(
    [...claimNoticeList.querySelectorAll("li")].map((item) => [item.dataset.taskId, item]),
  );
  for (const { id, key, kind, expiresAt } of notices) {
    const item = existing.get(id);
    const time = new Date(expiresAt).toLocaleTimeString();
    const message =
      kind === "taken_over"
        ? `Another holder claimed ${key}.`
        : `This chat’s claim on ${key} ${kind === "expiring" ? "expires" : "expired"} at ${time}.`;
    if (!item) {
      const notice = text("li", message);
      notice.dataset.taskId = id;
      claimNoticeList.append(notice);
    } else if (item.textContent !== message) {
      item.textContent = message;
    }
    existing.delete(id);
  }
  for (const item of existing.values()) {
    item.remove();
  }
  return nextAt;
}

function updateClaimDisplays() {
  clearTimeout(claimExpiry);
  if (disposed || document.hidden) {
    return;
  }

  const now = Date.now();
  if (recentValue) {
    renderRecentAndHeld(recentValue, now);
  }
  if (detailClaim?.claim) {
    const { claim, article, marks } = detailClaim;
    const live = isLiveClaim(claim, now);
    article.querySelector<HTMLElement>("[data-expiry-label]")!.textContent = live
      ? "Expires"
      : "Expired";
    const mark = article.querySelector<HTMLElement>("[data-claim-mark]")!;
    mark.hidden = !live;
    let presentation: TaskViews["glyphs"]["claimHolder"]["thisSession"];
    if (claim.ownership === "chat") {
      presentation = marks.thisSession;
    } else if (claim.ownership === "other") {
      presentation = marks.otherHolder;
    } else {
      presentation = marks.unknownOwnership;
    }
    const words =
      claim.ownership === "unknown" && claim.holderName
        ? `${presentation.words} by ${claim.holderName}`
        : presentation.words;
    mark.textContent = live ? `${presentation.glyph} ${words}` : "";
  }

  let nextUpdate = claimClockRunning ? renderClaimNotices(now) : Infinity;
  const claims = [
    detailClaim?.claim,
    ...(recentValue?.references.map(({ task }) => task?.claim) ?? []),
    ...(recentValue?.held.map(({ claim }) => claim) ?? []),
  ];
  for (const claim of claims) {
    if (isLiveClaim(claim, now)) {
      nextUpdate = Math.min(nextUpdate, claim.expiresAt);
    }
  }
  if (Number.isFinite(nextUpdate)) {
    claimExpiry = setTimeout(updateClaimDisplays, Math.max(0, nextUpdate - Date.now()));
  }
}

async function refreshRecent() {
  if (revealView || !connected || disposed || document.hidden) {
    return;
  }

  if (recentLoading) {
    recentPending = true;
    return;
  }

  recentLoading = true;
  const version = recentVersion;
  const requestedDetail = detailClaim;
  const watchedTaskIds = claimNotices.taskIds();
  if (requestedDetail && !watchedTaskIds.includes(requestedDetail.taskId)) {
    watchedTaskIds.push(requestedDetail.taskId);
  }
  try {
    const result = await app.callServerTool({
      name: "recent_tasks",
      arguments: { watchedTaskIds },
    });
    if (disposed || document.hidden || version !== recentVersion) {
      return;
    }

    if (result.isError || !result.structuredContent) {
      throw new Error("The native host could not read recent references.");
    }

    renderRecent(result.structuredContent as RecentRead, requestedDetail);
  } catch (error) {
    if (!disposed && !document.hidden && version === recentVersion) {
      renderRecent({
        kind: "error",
        store: "",
        references: [],
        held: [],
        incomplete: 0,
        atCapacity: false,
        error: String(error),
      });
    }
  } finally {
    recentLoading = false;
    if (recentPending) {
      recentPending = false;
      void refreshRecent();
    }
  }
}

function stopPolling() {
  recentVersion++;
  claimClockRunning = false;
  clearInterval(polling);
  clearTimeout(claimExpiry);
  polling = undefined;
}

function startPolling() {
  if (revealView || !connected || disposed || document.hidden) {
    return;
  }
  stopPolling();
  updateClaimDisplays();
  void refreshRecent();
  polling = setInterval(() => {
    void refreshRecent();
  }, RECENT_POLL_MS);
}

function text<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  content: string,
  className?: string,
) {
  const node = document.createElement(tag);
  node.textContent = content;
  if (className) {
    node.className = className;
  }
  return node;
}

function section(title: string | undefined, nodes: Array<HTMLElement>) {
  const block = text("section", "", "flex min-w-0 flex-col gap-2");
  if (title !== undefined) {
    block.append(text("h2", title, "text-xs font-semibold"));
  }
  block.append(...nodes);
  return block;
}

function scopeArguments() {
  return revealView && revealRequest && "scope" in revealRequest
    ? { expectedScope: revealRequest.scope }
    : {};
}

async function moveTask(key: string, column: string, expectedColumn: string) {
  if (moving || saving || disposed) {
    return;
  }
  if (draft) {
    leaveDraft(() => void moveTask(key, column, expectedColumn));
    return;
  }

  moving = true;
  for (const control of detail.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(
    ".move-controls button, .move-controls select",
  )) {
    control.disabled = true;
  }
  status.textContent = `Moving ${key} to ${column}…`;
  let message: string;
  try {
    const response = await app.callServerTool({
      name: "move_task",
      arguments: { key, column, ...scopeArguments(), ...(revealView ? { expectedColumn } : {}) },
    });
    if (response.isError || !response.structuredContent) {
      throw new Error(
        "The host did not confirm the move. Check the current task before trying again.",
      );
    }

    const result = response.structuredContent as TaskActionRead;
    if (result.kind !== "ready") {
      message = result.error ?? `Could not move ${key}.`;
    } else if (result.changed) {
      message = `Moved ${key} to ${column}.`;
    } else {
      message = `${key} is already in ${column}.`;
    }
  } catch (error) {
    message = String(error);
  } finally {
    moving = false;
  }

  if (!disposed) {
    const selectedAfterMove = selected;
    await openTask(selectedAfterMove);
    if (!disposed && selected === selectedAfterMove) {
      status.textContent = message;
      if (selected === key && document.hasFocus() && document.activeElement === document.body) {
        const heading = detail.querySelector<HTMLElement>("h1");
        if (heading) {
          heading.tabIndex = -1;
          heading.focus();
        }
      }
    }
  }
  void refreshRecent();
}

function renderMove(task: PresentedTaskDetail, container: HTMLElement) {
  if (task.status === "Archived") {
    container.remove();
    return;
  }

  const version = selectionVersion;
  const form = template<HTMLFormElement>("move-template");
  const destination = form.querySelector<HTMLSelectElement>("select")!;
  destination.setAttribute("aria-label", `Destination for ${task.key}`);
  const button = form.querySelector<HTMLButtonElement>("button")!;
  const feedback = form.querySelector<HTMLElement>("[data-feedback]")!;
  container.append(form);

  function updateDestination() {
    button.textContent = `Move to ${destination.value}`;
    button.disabled = moving || destination.value === task.column;
  }
  destination.addEventListener("change", updateDestination);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!button.disabled) {
      void moveTask(task.key, destination.value, task.column);
    }
  });

  void (async () => {
    try {
      const response = await app.callServerTool({
        name: "task_columns",
        arguments: { key: task.key, ...scopeArguments() },
      });
      if (disposed || version !== selectionVersion || !form.isConnected) {
        return;
      }
      if (response.isError || !response.structuredContent) {
        throw new Error("Could not load destination columns. Refresh to try again.");
      }
      const result = response.structuredContent as TaskColumnsRead;
      if (result.kind !== "ready" || !result.columns?.length) {
        throw new Error(result.error ?? "No destination columns are available.");
      }
      for (const column of result.columns) {
        const option = document.createElement("option");
        option.value = column.name;
        option.textContent = column.name;
        destination.append(option);
      }
      // Older CLIs return no category, so their panels start on the current column.
      destination.value =
        result.columns.find((column) => column.category === "done")?.name ?? task.column;
      destination.disabled = moving;
      feedback.textContent = `Move ${task.key} within its project.`;
      updateDestination();
    } catch (error) {
      if (!disposed && version === selectionVersion && form.isConnected) {
        feedback.textContent = String(error);
      }
    }
  })();
}

function renderTaskContents(
  article: HTMLElement,
  task: NonNullable<TaskRead["task"]>,
  fetchedAt: string,
  claim: InspectorClaim | null,
  views: TaskViews,
) {
  article.querySelector<HTMLElement>("[data-task-key]")!.textContent = task.key;
  article.querySelector<HTMLElement>("h1")!.textContent = task.title;
  article.querySelector<HTMLElement>("[data-column]")!.textContent = task.column;
  const status = article.querySelector<HTMLElement>("[data-status]")!;
  status.textContent = task.status === "Archived" ? task.status : "";
  const priority = article.querySelector<HTMLElement>("[data-priority]")!;
  priority.textContent = priorityWord(task.priority, views);
  priority.dataset.fullText = priority.textContent;
  priority.dataset.shortText = priorityWord(task.priority, views, true);
  const due = article.querySelector<HTMLTimeElement>("[data-due]")!;
  if (task.due_at !== null) {
    renderTime(due, task.due_at);
  }
  const labels = article.querySelector<HTMLElement>("[data-labels]")!;
  labels.textContent = task.labels.length ? `Labels: ${task.labels.join(", ")}` : "";
  article.querySelector<HTMLElement>("[data-read-time]")!.textContent =
    `Read at ${new Date(fetchedAt).toLocaleTimeString()}`;
  const taskSection = views.taskDetail.sections.find(({ id }) => id === "task");
  const omittedRoles = {
    status: task.status !== "Archived",
    due: task.due_at === null,
    labels: task.labels.length === 0,
  };
  for (const element of article.querySelectorAll<HTMLElement>("[data-role]")) {
    const role = element.dataset.role!;
    const item = taskSection?.items?.find((item) => item.role === role);
    element.dataset.itemRank = String(item?.rank ?? Infinity);
    element.dataset.omitted = String(
      item === undefined || omittedRoles[role as keyof typeof omittedRoles] === true,
    );
    if (role === "claimSession") {
      element.querySelector("dt")!.textContent = item?.label ?? "";
    }
  }
  renderTaskSections(article, task, views);
  renderTaskClaim(article, task.id, claim, views.glyphs.claimHolder);
  updateTaskLayout(article);
  updateClaimDisplays();
}

function renderTime(time: HTMLTimeElement, timestamp: number) {
  const date = new Date(timestamp);
  time.dateTime = date.toISOString();
  time.textContent = date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
}

function renderTaskClaim(
  article: HTMLElement,
  taskId: string,
  claim: InspectorClaim | null,
  marks: TaskViews["glyphs"]["claimHolder"],
) {
  detailClaim = { taskId, article, claim, marks };
  article.querySelector<HTMLElement>("[data-claim]")!.hidden = !claim;
  const sessionRow = article.querySelector<HTMLElement>('[data-role="claimSession"]')!;
  const identity = sessionRow.querySelector<HTMLElement>("[data-claim-session-id]")!;
  const feedback = sessionRow.querySelector<HTMLElement>("[data-rex-status]")!;
  const session = claimSessionId(claim);
  if (identity.textContent !== (session ?? "")) {
    identity.textContent = session ?? "";
    feedback.textContent = "";
  }
  sessionRow.dataset.omitted = String(!session || !sessionRow.querySelector("dt")!.textContent);
  sessionRow.querySelector<HTMLFormElement>("[data-rex-open]")!.hidden =
    revealView || !session || claim?.ownership !== "other" || rexSessions.length === 0;
  if (claim) {
    article.querySelector<HTMLElement>("[data-claim-holder]")!.textContent = claim.holder;
    const claimTimes = [
      ["start", claim.claimedAt],
      ["expiry", claim.expiresAt],
    ] as const;
    for (const [dataName, timestamp] of claimTimes) {
      const time = article.querySelector<HTMLTimeElement>(`[data-claim-${dataName}]`)!;
      renderTime(time, timestamp);
    }
  }
}

function bindRexAction(article: HTMLElement, key: string) {
  const form = article.querySelector<HTMLFormElement>("[data-rex-open]")!;
  const destination = form.querySelector<HTMLSelectElement>("select")!;
  const button = form.querySelector<HTMLButtonElement>("button")!;
  const feedback = article.querySelector<HTMLElement>("[data-rex-status]")!;
  destination.hidden = rexSessions.length < 2;
  if (!destination.hidden) {
    destination.add(new Option("Choose a Rex session", ""));
  }
  for (const { id, label } of rexSessions) {
    const duplicate = rexSessions.some((session) => session.id !== id && session.label === label);
    destination.add(new Option(duplicate ? `${label} (${id})` : label || id, id));
  }
  button.disabled = destination.value === "";
  destination.addEventListener("change", () => {
    button.disabled = destination.value === "";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const claim = detailClaim?.article === article ? detailClaim.claim : null;
    const session = claimSessionId(claim);
    if (disposed || form.hidden || button.disabled || !session || claim?.ownership !== "other") {
      return;
    }
    button.disabled = true;
    destination.disabled = true;
    feedback.textContent = "Opening session in Rex…";
    let message: string;
    try {
      const response = await app.callServerTool({
        name: "open_claim_session",
        arguments: { key, session, destination: destination.value },
      });
      const result = response.structuredContent as RexResumeResult | undefined;
      message =
        !response.isError && result
          ? result.message
          : "Rex did not confirm that the session opened.";
    } catch {
      message = "Rex did not confirm that the session opened.";
    } finally {
      destination.disabled = false;
      button.disabled = destination.value === "";
    }
    if (
      !disposed &&
      detailClaim?.article === article &&
      claimSessionId(detailClaim.claim) === session
    ) {
      feedback.textContent = message;
    }
  });
}

function renderEdit(task: PresentedTaskDetail, article: HTMLElement) {
  const container = article.querySelector<HTMLElement>("[data-edit]")!;
  const editButton = container.querySelector<HTMLButtonElement>("[data-start-edit]")!;
  editButton.disabled = moving;
  editButton.addEventListener("click", () => {
    if (draft || moving || saving) {
      return;
    }
    userNavigated = true;
    const form = template<HTMLFormElement>("edit-template");
    const title = form.elements.namedItem("title") as HTMLInputElement;
    const description = form.elements.namedItem("description") as HTMLTextAreaElement;
    const priority = form.elements.namedItem("priority") as HTMLSelectElement;
    const save = form.querySelector<HTMLButtonElement>("[type=submit]")!;
    const feedback = form.querySelector<HTMLElement>("[data-edit-feedback]")!;
    const priorityFeedback = form.querySelector<HTMLElement>("[data-priority-feedback]")!;
    const retryPriorities = form.querySelector<HTMLButtonElement>("[data-retry-priorities]")!;
    const reviewButton = form.querySelector<HTMLButtonElement>("[data-review-conflicts]")!;
    const review = form.querySelector<HTMLElement>("[data-conflict-review]")!;
    const conflictFields = form.querySelector<HTMLElement>("[data-conflict-fields]")!;
    const applyChoices = form.querySelector<HTMLButtonElement>("[data-apply-conflicts]")!;
    let base = editValues(task);
    let conflict: { fields: Array<EditField>; saved?: EditValues } | undefined;
    let readingConflict = false;
    let prioritiesReady = false;
    let prioritiesLoading = false;
    title.value = task.title;
    description.value = task.description ?? "";
    priority.add(new Option(task.priority ?? "None", task.priority ?? ""));
    priority.value = task.priority ?? "";

    function values(): EditValues {
      return {
        title: title.value,
        description: description.value,
        priority: prioritiesReady ? priority.value || null : base.priority,
      };
    }

    function changes(): TaskEdits {
      return changedEdits(base, values());
    }

    function choices(): ConflictChoices {
      const result: ConflictChoices = {};
      for (const field of conflict?.fields ?? []) {
        const checked = conflictFields.querySelector<HTMLInputElement>(
          `input[name=conflict-${field}]:checked`,
        );
        if (checked?.value === "draft" || checked?.value === "saved") {
          result[field] = checked.value;
        }
      }
      return result;
    }

    function displayValue(value: string | null) {
      if (value === null) {
        return "None";
      }
      return value === "" ? "(empty)" : value;
    }

    draft = { form, changes };
    const updateSave = () => {
      save.disabled =
        saving || readingConflict || conflict !== undefined || Object.keys(changes()).length === 0;
      priority.disabled = saving || !prioritiesReady;
      retryPriorities.disabled = saving || prioritiesLoading;
      reviewButton.disabled = saving || readingConflict;
      const selectedChoices = choices();
      applyChoices.disabled =
        saving || !conflict?.saved || conflict.fields.some((field) => !selectedChoices[field]);
      const current = values();
      for (const node of conflictFields.querySelectorAll<HTMLElement>("[data-draft-value]")) {
        node.textContent = displayValue(current[node.dataset.field as EditField]);
      }
    };

    function keepConflict(fields: Array<string>, fresh?: PresentedTaskDetail) {
      conflict = {
        fields: EDIT_FIELDS.filter((field) => fields.includes(field)),
        saved: fresh ? editValues(fresh) : undefined,
      };
      review.hidden = true;
      conflictFields.replaceChildren();
      reviewButton.hidden = false;
    }

    reviewButton.addEventListener("click", async () => {
      if (!conflict || readingConflict || saving) {
        return;
      }

      if (!conflict.saved) {
        readingConflict = true;
        updateSave();
        try {
          const response = await app.callServerTool({
            name: "inspect_task",
            arguments: { key: task.key, history: historyRequested, ...scopeArguments() },
          });
          const fresh = response.structuredContent as InspectorRead | undefined;

          if (
            response.isError ||
            fresh?.kind !== "ready" ||
            fresh.task?.key !== task.key ||
            !fresh.fetchedAt ||
            !fresh.views
          ) {
            throw new Error(fresh?.error ?? "Could not read the current task.");
          }

          if (disposed || draft?.form !== form) {
            return;
          }

          conflict.saved = editValues(fresh.task);
          renderTaskContents(article, fresh.task, fresh.fetchedAt, fresh.claim, fresh.views);
          form.querySelector<HTMLElement>("[data-save-error-message]")!.textContent =
            "Current values read. Your draft is kept. Choose which values to keep, then apply your choices.";
        } catch (error) {
          if (!disposed && draft?.form === form) {
            form.querySelector<HTMLElement>("[data-save-error-message]")!.textContent =
              `${String(error)} Your draft is kept. Select Review conflicts to retry the read.`;
          }
          return;
        } finally {
          readingConflict = false;
          if (!disposed && draft?.form === form) {
            updateSave();
          }
        }
      }

      if (disposed || draft?.form !== form) {
        return;
      }

      conflictFields.replaceChildren();
      for (const field of conflict.fields) {
        const block = template<HTMLFieldSetElement>("conflict-field-template");
        block.querySelector("legend")!.textContent = field.charAt(0).toUpperCase() + field.slice(1);
        block.querySelector<HTMLElement>("[data-saved-value]")!.textContent = displayValue(
          conflict.saved![field],
        );
        block.querySelector<HTMLElement>("[data-draft-value]")!.dataset.field = field;
        for (const radio of block.querySelectorAll<HTMLInputElement>("input")) {
          radio.name = `conflict-${field}`;
        }
        conflictFields.append(block);
      }

      review.hidden = false;
      reviewButton.hidden = true;
      updateSave();
      review.querySelector<HTMLElement>("h2")!.focus();
    });

    form.querySelector("[data-close-conflicts]")!.addEventListener("click", () => {
      review.hidden = true;
      reviewButton.hidden = false;
      reviewButton.focus();
    });

    applyChoices.addEventListener("click", () => {
      if (applyChoices.disabled || !conflict?.saved) {
        return;
      }

      const resolved = applyConflictChoices(base, values(), conflict.saved, choices());
      base = resolved.base;
      title.value = resolved.values.title;
      description.value = resolved.values.description;

      if (
        ![...priority.options].some((option) => option.value === (resolved.values.priority ?? ""))
      ) {
        priority.add(
          new Option(resolved.values.priority ?? "None", resolved.values.priority ?? ""),
        );
      }

      priority.value = resolved.values.priority ?? "";
      conflict = undefined;
      conflictFields.replaceChildren();
      review.hidden = true;
      reviewButton.hidden = true;
      form.querySelector<HTMLElement>("[data-save-error]")!.hidden = true;
      feedback.textContent = Object.keys(changes()).length
        ? "Conflict choices applied. Review your draft, then Save."
        : "Saved values adopted. No draft changes to save.";
      updateSave();
      title.focus();
    });

    async function loadPriorities() {
      if (prioritiesLoading || saving) {
        return;
      }

      prioritiesLoading = true;
      priorityFeedback.textContent = "Loading priorities…";
      updateSave();

      try {
        const response = await app.callServerTool({
          name: "task_edit_options",
          arguments: scopeArguments(),
        });
        if (disposed || draft?.form !== form) {
          return;
        }

        const result = response.structuredContent as TaskEditOptionsRead | undefined;
        if (response.isError || result?.kind !== "ready" || !result.priorities) {
          throw new Error(result?.error ?? "Could not read task priority choices.");
        }

        priority.replaceChildren(new Option("None", ""));
        for (const value of result.priorities) {
          priority.add(new Option(value.charAt(0).toUpperCase() + value.slice(1), value));
        }

        if (base.priority !== null && !result.priorities.includes(base.priority)) {
          priority.add(new Option(base.priority, base.priority));
        }

        priority.value = base.priority ?? "";
        prioritiesReady = true;
        priorityFeedback.textContent = "";
        retryPriorities.hidden = true;
      } catch (error) {
        if (!disposed && draft?.form === form) {
          priorityFeedback.textContent = `${String(error)} Priority is kept unchanged.`;
          retryPriorities.hidden = false;
        }
      } finally {
        prioritiesLoading = false;
        if (!disposed && draft?.form === form) {
          updateSave();
        }
      }
    }

    retryPriorities.addEventListener("click", () => void loadPriorities());
    form.addEventListener("input", updateSave);
    form.addEventListener("change", updateSave);
    form.querySelector("[data-cancel-edit]")!.addEventListener("click", () => {
      leaveDraft(() => {
        const initiatingControl = document.activeElement;
        void openTask(task.key).then(() => {
          const focusStayedOnCancel =
            document.activeElement === initiatingControl ||
            document.activeElement === document.body;
          if (!disposed && selected === task.key && document.hasFocus() && focusStayedOnCancel) {
            detail.querySelector<HTMLButtonElement>("[data-start-edit]")?.focus();
          }
        });
      });
    });

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!save.disabled) {
        void saveEdits(task.key, base, form, changes(), feedback, updateSave, keepConflict);
      }
    });

    container.replaceChildren(form);
    const moveContainer = article.querySelector<HTMLElement>("[data-move]");
    if (moveContainer) {
      moveContainer.hidden = true;
    }
    updateSave();
    title.focus();

    void loadPriorities();
  });
}

async function saveEdits(
  key: string,
  base: EditValues,
  form: HTMLFormElement,
  edits: TaskEdits,
  feedback: HTMLElement,
  updateSave: () => void,
  keepConflict: (fields: Array<string>, fresh?: PresentedTaskDetail) => void,
) {
  if (saving || disposed) {
    return;
  }
  saving = true;
  const saveError = form.querySelector<HTMLElement>("[data-save-error]")!;
  saveError.hidden = true;
  afterDiscard = undefined;
  discardPrompt.hidden = true;

  for (const control of form.querySelectorAll<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement
  >("input, textarea, select, button")) {
    control.disabled = true;
  }

  feedback.textContent = `Saving ${key}…`;
  let confirmed = false;
  let uncertain = false;
  let conflicted = false;
  let changedFields: Array<string> = [];
  let currentTask: PresentedTaskDetail | undefined;
  let readFailed = false;
  let message = "";

  try {
    const expected: TaskEdits = {
      title: edits.title === undefined ? undefined : base.title,
      description: edits.description === undefined ? undefined : base.description,
      priority: edits.priority === undefined ? undefined : base.priority,
    };
    const response = await app.callServerTool({
      name: "edit_task",
      arguments: { key, ...edits, expected, ...scopeArguments() },
    });
    if (response.isError || !response.structuredContent) {
      throw new Error("The host did not confirm the save.");
    }
    const result = response.structuredContent as TaskActionRead;
    confirmed = result.kind === "ready";
    uncertain = !confirmed && result.uncertain === true;
    conflicted = !confirmed && (result.changedFields?.length ?? 0) > 0;
    changedFields = result.changedFields ?? [];
    if (confirmed) {
      message = result.changed ? `Saved ${key}.` : `No stored changes for ${key}.`;
    } else if (conflicted) {
      message = `Saved values changed for: ${changedFields.join(", ")}. Your draft is kept.`;
    } else {
      message = result.error ?? `Could not save ${key}.`;
    }
  } catch (error) {
    uncertain = true;
    message = String(error);
  }

  try {
    if (confirmed || uncertain || conflicted) {
      const response = await app.callServerTool({
        name: "inspect_task",
        arguments: { key, history: historyRequested, ...scopeArguments() },
      });
      const fresh = response.structuredContent as InspectorRead | undefined;
      if (
        response.isError ||
        fresh?.kind !== "ready" ||
        fresh.task?.key !== key ||
        !fresh.fetchedAt ||
        !fresh.views
      ) {
        throw new Error(fresh?.error ?? "Could not read the current task.");
      }
      if (!disposed) {
        if (confirmed) {
          draft = undefined;
          render(fresh);
          status.textContent = message;
          if (document.hasFocus() && document.activeElement === document.body) {
            detail.querySelector<HTMLButtonElement>("[data-start-edit]")?.focus();
          }
        } else {
          currentTask = fresh.task;
          renderTaskContents(
            form.closest("article")!,
            fresh.task,
            fresh.fetchedAt,
            fresh.claim,
            fresh.views,
          );
          message += conflicted
            ? " Review conflicts to choose which values to keep before saving again."
            : " Current task read. Review it before explicitly retrying Save. Your draft is kept.";
        }
      }
    }
  } catch (error) {
    readFailed = true;
    message += ` ${String(error)} Your draft is kept.`;
    message += conflicted
      ? " Select Review conflicts to retry the read."
      : " Refresh or retry Save explicitly.";
  } finally {
    saving = false;
    if (!disposed && form.isConnected) {
      if (conflicted) {
        keepConflict(changedFields, currentTask);
      }
      if (!confirmed || readFailed) {
        feedback.textContent = "";
        let heading = "Save failed";
        if (conflicted) {
          heading = "Save refused";
        } else if (confirmed) {
          heading = "Saved, but refresh failed";
        } else if (uncertain) {
          heading = "Save not confirmed";
        }
        saveError.querySelector<HTMLElement>("[data-save-error-heading]")!.textContent = heading;
        saveError.querySelector<HTMLElement>("[data-save-error-message]")!.textContent = message;
        saveError.hidden = false;
      } else {
        feedback.textContent = message;
      }
      for (const control of form.querySelectorAll<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement
      >("input, textarea, select, button")) {
        control.disabled = false;
      }
      updateSave();
      if (!saveError.hidden && document.hasFocus()) {
        saveError.focus();
      }
    }
  }

  void refreshRecent();
}

function sectionContents(
  view: ViewSection,
  task: NonNullable<TaskRead["task"]>,
  views: TaskViews,
): Array<HTMLElement> {
  switch (view.id) {
    case "description": {
      if (task.description === null) {
        return [];
      }
      const description = template<HTMLElement>("task-description-template");
      description.textContent = task.description;
      if (view.short === "firstParagraph") {
        description.dataset.fullText = task.description;
        description.dataset.shortText = firstParagraph(task.description);
      }
      return [description];
    }
    case "relations":
      return task.relations.map((relation) => {
        const button = template<HTMLButtonElement>("relation-template");
        button.querySelector<HTMLElement>("[data-key]")!.textContent = relation.task.key;
        const title = button.querySelector<HTMLElement>("[data-title]")!;
        const meta = button.querySelector<HTMLElement>("[data-meta]")!;
        title.textContent = relation.task.title;
        meta.textContent = `${relationWord(relation, views)} · ${relation.task.status === "Archived" ? "Archived" : relation.task.column}`;
        if (view.short === "keys") {
          title.dataset.fullOnly = "";
          meta.dataset.fullOnly = "";
        }
        button.addEventListener(
          "click",
          () => void openTask(relation.task.key, { focusHeading: true, remember: true }),
        );
        return button;
      });
    case "comments": {
      const count = task.comments.length;
      if (count === 0) {
        return [];
      }
      const comments = task.comments.map((comment, index) => {
        const block = text("div", "", "flex min-w-0 flex-col gap-2");
        block.append(
          template<HTMLElement>("separator-template"),
          text("p", comment.key, "text-xs font-medium wrap-anywhere"),
          text("div", comment.text, "whitespace-pre-wrap wrap-anywhere"),
        );
        if (view.short === "countAndLatest" && index < count - 1) {
          block.dataset.fullOnly = "";
        }
        return block;
      });
      if (view.short === "countAndLatest") {
        const summary = text("p", `${count} ${count === 1 ? "comment" : "comments"}`);
        summary.dataset.shortOnly = "";
        comments.unshift(summary);
      }
      return comments;
    }
    case "history":
      return (task.activity ?? []).map((activity) => {
        const item = text("p", "", "flex flex-wrap items-baseline gap-x-2 wrap-anywhere");
        const time = text("time", "", "text-xs text-muted-foreground");
        renderTime(time, activity.created_at);
        item.append(
          time,
          text(
            "span",
            `${activity.entity_type} ${activity.action.replaceAll("_", " ")} · ${activity.actor_name ?? activity.actor_kind}`,
          ),
        );
        return item;
      });
    case "times": {
      const times = text("dl", "", "flex flex-wrap gap-x-5 gap-y-2 text-xs");
      for (const item of view.items ?? []) {
        let timestamp: number | undefined;
        if (item.role === "createdAt") {
          timestamp = task.created_at;
        } else if (item.role === "updatedAt") {
          timestamp = task.updated_at;
        }
        if (timestamp === undefined) {
          continue;
        }
        const entry = text("div", "");
        entry.dataset.itemRank = String(item.rank);
        const time = text("time", "");
        const value = text("dd", "");
        renderTime(time, timestamp);
        value.append(time);
        entry.append(text("dt", item.label ?? "", "text-muted-foreground"), value);
        times.append(entry);
      }
      return times.childElementCount ? [times] : [];
    }
    default:
      return [];
  }
}

function renderTaskSections(
  article: HTMLElement,
  task: NonNullable<TaskRead["task"]>,
  views: TaskViews,
) {
  const sections = article.querySelector<HTMLElement>("[data-sections]")!;
  const header = article.querySelector<HTMLElement>("[data-task-header]")!;
  for (const previous of sections.querySelectorAll("[data-view-section]:not([data-task-header])")) {
    previous.remove();
  }

  let position = 0;
  for (const view of views.taskDetail.sections) {
    const nodes = view.id === "task" ? [] : sectionContents(view, task, views);
    if (view.id !== "task" && nodes.length === 0) {
      continue;
    }
    const block = view.id === "task" ? header : section(view.heading, nodes);
    block.dataset.viewSection = view.id;
    block.dataset.sectionRank = String(view.rank);
    if (sections.children[position] !== block) {
      sections.insertBefore(block, sections.children[position] ?? null);
    }
    position++;
  }
}

function updateTaskLayout(article: HTMLElement) {
  const expanded = article.dataset.expanded === "true";
  const width = document.documentElement.clientWidth;
  const layout = taskDetailLayout(width, expanded);
  const expand = article.querySelector<HTMLButtonElement>("[data-expand]")!;
  expand.hidden = !taskDetailLayout(width, false).compact;
  expand.setAttribute("aria-expanded", String(expanded));
  expand.textContent = expanded ? "Use compact view" : "Show full details";
  for (const section of article.querySelectorAll<HTMLElement>("[data-section-rank]")) {
    section.hidden = Number(section.dataset.sectionRank) > layout.sectionRank;
  }
  for (const item of article.querySelectorAll<HTMLElement>("[data-item-rank]")) {
    item.hidden =
      item.dataset.omitted === "true" || Number(item.dataset.itemRank) > layout.itemRank;
  }
  for (const item of article.querySelectorAll<HTMLElement>("[data-short-text]")) {
    item.textContent = (layout.compact ? item.dataset.shortText : item.dataset.fullText) ?? "";
  }
  for (const item of article.querySelectorAll<HTMLElement>("[data-full-only], [data-short-only]")) {
    item.hidden = layout.compact
      ? item.hasAttribute("data-full-only")
      : item.hasAttribute("data-short-only");
  }
}

function renderTask(
  task: NonNullable<TaskRead["task"]>,
  fetchedAt: string,
  claim: InspectorClaim | null,
  views: TaskViews,
) {
  const article = template<HTMLElement>("task-template");
  detail.replaceChildren(article);
  if (historyRequested) {
    article.dataset.expanded = "true";
  }
  const history = article.querySelector<HTMLButtonElement>("[data-history]")!;
  const historyView = views.taskDetail.sections.find(
    ({ id, onRequest }) => id === "history" && onRequest,
  );
  history.hidden = historyView === undefined;
  if (historyView?.heading) {
    history.textContent = `${historyRequested ? "Hide" : "Show"} ${historyView.heading.toLocaleLowerCase()}`;
  }
  history.addEventListener(
    "click",
    () => void openTask(task.key, { history: !historyRequested, focusHeading: true }),
  );
  article.querySelector("[data-expand]")!.addEventListener("click", () => {
    article.dataset.expanded = String(article.dataset.expanded !== "true");
    updateTaskLayout(article);
  });
  renderTaskContents(article, task, fetchedAt, claim, views);
  if (!revealView) {
    bindRexAction(article, task.key);
  }
  renderMove(task, article.querySelector<HTMLElement>("[data-move]")!);
  renderEdit(task, article);
}

function renderState(heading: string, message: string, action?: "lookup" | "retry") {
  const block = template<HTMLElement>("state-template");
  block.querySelector<HTMLElement>("h1")!.textContent = heading;
  block.querySelector<HTMLElement>("[data-message]")!.textContent = message;
  const retry = block.querySelector<HTMLButtonElement>("[data-retry]")!;
  retry.hidden = action === undefined || (revealView && action === "lookup");
  retry.textContent = action === "lookup" ? "Enter a task key" : "Try again";
  retry.addEventListener("click", () => {
    if (action === "lookup") {
      keyInput.focus();
    } else {
      void openTask(selected, { focusHeading: true });
    }
  });
  detail.replaceChildren(block);
  detailClaim = undefined;
  updateClaimDisplays();
}

function render(value: InspectorRead) {
  store.textContent = `Store: ${value.store}`;
  status.textContent = "";
  selectionStatus.textContent = value.selection.warning ?? "";
  rexSessions = value.rexSessions ?? rexSessions;

  if (value.kind === "ready" && value.task && value.fetchedAt && value.views) {
    selected = value.task.key;
    renderTask(value.task, value.fetchedAt, value.claim, value.views);
    status.textContent = `Opened ${selected}.`;
  } else if (value.kind === "idle") {
    renderState("No task selected", "Enter a task key or choose one from the lists.", "lookup");
  } else {
    let heading: string;
    if (value.kind === "missing") {
      heading = `${value.key} is not in this store`;
    } else if (value.kind === "invalid") {
      heading = "Enter a task key";
    } else {
      heading = `Could not open ${value.key ?? "task"}`;
    }
    renderState(
      heading,
      value.error ?? "Task read failed.",
      value.kind === "invalid" ? "lookup" : "retry",
    );
    status.textContent =
      value.kind === "missing" ? `${value.key} is missing from this store.` : "Task read failed.";
  }
  keyInput.setAttribute("aria-invalid", String(value.kind === "invalid"));
  detail.setAttribute("aria-busy", "false");
  markSelection();
}

function rememberTask(value: InspectorRead) {
  const scope = value.selection.scope;
  const key = value.key;
  if (scope === null || key === undefined || (value.kind !== "ready" && value.kind !== "missing")) {
    return;
  }

  const version = ++selectionIntentVersion;
  selectionSave = selectionSave.then(async () => {
    if (disposed || version !== selectionIntentVersion) {
      return;
    }

    let warning: string;
    try {
      const response = await app.callServerTool({
        name: "remember_selection",
        arguments: { key, expectedScope: scope },
      });
      if (response.isError || !response.structuredContent) {
        throw new Error("Selection save was not confirmed.");
      }

      const result = response.structuredContent as SelectionSave;
      warning = result.saved ? "" : (result.warning ?? "Selection could not be remembered.");
    } catch {
      warning = "Selection could not be remembered. Task inspection is still available.";
    }

    if (!disposed && version === selectionIntentVersion && selected === key) {
      selectionStatus.textContent = warning;
    }
  });
}

async function openTask(
  rawKey?: string,
  options: {
    focusHeading?: boolean;
    automatic?: boolean;
    remember?: boolean;
    history?: boolean;
  } = {},
) {
  const expectedScope = revealRequest && "scope" in revealRequest ? revealRequest.scope : undefined;
  if (!connected || (revealView && (!rawKey || expectedScope === undefined))) {
    return;
  }
  if (saving || disposed) {
    return;
  }
  if (draft) {
    leaveDraft(() => void openTask(rawKey, options));
    return;
  }
  if (!options.automatic) {
    userNavigated = true;
  }

  const key = rawKey?.trim().toUpperCase();
  historyRequested = options.history ?? (key === selected && historyRequested);
  selected = key;
  markSelection();
  if (key !== undefined) {
    keyInput.value = key;
  }
  const lookupValue = keyInput.value;

  const version = ++selectionVersion;
  const initiatingControl = document.activeElement;
  refresh.disabled = true;
  detail.setAttribute("aria-busy", "true");
  status.textContent = key ? `Loading ${key}…` : "Reading selected store…";
  renderState(key ? `Loading ${key}…` : "Loading…", "Reading from the selected store.");
  try {
    let inspectArguments: Record<string, string | boolean | undefined> = {};
    if (revealView) {
      inspectArguments = { key, history: historyRequested, expectedScope };
    } else if (key !== undefined) {
      inspectArguments = { key, history: historyRequested, checkRex: !options.automatic };
    }
    const result = await app.callServerTool({
      name: "inspect_task",
      arguments: inspectArguments,
    });

    if (disposed || version !== selectionVersion) {
      return;
    }

    if (result.isError || !result.structuredContent) {
      throw new Error("The native host could not read this task.");
    }

    const value = result.structuredContent as InspectorRead;
    selected = value.task?.key ?? value.key;
    if (selected !== undefined && keyInput.value === lookupValue) {
      keyInput.value = selected;
    }

    render(value);

    if (!revealView && options.remember) {
      rememberTask(value);
    }
  } catch (error) {
    if (!disposed && version === selectionVersion) {
      renderState(key ? `Could not open ${key}` : "Task read failed", String(error), "retry");
      status.textContent = "Task read failed.";
    }
  } finally {
    if (!disposed && version === selectionVersion) {
      refresh.disabled = false;
      detail.setAttribute("aria-busy", "false");
      const focusStayedOnNavigation =
        document.hasFocus() &&
        (document.activeElement === initiatingControl || document.activeElement === document.body);
      if (options.focusHeading && focusStayedOnNavigation) {
        detail.querySelector<HTMLElement>("h1")?.focus();
      }
    }
  }
}

async function showRevealRequest() {
  if (!connected || disposed || !revealRequest) {
    return;
  }
  if ("error" in revealRequest) {
    status.textContent = "";
    detail.setAttribute("aria-busy", "false");
    renderState("Could not open task", revealRequest.error);
    return;
  }
  await openTask(revealRequest.key, { automatic: true });
}

// The thread opener's initial tool result must not overwrite an explicit lookup.
app.ontoolresult = (result) => {
  if (revealView) {
    if (disposed || revealRequest) {
      return;
    }
    const key = result.structuredContent?.key;
    const scope = result._meta?.revealScope;
    if (
      !result.isError &&
      result.structuredContent?.status === "requested" &&
      typeof key === "string" &&
      argvKeys([key])[0] === key &&
      typeof scope === "string" &&
      scope.length > 0
    ) {
      revealRequest = { key, scope };
    } else {
      const error = result.isError
        ? result.content?.find((item) => item.type === "text")?.text
        : undefined;
      revealRequest = { error: error ?? "The host did not provide a task request for this view." };
    }
    void showRevealRequest();
    return;
  }
  if (!disposed && !userNavigated && result.structuredContent) {
    selectionVersion++;
    const value = result.structuredContent as InspectorRead;

    selected = value.task?.key ?? value.key;
    render(value);
    if (keyInput.value === "" && selected !== undefined) {
      keyInput.value = selected;
    }
    refresh.disabled = !connected;
  }
};

function applyContext(context: ReturnType<typeof app.getHostContext>) {
  if (context?.theme) {
    applyDocumentTheme(context.theme);
  }
  if (context?.styles?.variables) {
    applyHostStyleVariables(context.styles.variables);
  }
}
app.onhostcontextchanged = applyContext;

referencesToggle.addEventListener("click", () => {
  referencesExpanded = !referencesExpanded;
  showReferences();
});

lookup.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!revealView) {
    void openTask(keyInput.value, { remember: true });
  }
});

refresh.addEventListener("click", () => {
  void openTask(selected);
  void refreshRecent();
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopPolling();
  } else if (revealView) {
    updateClaimDisplays();
  } else {
    startPolling();
  }
});

window.addEventListener("resize", () => {
  const article = detail.querySelector<HTMLElement>("article");
  if (article) {
    updateTaskLayout(article);
  }
});

app.onteardown = async () => {
  disposed = true;
  stopPolling();
  return {};
};

window.addEventListener("pagehide", () => {
  disposed = true;
  stopPolling();
});

try {
  await app.connect();
  applyContext(app.getHostContext());
  connected = true;
  if (revealView) {
    if (revealRequest) {
      await showRevealRequest();
    } else {
      status.textContent = "";
      detail.textContent = "Waiting for the task request…";
    }
  } else {
    lookup.querySelector<HTMLButtonElement>("button")!.disabled = false;
    await openTask(selected, { automatic: true });
    startPolling();
  }
} catch (error) {
  status.textContent = `Native bridge did not connect: ${String(error)}`;
  detail.setAttribute("aria-busy", "false");
  renderState(
    "Native connection unavailable",
    "Close and reopen this panel to connect again. Your tasks are read through the native host.",
  );
}
