import type { BoardWrite, BoardWriteResult } from "./board-write.ts";
import type {
  EditAlertOptions,
  EditConfirmOptions,
  EditPromptOptions,
  EditSelectOptions,
  EditToastOptions,
  TaskEditHost,
} from "./task-edit-flow.ts";
import type { DetailState, TaskDetail } from "./types.ts";
import type { Views } from "./views-parse.ts";

import { describe, expect, test } from "bun:test";

import { canEditTask, detailActions, runTaskEditFlow } from "./task-edit-flow.ts";
import { CLEAR_PRIORITY_LABEL } from "./views-parse.ts";

const views: Views = {
  cliVersion: "0.47.0",
  sections: [],
  relations: {},
  priorities: {
    low: { word: "Low", initial: "L" },
    high: { word: "High", initial: "H" },
    someday: { word: "Someday view word", initial: "S" },
  },
  editPriorities: [
    { value: "low", label: "Low", clears: false },
    { value: "high", label: "High", clears: false },
    { value: "someday", label: "Someday choice", clears: false },
    { value: "none", label: CLEAR_PRIORITY_LABEL, clears: true },
  ],
  claimHolder: {},
};

function taskDetail(overrides: Partial<TaskDetail> = {}): TaskDetail {
  return {
    key: "APP-1",
    title: "Original title",
    status: "Active",
    column: "Doing",
    columnCategory: null,
    priority: "low",
    dueAt: null,
    labels: [],
    claim: null,
    claimHolder: null,
    relations: [],
    comments: [],
    description: "Original description",
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function readyState(detail: TaskDetail): DetailState {
  return { kind: "ready", detail, views };
}

type FlowScript = {
  detail?: TaskDetail;
  views?: Views;
  selects?: Array<string | undefined>;
  prompts?: Array<string | undefined>;
  descriptions?: Array<string | undefined>;
  confirms?: Array<boolean | undefined>;
  writes?: Array<BoardWriteResult | Error>;
  reads?: Array<DetailState>;
};

type FlowState = {
  selects: Array<EditSelectOptions>;
  prompts: Array<EditPromptOptions>;
  descriptions: Array<{ key: string; value: string }>;
  confirms: Array<EditConfirmOptions>;
  alerts: Array<EditAlertOptions>;
  writes: Array<BoardWrite>;
  refreshes: number;
  reads: number;
  reopens: number;
  toasts: Array<EditToastOptions>;
  events: Array<string>;
  logs: Array<{ message: string; extra?: Record<string, unknown> }>;
};

function createHarness(script: FlowScript = {}) {
  const detail = script.detail ?? taskDetail();
  const selectedViews = script.views ?? views;
  const selects = [...(script.selects ?? [])];
  const prompts = [...(script.prompts ?? [])];
  const descriptions = [...(script.descriptions ?? [])];
  const confirms = [...(script.confirms ?? [])];
  const writes = [...(script.writes ?? [])];
  const reads = [...(script.reads ?? [])];
  const state: FlowState = {
    selects: [],
    prompts: [],
    descriptions: [],
    confirms: [],
    alerts: [],
    writes: [],
    refreshes: 0,
    reads: 0,
    reopens: 0,
    toasts: [],
    events: [],
    logs: [],
  };

  const take = <T>(queue: Array<T>, kind: string): T => {
    if (queue.length === 0) {
      throw new Error(`unexpected ${kind}`);
    }
    return queue.shift()!;
  };

  const host: TaskEditHost = {
    select: async (options) => {
      state.selects.push(options);
      state.events.push(`select:${options.title}`);
      return take(selects, `select (${options.title})`);
    },
    prompt: async (options) => {
      state.prompts.push(options);
      return take(prompts, "prompt");
    },
    editDescription: async (options) => {
      state.descriptions.push(options);
      return take(descriptions, "description editor");
    },
    confirm: async (options) => {
      state.confirms.push(options);
      return take(confirms, "confirm");
    },
    alert: async (options) => {
      state.alerts.push(options);
      state.events.push(`alert:${options.title}`);
    },
    write: async (write) => {
      state.writes.push(write);
      state.events.push("write");
      const result = take(writes, "write");
      if (result instanceof Error) {
        throw result;
      }
      return result;
    },
    refreshBoard: async () => {
      state.refreshes += 1;
      state.events.push("refresh");
    },
    readDetail: async () => {
      state.reads += 1;
      state.events.push("read");
      return take(reads, "read");
    },
    reopenDetail: () => {
      state.reopens += 1;
      state.events.push("reopen");
    },
    toast: (options) => {
      state.toasts.push(options);
      state.events.push("toast");
    },
    log: (message, extra) => {
      state.logs.push(extra === undefined ? { message } : { message, extra });
    },
  };

  const run = () => runTaskEditFlow({ key: detail.key, detail, views: selectedViews, host });

  return { detail, views: selectedViews, host, state, run };
}

describe("task edit flow", () => {
  test("edits only the title and sends its base value as expected", async () => {
    const harness = createHarness({
      selects: ["title", "save"],
      prompts: ["New title"],
      writes: [{ kind: "done", error: "" }],
    });

    await harness.run();

    expect(harness.state.prompts[0]?.value).toBe("Original title");
    expect(harness.state.writes).toEqual([
      { kind: "edit", key: "APP-1", title: { value: "New title", expected: "Original title" } },
    ]);
    expect(harness.state.writes[0]).not.toHaveProperty("description");
    expect(harness.state.writes[0]).not.toHaveProperty("priority");
  });

  test("keeps a multiline long description exact", async () => {
    const description = `first line\n--second line\n\n${"long line ".repeat(120)}\nlast line`;
    const harness = createHarness({
      selects: ["description", "save"],
      descriptions: [description],
      writes: [{ kind: "done", error: "" }],
    });

    await harness.run();

    expect(harness.state.descriptions).toEqual([{ key: "APP-1", value: "Original description" }]);
    expect(harness.state.writes).toEqual([
      {
        kind: "edit",
        key: "APP-1",
        description: { value: description, expected: "Original description" },
      },
    ]);
  });

  test("offers the CLI priority choices including clearing, and clears to null", async () => {
    const change = createHarness({
      selects: ["priority", "someday", "save"],
      writes: [{ kind: "done", error: "" }],
    });

    await change.run();

    const priorityMenu = change.state.selects[1]!;
    expect(priorityMenu.options.map((option) => [option.title, option.value])).toEqual(
      views.editPriorities.map((choice) => [choice.label, choice.value]),
    );
    expect(change.state.writes).toEqual([
      { kind: "edit", key: "APP-1", priority: { value: "someday", expected: "low" } },
    ]);

    const clear = createHarness({
      selects: ["priority", "none", "save"],
      writes: [{ kind: "done", error: "" }],
    });

    await clear.run();

    expect(clear.state.writes).toEqual([
      { kind: "edit", key: "APP-1", priority: { value: null, expected: "low" } },
    ]);
  });

  test("disables Save while the draft equals the base and does not write a no-op Save", async () => {
    const harness = createHarness({
      selects: ["save", "title", "cancel"],
      prompts: ["Changed title"],
      confirms: [true],
    });

    await harness.run();

    expect(
      harness.state.selects[0]?.options.find((option) => option.value === "save")?.disabled,
    ).toBe(true);
    expect(
      harness.state.selects[2]?.options.find((option) => option.value === "save")?.disabled,
    ).toBe(false);
    expect(harness.state.writes).toEqual([]);
    expect(harness.state.reopens).toBe(1);
  });

  test("clean cancel and menu Esc return to detail without confirming or writing", async () => {
    const cancelOption = createHarness({ selects: ["cancel"] });

    await cancelOption.run();

    expect(cancelOption.state.confirms).toEqual([]);
    expect(cancelOption.state.reopens).toBe(1);
    expect(cancelOption.state.writes).toEqual([]);

    const menuEsc = createHarness({ selects: [undefined] });

    await menuEsc.run();

    expect(menuEsc.state.confirms).toEqual([]);
    expect(menuEsc.state.reopens).toBe(1);
    expect(menuEsc.state.writes).toEqual([]);
  });

  test("dirty cancel confirms Discard and Keep editing keeps the draft in the menu", async () => {
    const harness = createHarness({
      selects: ["title", "cancel", "cancel"],
      prompts: ["Changed title"],
      confirms: [false, true],
    });

    await harness.run();

    expect(harness.state.confirms.map((entry) => entry.title)).toEqual([
      "Discard changes to APP-1?",
      "Discard changes to APP-1?",
    ]);
    expect(harness.state.confirms[0]?.message).toContain("APP-1");
    expect(harness.state.confirms[0]?.label).toEqual({
      confirm: "Discard",
      cancel: "Keep editing",
    });
    expect(
      harness.state.selects[2]?.options.find((option) => option.value === "title")?.description,
    ).toBe("Changed title");
    expect(harness.state.reopens).toBe(1);
    expect(harness.state.writes).toEqual([]);
  });

  test("Esc in a field prompt returns to the menu keeping the draft", async () => {
    const harness = createHarness({
      selects: ["title", "cancel"],
      prompts: [undefined],
    });

    await harness.run();

    expect(
      harness.state.selects[1]?.options.find((option) => option.value === "save")?.disabled,
    ).toBe(true);
    expect(harness.state.confirms).toEqual([]);
    expect(harness.state.reopens).toBe(1);
    expect(harness.state.writes).toEqual([]);
  });

  test("success refreshes the board, toasts and reopens the detail", async () => {
    const harness = createHarness({
      selects: ["title", "save"],
      prompts: ["Saved title"],
      writes: [{ kind: "done", error: "" }],
    });

    await harness.run();

    expect(harness.state.events).toEqual([
      "select:Edit APP-1",
      "select:Edit APP-1",
      "write",
      "refresh",
      "toast",
      "reopen",
    ]);
    expect(harness.state.toasts).toEqual([
      { variant: "success", title: "Zinn", message: "Saved APP-1." },
    ]);
    expect(harness.state.logs.some((entry) => entry.message === "detail write settled")).toBe(true);
    expect(harness.state.logs.some((entry) => entry.message === "detail edit saved")).toBe(true);
  });

  test("a stale refusal refreshes the base, shows changed fields and review keeps the draft", async () => {
    const refreshed = taskDetail({
      title: "Current title",
      description: "Current body",
      priority: "high",
    });
    const harness = createHarness({
      selects: ["title", "save", "review", "save"],
      prompts: ["Draft title"],
      writes: [
        {
          kind: "failed",
          error: "Expected values no longer match APP-1: title",
          changedFields: ["title"],
          reason: "value_changed",
        },
        { kind: "done", error: "" },
      ],
      reads: [readyState(refreshed)],
    });

    await harness.run();

    const staleAlert = harness.state.alerts[0]!;
    expect(staleAlert.message).toContain("Expected values no longer match APP-1: title");
    expect(staleAlert.message).toContain("Changed fields: title");
    expect(harness.state.reads).toBe(1);
    const reviewAlert = harness.state.alerts[1]!;
    expect(reviewAlert.message).toContain("Current title");
    expect(reviewAlert.message).toContain("Draft title");
    expect(reviewAlert.message).toContain("Current body");
    expect(reviewAlert.message).toContain("Original description");
    expect(harness.state.writes).toEqual([
      {
        kind: "edit",
        key: "APP-1",
        title: { value: "Draft title", expected: "Original title" },
      },
      {
        kind: "edit",
        key: "APP-1",
        title: { value: "Draft title", expected: "Current title" },
        description: { value: "Original description", expected: "Current body" },
        priority: { value: "low", expected: "high" },
      },
    ]);
    expect(harness.state.reopens).toBe(1);
    expect(harness.state.toasts).toHaveLength(1);
  });

  test("a stale refusal discard returns to detail without writing again", async () => {
    const harness = createHarness({
      selects: ["title", "save", "discard"],
      prompts: ["Draft title"],
      writes: [
        {
          kind: "failed",
          error: "Expected values no longer match APP-1: title",
          changedFields: ["title"],
        },
      ],
      reads: [readyState(taskDetail({ title: "Current title" }))],
    });

    await harness.run();

    expect(harness.state.writes).toHaveLength(1);
    expect(harness.state.reopens).toBe(1);
    expect(harness.state.reads).toBe(1);
    expect(harness.state.alerts[0]?.message).toContain("Changed fields: title");
  });

  test("Esc on the stale choice keeps the draft and refreshed base in the menu", async () => {
    const harness = createHarness({
      selects: ["title", "save", undefined, "save"],
      prompts: ["Draft title"],
      writes: [
        {
          kind: "failed",
          error: "Expected values no longer match APP-1: title",
          changedFields: ["title"],
        },
        { kind: "done", error: "" },
      ],
      reads: [readyState(taskDetail({ title: "Current title" }))],
    });

    await harness.run();

    expect(harness.state.writes).toHaveLength(2);
    expect(harness.state.writes[1]).toEqual({
      kind: "edit",
      key: "APP-1",
      title: { value: "Draft title", expected: "Current title" },
    });
  });

  test("another failure keeps the draft and refreshes the base before the next save", async () => {
    const harness = createHarness({
      selects: ["title", "save", "save"],
      prompts: ["Draft title"],
      writes: [
        { kind: "failed", error: "temporary failure" },
        { kind: "done", error: "" },
      ],
      reads: [readyState(taskDetail())],
    });

    await harness.run();

    expect(harness.state.alerts.map((alert) => alert.message).join("\n")).toContain(
      "temporary failure",
    );
    expect(harness.state.writes).toEqual([
      {
        kind: "edit",
        key: "APP-1",
        title: { value: "Draft title", expected: "Original title" },
      },
      {
        kind: "edit",
        key: "APP-1",
        title: { value: "Draft title", expected: "Original title" },
      },
    ]);
    const firstWrite = harness.state.events.indexOf("write");
    const firstRefresh = harness.state.events.indexOf("refresh");
    const firstRead = harness.state.events.indexOf("read");
    const secondWrite = harness.state.events.indexOf("write", firstWrite + 1);
    expect(firstRefresh).toBeGreaterThan(firstWrite);
    expect(firstRead).toBeGreaterThan(firstRefresh);
    expect(secondWrite).toBeGreaterThan(firstRead);
  });

  test("blocks a save while re-reading fails and allows it after a later retry", async () => {
    const harness = createHarness({
      selects: ["title", "save", "save", "save"],
      prompts: ["Draft title"],
      writes: [
        { kind: "failed", error: "write failed" },
        { kind: "done", error: "" },
      ],
      reads: [
        { kind: "error", error: "read failed" },
        { kind: "error", error: "read failed again" },
        readyState(taskDetail()),
      ],
    });

    await harness.run();

    expect(harness.state.writes).toHaveLength(2);
    expect(harness.state.reads).toBe(3);
    expect(harness.state.alerts.map((alert) => alert.message).join("\n")).toContain("read failed");
    expect(harness.state.events.filter((event) => event === "write")).toHaveLength(2);
  });

  test("edits an archived task through the same flow", async () => {
    const archived = taskDetail({ status: "Archived", column: "Done" });
    const harness = createHarness({
      detail: archived,
      selects: ["title", "save"],
      prompts: ["Renamed archived"],
      writes: [{ kind: "done", error: "" }],
    });

    await harness.run();

    expect(harness.state.writes).toEqual([
      {
        kind: "edit",
        key: "APP-1",
        title: { value: "Renamed archived", expected: "Original title" },
      },
    ]);
    expect(harness.state.reopens).toBe(1);
  });
});

describe("detail action visibility", () => {
  test("keeps Edit available for archived tasks while Move and Archive stay active-only", () => {
    expect(detailActions(undefined)).toEqual({ edit: false, board: false });

    const active = taskDetail();
    expect(detailActions(active)).toEqual({ edit: true, board: true });
    expect(canEditTask(active)).toBe(true);

    const archived = taskDetail({ status: "Archived", column: "Done" });
    expect(detailActions(archived)).toEqual({ edit: true, board: false });
    expect(canEditTask(archived)).toBe(true);

    const archivedWithoutColumn = taskDetail({ status: "Archived", column: "" });
    expect(detailActions(archivedWithoutColumn)).toEqual({ edit: true, board: false });

    const withoutColumn = taskDetail({ column: "" });
    expect(detailActions(withoutColumn)).toEqual({ edit: true, board: false });
  });
});
