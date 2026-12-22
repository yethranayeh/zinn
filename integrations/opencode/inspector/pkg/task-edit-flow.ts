import type { BoardWrite, BoardWriteResult } from "./board-write.ts";
import type { TaskEditValues } from "./task-edit.ts";
import type { DetailState, TaskDetail } from "./types.ts";
import type { EditPriorityChoice, Views } from "./views-parse.ts";

import { taskEditChanges } from "./task-edit.ts";
import { CLEAR_PRIORITY_LABEL, priorityWord } from "./views-parse.ts";

export const EDIT_MENU_TITLE = "title";
export const EDIT_MENU_DESCRIPTION = "description";
export const EDIT_MENU_PRIORITY = "priority";
export const EDIT_MENU_SAVE = "save";
export const EDIT_MENU_CANCEL = "cancel";
export const EDIT_STALE_REVIEW = "review";
export const EDIT_STALE_DISCARD = "discard";

export type TaskActionVisibility = { edit: boolean; board: boolean };

/** Which detail actions apply: every ready task can be edited; only active ones move or archive. */
export function detailActions(detail: TaskDetail | undefined): TaskActionVisibility {
  if (detail === undefined) {
    return { edit: false, board: false };
  }
  return {
    edit: true,
    board: detail.status !== "Archived" && detail.column !== "",
  };
}

export function canEditTask(detail: TaskDetail | undefined): boolean {
  return detailActions(detail).edit;
}

export function taskEditValues(detail: TaskDetail): TaskEditValues {
  return { title: detail.title, description: detail.description, priority: detail.priority };
}

export type EditSelectOption = {
  title: string;
  value: string;
  description?: string;
  disabled?: boolean;
};

export type EditSelectOptions = {
  title: string;
  placeholder?: string;
  options: ReadonlyArray<EditSelectOption>;
  current?: string;
};

export type EditPromptOptions = {
  title: string;
  description?: string;
  placeholder?: string;
  value?: string;
};

export type EditConfirmOptions = {
  title: string;
  message: string;
  label?: { confirm?: string; cancel?: string };
};

export type EditAlertOptions = { title: string; message: string };

export type EditToastOptions = {
  variant: "success";
  title: string;
  message: string;
};

export type TaskEditHost = {
  select: (options: EditSelectOptions) => Promise<string | undefined>;
  prompt: (options: EditPromptOptions) => Promise<string | undefined>;
  editDescription: (options: { key: string; value: string }) => Promise<string | undefined>;
  confirm: (options: EditConfirmOptions) => Promise<boolean | undefined>;
  alert: (options: EditAlertOptions) => Promise<void>;
  write: (write: BoardWrite) => Promise<BoardWriteResult>;
  refreshBoard: () => Promise<void>;
  readDetail: (key: string) => Promise<DetailState>;
  reopenDetail: () => void;
  toast: (options: EditToastOptions) => void;
  log: (message: string, extra?: Record<string, unknown>) => void;
};

/** The priority choice's CLI word, or the priority view's word for a value not in the choices. */
export function editPriorityLabel(
  choices: ReadonlyArray<EditPriorityChoice>,
  views: Views,
  priority: string | null,
): string {
  if (priority === null) {
    return CLEAR_PRIORITY_LABEL;
  }
  const choice =
    choices.find((entry) => !entry.clears && entry.value === priority) ??
    choices.find((entry) => entry.value === priority);
  return choice?.label ?? priorityWord(views, priority);
}

function descriptionSummary(description: string): string {
  if (description === "") {
    return "(empty)";
  }
  const lines = description.split("\n");
  return lines.length === 1 ? description : `${lines.length} lines`;
}

/** The edit menu's choices; Save is disabled when the draft equals the base. */
export function editMenuOptions(
  views: Views,
  base: TaskEditValues,
  draft: TaskEditValues,
): Array<EditSelectOption> {
  const changes = taskEditChanges(base, draft);
  const changed = changes === undefined ? [] : Object.keys(changes);
  return [
    { title: "Title", value: EDIT_MENU_TITLE, description: draft.title },
    {
      title: "Description",
      value: EDIT_MENU_DESCRIPTION,
      description: descriptionSummary(draft.description),
    },
    {
      title: "Priority",
      value: EDIT_MENU_PRIORITY,
      description: editPriorityLabel(views.editPriorities, views, draft.priority),
    },
    {
      title: "Save",
      value: EDIT_MENU_SAVE,
      disabled: changes === undefined,
      description: changes === undefined ? "No changes" : `Changed: ${changed.join(", ")}`,
    },
    { title: "Cancel", value: EDIT_MENU_CANCEL },
  ];
}

function detailError(state: DetailState): string {
  if (state.kind === "ready") {
    return "";
  }
  if (state.kind === "loading") {
    return "task detail is still loading";
  }
  return state.error;
}

/** The current values beside the draft, for the person to compare after a stale refusal. */
export function formatTaskEditReview(
  key: string,
  base: TaskEditValues,
  draft: TaskEditValues,
  views: Views,
  baseFresh = true,
): string {
  const label = (priority: string | null) =>
    editPriorityLabel(views.editPriorities, views, priority);
  const draftLines = [
    `Draft for ${key}:`,
    `Title: ${draft.title}`,
    `Description: ${draft.description}`,
    `Priority: ${label(draft.priority)}`,
  ];
  if (!baseFresh) {
    return [`Could not re-read the current values for ${key}.`, "", ...draftLines].join("\n");
  }
  return [
    `Current values for ${key}:`,
    `Title: ${base.title}`,
    `Description: ${base.description}`,
    `Priority: ${label(base.priority)}`,
    "",
    ...draftLines,
  ].join("\n");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs one explicit edit session from the shown task: fields return to the menu,
 * Save sends only the changed fields against the captured base, and failures keep
 * the draft while refreshing the base before another Save is allowed.
 */
export async function runTaskEditFlow(options: {
  key: string;
  detail: TaskDetail;
  views: Views;
  host: TaskEditHost;
}): Promise<void> {
  const { key, views, host } = options;
  let base = taskEditValues(options.detail);
  let draft: TaskEditValues = { ...base };
  let needsFreshBase = false;
  let saving = false;

  host.log("detail edit opened", { key, status: options.detail.status });

  const refreshBoard = async (): Promise<void> => {
    try {
      await host.refreshBoard();
    } catch (error) {
      host.log("detail edit refresh failed", { key, error: errorMessage(error) });
    }
  };

  const refreshBase = async (): Promise<{ ok: true } | { ok: false; error: string }> => {
    await refreshBoard();
    let state: DetailState;
    try {
      state = await host.readDetail(key);
    } catch (caught) {
      needsFreshBase = true;
      const message = errorMessage(caught);
      host.log("detail edit reread failed", { key, error: message });
      return { ok: false, error: message };
    }
    if (state.kind !== "ready") {
      needsFreshBase = true;
      const error = detailError(state);
      host.log("detail edit reread failed", { key, kind: state.kind, error });
      return { ok: false, error };
    }
    base = taskEditValues(state.detail);
    needsFreshBase = false;
    host.log("detail edit base refreshed", { key, status: state.detail.status });
    return { ok: true };
  };

  const cancel = async (): Promise<boolean> => {
    const changes = taskEditChanges(base, draft);
    if (changes === undefined) {
      host.log("detail edit cancelled", { key, dirty: false });
      host.reopenDetail();
      return true;
    }
    const discard = await host.confirm({
      title: `Discard changes to ${key}?`,
      message: `Unsaved changes to ${key} will be lost.`,
      label: { confirm: "Discard", cancel: "Keep editing" },
    });
    if (discard === true) {
      host.log("detail edit cancelled", { key, dirty: true, discarded: true });
      host.reopenDetail();
      return true;
    }
    host.log("detail edit cancelled", { key, dirty: true, discarded: false });
    return false;
  };

  const editTitle = async (): Promise<void> => {
    const value = await host.prompt({
      title: `Edit title · ${key}`,
      description: `Task ${key}`,
      placeholder: "Title",
      value: draft.title,
    });
    if (value === undefined) {
      host.log("detail edit field cancelled", { key, field: EDIT_MENU_TITLE });
      return;
    }
    draft = { ...draft, title: value };
    host.log("detail edit field changed", { key, field: EDIT_MENU_TITLE });
  };

  const editDescription = async (): Promise<void> => {
    const value = await host.editDescription({ key, value: draft.description });
    if (value === undefined) {
      host.log("detail edit field cancelled", { key, field: EDIT_MENU_DESCRIPTION });
      return;
    }
    draft = { ...draft, description: value };
    host.log("detail edit field changed", { key, field: EDIT_MENU_DESCRIPTION });
  };

  const editPriority = async (): Promise<void> => {
    const choices = views.editPriorities;
    if (choices.length === 0) {
      host.log("detail edit priority unavailable", { key });
      await host.alert({
        title: `Edit priority · ${key}`,
        message: "This Zinn CLI does not publish priority choices for task edits.",
      });
      return;
    }
    const picked = await host.select({
      title: `Priority · ${key}`,
      placeholder: "choose a priority",
      options: choices.map((choice) => ({
        title: choice.label,
        value: choice.value,
        ...(choice.clears ? { description: "Clear priority" } : {}),
      })),
    });
    if (picked === undefined) {
      host.log("detail edit field cancelled", { key, field: EDIT_MENU_PRIORITY });
      return;
    }
    const choice = choices.find((entry) => entry.value === picked);
    if (choice === undefined) {
      host.log("detail edit priority unknown", { key, value: picked });
      return;
    }
    draft = { ...draft, priority: choice.clears ? null : choice.value };
    host.log("detail edit field changed", {
      key,
      field: EDIT_MENU_PRIORITY,
      priority: draft.priority,
    });
  };

  const handleStale = async (
    result: BoardWriteResult,
    changedFields: ReadonlyArray<string>,
  ): Promise<boolean> => {
    host.log("detail edit stale", {
      key,
      changedFields: [...changedFields],
      ...(result.reason === undefined ? {} : { reason: result.reason }),
    });
    const reread = await refreshBase();
    const lines = [result.error, `Changed fields: ${changedFields.join(", ")}`].filter(
      (line) => line !== "",
    );
    if (!reread.ok) {
      lines.push(`Could not re-read ${key}: ${reread.error}`);
    }
    await host.alert({ title: `Could not save ${key}`, message: lines.join("\n") });
    const choice = await host.select({
      title: `${key} changed while editing`,
      placeholder: "review the current values or discard the draft",
      options: [
        { title: "Review current values", value: EDIT_STALE_REVIEW },
        { title: "Discard draft", value: EDIT_STALE_DISCARD },
      ],
    });
    if (choice === EDIT_STALE_DISCARD) {
      host.log("detail edit stale discard", { key });
      host.reopenDetail();
      return true;
    }
    if (choice === EDIT_STALE_REVIEW) {
      host.log("detail edit stale review", { key });
      await host.alert({
        title: `Review ${key}`,
        message: formatTaskEditReview(key, base, draft, views, reread.ok),
      });
      return false;
    }
    host.log("detail edit stale keep", { key });
    return false;
  };

  const handleFailure = async (result: BoardWriteResult): Promise<boolean> => {
    host.log("detail edit failed", {
      key,
      error: result.error,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
    });
    const reread = await refreshBase();
    const lines = [result.error];
    if (!reread.ok) {
      lines.push(`Could not re-read ${key} before the next save: ${reread.error}`);
    }
    const message = lines.filter((line) => line !== "").join("\n");
    await host.alert({
      title: `Could not save ${key}`,
      message: message === "" ? `Could not save ${key}.` : message,
    });
    return false;
  };

  const save = async (): Promise<boolean> => {
    if (saving) {
      return false;
    }
    let changes = taskEditChanges(base, draft);
    if (changes === undefined) {
      host.log("detail edit save skipped", { key, reason: "no changes" });
      return false;
    }
    if (needsFreshBase) {
      host.log("detail edit save blocked", { key, reason: "base not fresh" });
      const reread = await refreshBase();
      if (!reread.ok) {
        await host.alert({
          title: `Could not save ${key}`,
          message: `Could not re-read ${key} before saving: ${reread.error}`,
        });
        return false;
      }
      changes = taskEditChanges(base, draft);
      if (changes === undefined) {
        host.log("detail edit save skipped", { key, reason: "no changes after refresh" });
        return false;
      }
    }
    saving = true;
    try {
      const write: BoardWrite = { kind: "edit", key, ...changes };
      const fields = Object.keys(changes);
      host.log("detail edit save started", { key, fields });
      let result: BoardWriteResult;
      try {
        result = await host.write(write);
      } catch (error) {
        result = { kind: "failed", error: errorMessage(error) };
      }
      host.log("detail write settled", {
        key,
        kind: "edit",
        result: result.kind,
        ...(result.error === "" ? {} : { error: result.error }),
        ...(result.changedFields === undefined ? {} : { changedFields: result.changedFields }),
      });
      if (result.kind === "done") {
        await refreshBoard();
        host.toast({ variant: "success", title: "Zinn", message: `Saved ${key}.` });
        host.log("detail edit saved", { key, fields });
        host.reopenDetail();
        return true;
      }
      const changedFields = result.changedFields ?? [];
      if (changedFields.length > 0) {
        return await handleStale(result, changedFields);
      }
      return await handleFailure(result);
    } finally {
      saving = false;
    }
  };

  for (;;) {
    const changes = taskEditChanges(base, draft);
    host.log("detail edit menu", {
      key,
      changed: changes === undefined ? [] : Object.keys(changes),
    });
    const choice = await host.select({
      title: `Edit ${key}`,
      placeholder: "choose a field or action",
      options: editMenuOptions(views, base, draft),
    });
    if (choice === undefined || choice === EDIT_MENU_CANCEL) {
      const finished = await cancel();
      if (finished) {
        return;
      }
      continue;
    }
    if (choice === EDIT_MENU_TITLE) {
      await editTitle();
      continue;
    }
    if (choice === EDIT_MENU_DESCRIPTION) {
      await editDescription();
      continue;
    }
    if (choice === EDIT_MENU_PRIORITY) {
      await editPriority();
      continue;
    }
    if (choice === EDIT_MENU_SAVE) {
      const finished = await save();
      if (finished) {
        return;
      }
      continue;
    }
    host.log("detail edit menu unknown", { key, choice });
  }
}
