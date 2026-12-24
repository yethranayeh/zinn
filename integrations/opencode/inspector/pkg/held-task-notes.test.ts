import type { HeldActivity } from "./held-task-notes.ts";

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { TEST_ENVIRONMENT } from "../../../../scripts/test-isolation.ts";
import {
  DEFAULT_HELD_TASK_NOTES,
  HELD_TASK_NOTES_OPTION,
  HELD_TASK_NOTES_SETTING_KEY,
  HELD_TASK_NOTES_STATE_PREFIX,
  HELD_TASK_NOTES_STORAGE_KEY,
  HOLD_ENDING_ACTIONS,
  ackHeldTaskNote,
  chronologicalHeldTaskActivities,
  consumeHeldTaskActivity,
  createHeldTaskNotesState,
  heldActorLabel,
  heldTaskActivityListArgs,
  heldTaskNotesStateKey,
  heldTaskActivityWaitArgs,
  heldTaskChangePhrase,
  parseHeldTaskActivities,
  parseHeldTaskNotes,
  parseHeldTaskNotesState,
  pendingHeldTaskNote,
  renderHeldTaskNote,
  selectHeldTaskChanges,
  shortActivityId,
  supportsActivityExcludeSession,
  supportsActivityWaitTimeout,
  takeHeldTaskNote,
  unwatchHeldTask,
  watchHeldTask,
} from "./held-task-notes.ts";

function activity(overrides: Partial<HeldActivity> = {}): HeldActivity {
  return {
    id: "019abcdf-1234-7abc-8def-123456abcdef",
    createdAt: 1_000,
    action: "edit",
    taskKey: "HLD-1",
    actorName: "Alex",
    actorKind: "human",
    actorSessionId: null,
    actorThreadId: null,
    changes: null,
    ...overrides,
  };
}

function commentActivity(id: string, taskKey: string, action = "comment_create"): HeldActivity {
  return activity({
    id,
    taskKey,
    action,
    changes: { comment: { id: "c1", key: `${taskKey}#1` } },
  });
}

function manifest(options: Record<string, unknown> = {}): unknown {
  return {
    manifestVersion: 1,
    cli: { version: "0.50.0" },
    commands: [
      {
        path: ["activity", "list"],
        input: { options },
      },
    ],
  };
}

const CURRENT_OPTIONS = {
  "exclude-session": { type: "string", value: { kind: "text", name: "id|@me" } },
  session: { type: "string", value: { kind: "text", name: "id|@me" } },
};

const OLD_OPTIONS = {
  session: { type: "string", value: { kind: "text", name: "text" } },
};

describe("held task note settings", () => {
  test("exports the option and storage keys and defaults to off", () => {
    expect(HELD_TASK_NOTES_OPTION).toBe("heldTaskNotes");
    expect(HELD_TASK_NOTES_STORAGE_KEY).toBe("heldTaskNotesState");
    expect(HELD_TASK_NOTES_SETTING_KEY).toBe("heldTaskNotes");
    expect(HELD_TASK_NOTES_STATE_PREFIX).toBe("heldTaskNotesState:");
    expect(heldTaskNotesStateKey("ses_root")).toBe("heldTaskNotesState:ses_root");
    expect(DEFAULT_HELD_TASK_NOTES).toBe("off");
    expect(parseHeldTaskNotes(undefined)).toBe("off");
  });

  test("accepts only the three exact settings", () => {
    expect(parseHeldTaskNotes("off")).toBe("off");
    expect(parseHeldTaskNotes("next-turn")).toBe("next-turn");
    expect(parseHeldTaskNotes("wake")).toBe("wake");
    for (const value of ["", "nextTurn", "next", "on", true, 1, null, {}]) {
      expect(parseHeldTaskNotes(value)).toBe("off");
    }
  });
});

describe("supportsActivityExcludeSession", () => {
  test("reads the current manifest option", () => {
    expect(supportsActivityExcludeSession(manifest(CURRENT_OPTIONS))).toBe(true);
  });

  test("rejects a stripped old manifest without the option", () => {
    expect(supportsActivityExcludeSession(manifest(OLD_OPTIONS))).toBe(false);
    expect(supportsActivityExcludeSession({})).toBe(false);
    expect(supportsActivityExcludeSession(null)).toBe(false);
  });

  test("accepts the option on activity wait alone", () => {
    const waitOnly = {
      commands: [{ path: ["activity", "wait"], input: { options: CURRENT_OPTIONS } }],
    };
    expect(supportsActivityExcludeSession(waitOnly)).toBe(true);
  });
});

describe("supportsActivityWaitTimeout", () => {
  const waitManifest = (options: Record<string, unknown>): unknown => ({
    manifestVersion: 1,
    cli: { version: "0.50.0" },
    commands: [{ path: ["activity", "wait"], input: { options } }],
  });

  test("accepts activity wait with timeout on CLI 0.49 and 0.50", () => {
    expect(supportsActivityWaitTimeout(waitManifest({ ...CURRENT_OPTIONS, timeout: {} }))).toBe(
      true,
    );
    expect(supportsActivityWaitTimeout(waitManifest({ session: {}, timeout: {} }))).toBe(true);
  });

  test("rejects 0.48 activity wait without timeout and 0.47 without activity wait", () => {
    expect(
      supportsActivityWaitTimeout(waitManifest({ session: {}, "starting-after": {}, for: {} })),
    ).toBe(false);
    expect(supportsActivityWaitTimeout(manifest(OLD_OPTIONS))).toBe(false);
    expect(supportsActivityWaitTimeout({})).toBe(false);
    expect(supportsActivityWaitTimeout(null)).toBe(false);
  });
});

describe("held task activity arguments", () => {
  test("adds the exclude session flag only when supported and non-empty", () => {
    expect(
      heldTaskActivityListArgs({
        taskKey: "HLD-1",
        excludeSessionId: "ses_me",
        since: "1700000000000",
        limit: "1",
        supported: true,
      }),
    ).toEqual([
      "activity",
      "list",
      "--task",
      "HLD-1",
      "--exclude-session",
      "ses_me",
      "--since",
      "1700000000000",
      "--limit",
      "1",
      "--json",
    ]);

    expect(
      heldTaskActivityListArgs({
        taskKey: "HLD-1",
        excludeSessionId: "ses_me",
        supported: false,
      }),
    ).toEqual(["activity", "list", "--task", "HLD-1", "--json"]);

    expect(
      heldTaskActivityListArgs({
        taskKey: "HLD-1",
        excludeSessionId: "",
        since: "",
        supported: true,
      }),
    ).toEqual(["activity", "list", "--task", "HLD-1", "--json"]);
  });

  test("builds wait arguments with the optional cursor and timeout", () => {
    expect(
      heldTaskActivityWaitArgs({
        taskKey: "HLD-1",
        excludeSessionId: "ses_me",
        startingAfter: "ev1",
        timeout: "30m",
        supported: true,
      }),
    ).toEqual([
      "activity",
      "wait",
      "--task",
      "HLD-1",
      "--exclude-session",
      "ses_me",
      "--starting-after",
      "ev1",
      "--timeout",
      "30m",
      "--json",
    ]);

    expect(
      heldTaskActivityWaitArgs({
        taskKey: "HLD-1",
        excludeSessionId: "ses_me",
        supported: false,
      }),
    ).toEqual(["activity", "wait", "--task", "HLD-1", "--json"]);
  });
});

describe("parseHeldTaskActivities", () => {
  test("reads an activity list array and drops other entity types and malformed rows", () => {
    const rows = [
      {
        id: "ev1",
        created_at: 1_000,
        entity_type: "task",
        action: "comment_create",
        task_key: "hld-1",
        actor_name: "Alex",
        actor_kind: "human",
        actor_session_id: null,
        actor_thread_id: null,
        changes: { comment: { id: "c1", key: "HLD-1#1" } },
      },
      { id: "ev2", created_at: 1_001, entity_type: "project", action: "create" },
      { id: "ev3", created_at: 1_002, entity_type: "label", action: "create" },
      { id: "ev4", created_at: "soon", entity_type: "task", action: "edit", task_key: "HLD-1" },
      { id: "ev5", entity_type: "task", action: "edit", task_key: "HLD-1" },
      { id: "ev6", created_at: 1_003, entity_type: "task", task_key: "HLD-1" },
      42,
      null,
    ];

    expect(parseHeldTaskActivities(JSON.stringify(rows))).toEqual([
      {
        id: "ev1",
        createdAt: 1_000,
        action: "comment_create",
        taskKey: "HLD-1",
        actorName: "Alex",
        actorKind: "human",
        actorSessionId: null,
        actorThreadId: null,
        changes: { comment: { id: "c1", key: "HLD-1#1" } },
      },
    ]);
  });

  test("reads wait JSON lines in order and uses the fallback task key", () => {
    const lines = [
      { id: "ev1", created_at: 1, entity_type: "task", action: "edit", task_key: null },
      "not json",
      { id: "ev2", created_at: 2, entity_type: "task", action: "move" },
      "",
    ].map((row) => (typeof row === "string" ? row : JSON.stringify(row)));

    expect(
      parseHeldTaskActivities(lines.join("\n"), "mdr-2").map((row) => ({
        id: row.id,
        taskKey: row.taskKey,
        createdAt: row.createdAt,
      })),
    ).toEqual([
      { id: "ev1", taskKey: "MDR-2", createdAt: 1 },
      { id: "ev2", taskKey: "MDR-2", createdAt: 2 },
    ]);
  });

  test("ignores rows without a task key even with a fallback", () => {
    const row = JSON.stringify([
      { id: "ev1", created_at: 1, entity_type: "task", action: "edit", task_key: "" },
    ]);
    expect(parseHeldTaskActivities(row, "   ")).toEqual([]);
    expect(parseHeldTaskActivities("")).toEqual([]);
  });

  test("parseHeldTaskActivities keeps raw order and chronologicalHeldTaskActivities sorts oldest first", () => {
    const rows = [
      { id: "ev-c", created_at: 3, entity_type: "task", action: "edit", task_key: "HLD-1" },
      { id: "ev-b", created_at: 1, entity_type: "task", action: "edit", task_key: "HLD-1" },
      { id: "ev-b2", created_at: 1, entity_type: "task", action: "edit", task_key: "HLD-1" },
    ];
    const parsed = parseHeldTaskActivities(JSON.stringify(rows));
    expect(parsed.map((row) => row.id)).toEqual(["ev-c", "ev-b", "ev-b2"]);

    const ordered = chronologicalHeldTaskActivities(parsed);
    expect(ordered.map((row) => row.id)).toEqual(["ev-b", "ev-b2", "ev-c"]);
    expect(parsed.map((row) => row.id)).toEqual(["ev-c", "ev-b", "ev-b2"]);
    expect(ordered).not.toBe(parsed);
  });

  test("a null changes value becomes null and an array changes value becomes null", () => {
    const rows = JSON.stringify([
      { id: "ev1", created_at: 1, entity_type: "task", action: "edit", task_key: "HLD-1" },
      {
        id: "ev2",
        created_at: 2,
        entity_type: "task",
        action: "edit",
        task_key: "HLD-1",
        changes: [1, 2],
      },
    ]);
    expect(parseHeldTaskActivities(rows).map((row) => row.changes)).toEqual([null, null]);
  });
});

describe("selectHeldTaskChanges", () => {
  test("keeps input order and filters keys, family sessions, threads and heartbeats", () => {
    const activities = [
      activity({ id: "a", taskKey: "HLD-1", action: "comment_create" }),
      activity({
        id: "b",
        taskKey: "HLD-2",
        action: "edit",
        actorSessionId: "ses_other",
      }),
      activity({ id: "c", taskKey: "HLD-1", action: "edit", actorSessionId: "ses_me" }),
      activity({ id: "d", taskKey: "HLD-1", action: "edit", actorThreadId: "ses_thread" }),
      activity({ id: "e", taskKey: "HLD-1", action: "claim_heartbeat" }),
      activity({ id: "f", taskKey: "HLD-1", action: "claim_release", actorSessionId: "ses_other" }),
      activity({ id: "g", taskKey: "HLD-1", action: "claim_release", actorSessionId: "ses_other" }),
      activity({ id: "h", taskKey: "HLD-1", action: "archive", actorSessionId: "ses_other" }),
      activity({ id: "i", taskKey: "HLD-3", action: "edit", actorSessionId: "ses_other" }),
    ];

    const selection = selectHeldTaskChanges({
      activities,
      heldKeys: ["hld-1"],
      family: new Set(["ses_me", "ses_thread"]),
    });

    expect(selection.changes.map((row) => row.id)).toEqual(["a", "f", "g", "h"]);
    expect(selection.endedKeys).toEqual(["HLD-1"]);
  });

  test("compares family IDs exactly", () => {
    const selection = selectHeldTaskChanges({
      activities: [activity({ id: "a", actorSessionId: "ses_me" })],
      heldKeys: ["HLD-1"],
      family: ["SES_ME"],
    });
    expect(selection.changes).toHaveLength(1);
    expect(selection.endedKeys).toEqual([]);
  });

  test("names every hold-ending action", () => {
    expect([...HOLD_ENDING_ACTIONS].sort()).toEqual(
      ["archive", "claim", "claim_release", "claim_take", "delete"].sort(),
    );
    const actions = ["claim", "claim_take", "claim_release", "delete", "archive", "edit"];
    const selection = selectHeldTaskChanges({
      activities: actions.map((action, index) =>
        activity({ id: `ev${index}`, action, actorSessionId: "ses_other" }),
      ),
      heldKeys: ["HLD-1"],
      family: [],
    });
    expect(selection.endedKeys).toEqual(["HLD-1"]);
    expect(selection.changes).toHaveLength(actions.length);
  });
});

describe("change phrasing and short ids", () => {
  test("matches the CLI short id and actor label forms", () => {
    expect(shortActivityId("abc")).toBe("abc");
    expect(shortActivityId("12345678")).toBe("12345678");
    expect(shortActivityId("019abcdf-1234-7abc-8def-123456abcdef")).toBe("…56abcdef");
    expect(shortActivityId("😀12345678")).toBe("…12345678");
    expect(heldActorLabel({ actorName: "Alex", actorKind: "human" })).toBe("Alex (human)");
    expect(heldActorLabel({ actorName: null, actorKind: null })).toBe("unknown (unknown)");
  });

  test("phrases comments without their text", () => {
    expect(
      heldTaskChangePhrase(
        activity({
          action: "comment_create",
          changes: { comment: { key: "MDR-1#4", text: "secret text" } },
        }),
      ),
    ).toBe("added comment MDR-1#4");
    expect(heldTaskChangePhrase(activity({ action: "comment_create", changes: null }))).toBe(
      "added a comment",
    );
    expect(
      heldTaskChangePhrase(activity({ action: "comment_edit", changes: { comment: {} } })),
    ).toBe("edited a comment");
    expect(
      heldTaskChangePhrase(
        activity({ action: "comment_delete", changes: { comment: { key: "MDR-1#4" } } }),
      ),
    ).toBe("deleted comment MDR-1#4");
  });

  test("phrases edits by field names without old or new values", () => {
    expect(
      heldTaskChangePhrase(
        activity({ action: "edit", changes: { description: ["old secret", "new secret"] } }),
      ),
    ).toBe("edited the description on HLD-1");
    expect(
      heldTaskChangePhrase(
        activity({
          action: "edit",
          changes: {
            title: ["old", "new"],
            priority: [null, "high"],
            due_at: [null, 123],
            labels: { added: ["bug"], removed: [] },
          },
        }),
      ),
    ).toBe("edited the title, priority, deadline and labels on HLD-1");
    expect(
      heldTaskChangePhrase(activity({ action: "edit", changes: { description: ["a", "b"] } })),
    ).toBe("edited the description on HLD-1");
    expect(heldTaskChangePhrase(activity({ action: "edit", changes: null }))).toBe("edited HLD-1");
    expect(heldTaskChangePhrase(activity({ action: "edit", changes: { unknown: [1, 2] } }))).toBe(
      "edited HLD-1",
    );
  });

  test("phrases moves from the destination column name", () => {
    expect(
      heldTaskChangePhrase(
        activity({
          action: "move",
          changes: {
            column: [
              { id: "a", name: "TODO" },
              { id: "b", name: "Blocked" },
            ],
          },
        }),
      ),
    ).toBe("moved HLD-1 to Blocked");
    expect(
      heldTaskChangePhrase(activity({ action: "move", changes: { column: [{ name: "TODO" }] } })),
    ).toBe("moved HLD-1");
    expect(heldTaskChangePhrase(activity({ action: "move", changes: null }))).toBe("moved HLD-1");
  });

  test("phrases every relation type and direction", () => {
    const relation = (action: string, taskKey: string, type: string) =>
      activity({
        action,
        taskKey,
        changes: {
          type,
          source: { id: "s", key: "HLD-1" },
          target: { id: "t", key: "HLD-2" },
        },
      });

    expect(heldTaskChangePhrase(relation("relation_create", "HLD-1", "duplicate"))).toBe(
      "marked HLD-1 as a duplicate of HLD-2",
    );
    expect(heldTaskChangePhrase(relation("relation_create", "HLD-1", "dependency"))).toBe(
      "added a blocker to HLD-1: HLD-1 depends on HLD-2",
    );
    expect(heldTaskChangePhrase(relation("relation_create", "HLD-2", "dependency"))).toBe(
      "made HLD-1 depend on HLD-2",
    );
    expect(heldTaskChangePhrase(relation("relation_create", "HLD-1", "subtask"))).toBe(
      "made HLD-1 a subtask of HLD-2",
    );
    expect(heldTaskChangePhrase(relation("relation_create", "HLD-1", "related"))).toBe(
      "linked HLD-1 with HLD-2",
    );
    expect(heldTaskChangePhrase(relation("relation_create", "HLD-1", "blocks"))).toBe(
      "added a blocks relation between HLD-1 and HLD-2",
    );
    expect(heldTaskChangePhrase(activity({ action: "relation_create", changes: null }))).toBe(
      "added relation",
    );
    expect(heldTaskChangePhrase(relation("relation_delete", "HLD-1", "dependency"))).toBe(
      "removed the dependency relation between HLD-1 and HLD-2",
    );
    expect(heldTaskChangePhrase(activity({ action: "relation_delete", changes: {} }))).toBe(
      "removed relation",
    );
  });

  test("phrases claim, lifecycle and unknown actions", () => {
    const expected: Array<[string, string]> = [
      ["claim", "claimed HLD-1"],
      ["claim_take", "took over the claim on HLD-1"],
      ["claim_release", "released the claim on HLD-1"],
      ["archive", "archived HLD-1"],
      ["unarchive", "unarchived HLD-1"],
      ["delete", "deleted HLD-1"],
      ["order", "reordered HLD-1"],
      ["create", "created HLD-1"],
      ["upgrade", "changed HLD-1 (upgrade)"],
    ];
    for (const [action, phrase] of expected) {
      expect(heldTaskChangePhrase(activity({ action }))).toBe(phrase);
    }
  });
});

describe("renderHeldTaskNote", () => {
  test("matches the single change example exactly", () => {
    const change = activity({
      id: "019abcdf-1234-7abc-8def-123456abcdef",
      action: "comment_create",
      taskKey: "MDR-1",
      changes: { comment: { id: "c4", key: "MDR-1#4", text: "secret text" } },
    });

    expect(renderHeldTaskNote([change])).toBe(
      "Zinn: someone else changed MDR-1, which you hold. Alex (human) added comment MDR-1#4 (activity …56abcdef). Read it with: zinn task view MDR-1",
    );
  });

  test("returns undefined for an empty batch", () => {
    expect(renderHeldTaskNote([])).toBeUndefined();
  });

  test("says held when the batch ends the hold or endedKeys names the task", () => {
    const ended = activity({
      action: "claim_release",
      changes: { cause: "review" },
    });
    const note = renderHeldTaskNote([ended]);
    expect(note).toContain("Zinn: someone else changed HLD-1, which you held.");
    expect(note).toContain("Alex (human) released the claim on HLD-1");
    expect(note).not.toContain("claim_release");

    const edited = activity({ action: "edit", changes: { description: ["a", "b"] } });
    expect(renderHeldTaskNote([edited], { endedKeys: new Set(["hld-1"]) })).toContain(
      "which you held.",
    );
  });

  test("renders one sentence per change in input order and safe field names only", () => {
    const changes = [
      activity({
        id: "ev00000001",
        action: "comment_create",
        changes: { comment: { key: "HLD-1#2", text: "do not show" } },
      }),
      activity({
        id: "ev00000002",
        action: "move",
        changes: { column: [{ name: "TODO" }, { name: "Blocked" }] },
      }),
    ];
    expect(renderHeldTaskNote(changes)).toBe(
      "Zinn: someone else changed HLD-1, which you hold. Alex (human) added comment HLD-1#2 (activity …00000001). Alex (human) moved HLD-1 to Blocked (activity …00000002). Read it with: zinn task view HLD-1",
    );
    expect(renderHeldTaskNote(changes)).not.toContain("do not show");
  });

  test("renders multiple tasks with per-task hold verbs and one read command list", () => {
    const changes = [
      activity({
        id: "ev00000001",
        taskKey: "HLD-1",
        action: "edit",
        changes: { priority: ["low", "high"] },
      }),
      activity({
        id: "ev00000002",
        taskKey: "HLD-2",
        action: "claim_release",
        changes: { cause: "review" },
      }),
      activity({
        id: "ev00000003",
        taskKey: "HLD-3",
        action: "edit",
        changes: { description: ["a", "b"] },
      }),
    ];

    expect(renderHeldTaskNote(changes)).toBe(
      "Zinn: someone else changed HLD-1, which you hold, HLD-2, which you held, and HLD-3, which you hold. Alex (human) edited the priority on HLD-1 (activity …00000001). Alex (human) released the claim on HLD-2 (activity …00000002). Alex (human) edited the description on HLD-3 (activity …00000003). Read them with: zinn task view HLD-1, zinn task view HLD-2 and zinn task view HLD-3",
    );
  });

  test("renders two tasks with a comma before and", () => {
    const changes = [
      activity({ id: "ev00000001", taskKey: "HLD-1", action: "order" }),
      activity({ id: "ev00000002", taskKey: "HLD-2", action: "claim_take" }),
    ];
    expect(renderHeldTaskNote(changes)).toContain(
      "Zinn: someone else changed HLD-1, which you hold, and HLD-2, which you held.",
    );
  });
});

describe("held task note state", () => {
  test("starts empty, canonicalizes watch keys, preserves progress and unwatches", () => {
    const empty = createHeldTaskNotesState();
    expect(empty).toEqual({ version: 1, watches: {}, waiting: [], pending: [] });

    let state = watchHeldTask(empty, "hld-1", { now: 100, expiresAt: 500 });
    expect(state.watches["HLD-1"]).toEqual({
      cursor: null,
      reported: null,
      heldSince: 100,
      expiresAt: 500,
    });

    state = watchHeldTask(state, "HLD-1", { now: 200, expiresAt: 900 });
    expect(state.watches["HLD-1"]).toEqual({
      cursor: null,
      reported: null,
      heldSince: 100,
      expiresAt: 900,
    });

    state = watchHeldTask(state, "HLD-1", {
      cursor: "ev1",
      reported: "ev0",
      expiresAt: null,
    });
    expect(state.watches["HLD-1"]).toEqual({
      cursor: "ev1",
      reported: "ev0",
      heldSince: 100,
      expiresAt: null,
    });

    expect(unwatchHeldTask(state, "nope")).toBe(state);
    const removed = unwatchHeldTask(state, "hld-1");
    expect(removed.watches).toEqual({});
    expect(unwatchHeldTask(watchHeldTask(empty, "  "), "HLD-1")).toEqual(empty);
  });

  test("batches waiting changes, dedupes, stores the pending note and advances reported on ack", () => {
    let state = watchHeldTask(createHeldTaskNotesState(), "hld-1", { now: 100 });
    const first = commentActivity("ev1", "HLD-1");
    const second = activity({
      id: "ev2",
      action: "edit",
      changes: { description: ["old", "new"] },
    });

    state = consumeHeldTaskActivity(state, { activities: [first, second, first], family: [] });
    expect(state.waiting.map((row) => row.id)).toEqual(["ev1", "ev2"]);
    expect(state.watches["HLD-1"]?.cursor).toBe("ev2");
    expect(state.watches["HLD-1"]?.reported).toBeNull();

    state = consumeHeldTaskActivity(state, { activities: [second], family: [] });
    expect(state.waiting).toHaveLength(2);

    const taken = takeHeldTaskNote(state);
    expect(taken.note?.id).toBe("msg_ev2");
    expect(taken.note?.lastActivityId).toBe("ev2");
    expect(taken.note?.changes.map((row) => row.id)).toEqual(["ev1", "ev2"]);
    expect(taken.note?.text).toContain("Zinn: someone else changed HLD-1, which you hold.");
    expect(taken.note?.text).toContain("Alex (human) edited the description on HLD-1");
    expect(taken.state.waiting).toEqual([]);
    expect(taken.state.pending).toHaveLength(1);
    expect(pendingHeldTaskNote(taken.state)?.id).toBe("msg_ev2");
    expect(taken.state.watches["HLD-1"]?.reported).toBeNull();

    const retry = takeHeldTaskNote(taken.state);
    expect(retry.state).toBe(taken.state);
    expect(retry.note?.id).toBe("msg_ev2");
    expect(retry.note?.text).toBe(taken.note?.text);

    state = ackHeldTaskNote(taken.state, "msg_ev2");
    expect(state.pending).toEqual([]);
    expect(pendingHeldTaskNote(state)).toBeUndefined();
    expect(state.watches["HLD-1"]?.reported).toBe("ev2");

    expect(ackHeldTaskNote(state, "msg_unknown")).toBe(state);
  });

  test("parses stored state and drops malformed watches, activities and notes", () => {
    const valid = {
      version: 1,
      watches: {
        "HLD-1": { cursor: "ev1", reported: null, heldSince: 100, expiresAt: 500 },
        bad: { cursor: 4 },
        "HLD-2": { cursor: null, reported: "ev0", heldSince: null, expiresAt: null },
      },
      waiting: [
        {
          id: "ev1",
          createdAt: 1,
          action: "edit",
          taskKey: "hld-1",
          actorName: "Alex",
          actorKind: "human",
          actorSessionId: null,
          actorThreadId: null,
          changes: null,
        },
        { id: "broken" },
      ],
      pending: [
        {
          id: "msg_ev1",
          text: "note",
          lastActivityId: "ev1",
          changes: [
            {
              id: "ev1",
              createdAt: 1,
              action: "edit",
              taskKey: "HLD-1",
              actorName: "Alex",
              actorKind: "human",
              actorSessionId: null,
              actorThreadId: null,
              changes: null,
            },
          ],
        },
        { id: "msg_bad", text: "note", lastActivityId: "x", changes: [] },
      ],
    };

    const parsed = parseHeldTaskNotesState(valid);
    expect(Object.keys(parsed.watches).sort()).toEqual(["HLD-1", "HLD-2"]);
    expect(parsed.watches["HLD-1"]).toEqual({
      cursor: "ev1",
      reported: null,
      heldSince: 100,
      expiresAt: 500,
    });
    expect(parsed.waiting.map((row) => row.taskKey)).toEqual(["HLD-1"]);
    expect(parsed.pending.map((note) => note.id)).toEqual(["msg_ev1"]);
    expect(parseHeldTaskNotesState({ version: 2 })).toEqual(createHeldTaskNotesState());
    expect(parseHeldTaskNotesState("broken")).toEqual(createHeldTaskNotesState());
    expect(parseHeldTaskNotesState(null)).toEqual(createHeldTaskNotesState());
  });

  test("produces no note and no pending entry when nothing changed", () => {
    let state = watchHeldTask(createHeldTaskNotesState(), "HLD-1", { now: 100 });
    const taken = takeHeldTaskNote(state);
    expect(taken.note).toBeUndefined();
    expect(taken.state).toBe(state);
    expect(taken.state.pending).toEqual([]);

    state = consumeHeldTaskActivity(state, { activities: [], family: [] });
    expect(state).toBe(taken.state);
  });

  test("ignored rows advance the read cursor without making a note", () => {
    let state = watchHeldTask(createHeldTaskNotesState(), "HLD-1", { now: 100 });
    const own = activity({ id: "own1", actorSessionId: "ses_main" });
    const ownThread = activity({ id: "own2", actorThreadId: "ses_thread" });
    const heartbeat = activity({
      id: "beat1",
      action: "claim_heartbeat",
      actorSessionId: "ses_other",
    });

    state = consumeHeldTaskActivity(state, {
      activities: [own, ownThread, heartbeat],
      family: ["ses_main", "ses_thread"],
    });

    expect(state.watches["HLD-1"]?.cursor).toBe("beat1");
    expect(state.watches["HLD-1"]?.reported).toBeNull();
    expect(state.waiting).toEqual([]);
    expect(state.pending).toEqual([]);
    const taken = takeHeldTaskNote(state);
    expect(taken.note).toBeUndefined();
    expect(taken.state.pending).toEqual([]);
  });

  test("a family hold-ending row drops the watch without a note", () => {
    for (const action of ["claim_release", "archive", "delete", "claim"]) {
      let state = watchHeldTask(createHeldTaskNotesState(), "HLD-1", { now: 100 });
      const ending = activity({ id: `own-${action}`, action, actorSessionId: "ses_main" });
      const other = activity({ id: `other-${action}`, action, actorSessionId: "ses_other" });

      state = consumeHeldTaskActivity(state, {
        activities: [ending],
        family: ["ses_main"],
      });
      expect(state.watches["HLD-1"]).toBeUndefined();
      expect(state.waiting).toEqual([]);
      expect(state.pending).toEqual([]);
      expect(takeHeldTaskNote(state).note).toBeUndefined();

      let reportedState = watchHeldTask(createHeldTaskNotesState(), "HLD-1", { now: 100 });
      reportedState = consumeHeldTaskActivity(reportedState, {
        activities: [other],
        family: ["ses_main"],
      });
      expect(reportedState.watches["HLD-1"]).toBeUndefined();
      expect(reportedState.waiting.map((row) => row.id)).toEqual([`other-${action}`]);
      expect(takeHeldTaskNote(reportedState).note?.text).toContain("which you held.");
    }
  });

  test("drops the watch after capturing an ending change and words the note as held", () => {
    let state = watchHeldTask(createHeldTaskNotesState(), "HLD-1", { now: 100 });
    const release = activity({
      id: "rel1",
      action: "claim_release",
      changes: { cause: "review" },
    });

    state = consumeHeldTaskActivity(state, { activities: [release], family: [] });
    expect(state.watches["HLD-1"]).toBeUndefined();
    expect(state.waiting.map((row) => row.id)).toEqual(["rel1"]);

    const taken = takeHeldTaskNote(state);
    expect(taken.note?.text).toContain("Zinn: someone else changed HLD-1, which you held.");
    expect(taken.note?.text).not.toContain("which you hold.");
  });

  test("keeps new changes for the next note while a pending note awaits ack", () => {
    let state = watchHeldTask(createHeldTaskNotesState(), "HLD-1", { now: 100 });
    const first = commentActivity("ev1", "HLD-1");
    const second = activity({
      id: "ev2",
      action: "edit",
      changes: { description: ["old", "new"] },
    });

    state = consumeHeldTaskActivity(state, { activities: [first], family: [] });
    const taken = takeHeldTaskNote(state);
    const pendingId = taken.note?.id;
    const pendingText = taken.note?.text;
    const pendingCount = taken.note?.changes.length;
    expect(pendingId).toBe("msg_ev1");

    state = consumeHeldTaskActivity(taken.state, { activities: [second], family: [] });
    expect(state.pending[0]?.id).toBe(pendingId);
    expect(state.pending[0]?.text).toBe(pendingText);
    expect(state.pending[0]?.changes).toHaveLength(pendingCount ?? 0);
    expect(state.waiting.map((row) => row.id)).toEqual(["ev2"]);
    expect(state.watches["HLD-1"]?.cursor).toBe("ev2");

    const stillPending = takeHeldTaskNote(state);
    expect(stillPending.note?.id).toBe(pendingId);
    expect(stillPending.state.waiting.map((row) => row.id)).toEqual(["ev2"]);

    state = ackHeldTaskNote(stillPending.state, pendingId ?? "");
    expect(state.pending).toEqual([]);
    expect(state.watches["HLD-1"]?.reported).toBe("ev1");
    expect(state.waiting.map((row) => row.id)).toEqual(["ev2"]);

    const next = takeHeldTaskNote(state);
    expect(next.note?.id).toBe("msg_ev2");
    expect(next.note?.changes.map((row) => row.id)).toEqual(["ev2"]);
    expect(next.note?.text).not.toContain("ev1");
    expect(next.note?.text).toBe(renderHeldTaskNote([second]));
  });

  test("batches several watched tasks into one note and acknowledges each reported cursor", () => {
    let state = watchHeldTask(createHeldTaskNotesState(), "HLD-1", { now: 100 });
    state = watchHeldTask(state, "HLD-2", { now: 100 });
    const first = commentActivity("ev1", "HLD-1");
    const second = commentActivity("ev2", "HLD-2");

    state = consumeHeldTaskActivity(state, { activities: [first, second], family: [] });
    const taken = takeHeldTaskNote(state);
    expect(taken.note?.id).toBe("msg_ev2");
    expect(taken.note?.text).toContain(
      "Zinn: someone else changed HLD-1, which you hold, and HLD-2, which you hold.",
    );
    expect(taken.note?.text).toContain(
      "Read them with: zinn task view HLD-1 and zinn task view HLD-2",
    );

    state = ackHeldTaskNote(taken.state, "msg_ev2");
    expect(state.watches["HLD-1"]?.reported).toBe("ev1");
    expect(state.watches["HLD-2"]?.reported).toBe("ev2");
  });

  test("keeps waiting changes after unwatching a key", () => {
    let state = watchHeldTask(createHeldTaskNotesState(), "HLD-1", { now: 100 });
    const change = commentActivity("ev1", "HLD-1");
    state = consumeHeldTaskActivity(state, { activities: [change], family: [] });
    state = unwatchHeldTask(state, "HLD-1");
    expect(state.waiting.map((row) => row.id)).toEqual(["ev1"]);
    expect(takeHeldTaskNote(state).note?.id).toBe("msg_ev1");
  });
});

const CLI_ENTRY = resolve(import.meta.dir, "../../../../packages/cli/index.ts");

function runCli(args: Array<string>, cwd: string, env: Record<string, string | undefined>): string {
  const result = Bun.spawnSync([process.execPath, CLI_ENTRY, ...args], { cwd, env });
  if (result.exitCode !== 0) {
    throw new Error(
      `zinn ${args.join(" ")} failed (${result.exitCode}): ${result.stderr.toString()}`,
    );
  }
  return result.stdout.toString();
}

describe("held task notes with the real CLI", () => {
  test("renders held notes from list and wait activity and filters family rows on old CLIs", () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-held-notes-cli-"));
    const store = join(directory, "store");
    const app = join(directory, "app");
    const home = join(directory, "home");
    mkdirSync(store);
    mkdirSync(app);
    mkdirSync(home);
    writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Alex\n\temail = alex@example.com\n");

    const baseEnv = { ...TEST_ENVIRONMENT, ZINN_DIR: store };
    const setupEnv = { ...baseEnv, AI_AGENT: "opencode", ZINN_SESSION_ID: "ses_setup" };
    const holderEnv = { ...baseEnv, AI_AGENT: "opencode", ZINN_SESSION_ID: "ses_holder" };
    const holderSubagentEnv = { ...holderEnv, ZINN_THREAD_ID: "ses_subthread" };
    const threadOnlyEnv = {
      ...baseEnv,
      AI_AGENT: "opencode",
      OPENCODE_SESSION_ID: "ses_thread_only",
    };
    const otherAgentEnv = { ...baseEnv, AI_AGENT: "opencode", ZINN_SESSION_ID: "ses_other" };
    const humanEnv = { ...baseEnv, HOME: home, USERPROFILE: home };
    const family = ["ses_holder", "ses_subthread", "ses_thread_only"];

    try {
      runCli(["project", "create", "HLD"], app, setupEnv);
      runCli(
        ["project", "column", "create", "HLD", "Blocked", "--category", "in_progress"],
        app,
        setupEnv,
      );
      for (const title of ["One", "Two", "Three", "Four", "Five"]) {
        runCli(["task", "create", "HLD", "--title", title], app, setupEnv);
      }
      runCli(["task", "claim", "HLD-1", "--lease", "30m"], app, holderEnv);
      runCli(["task", "claim", "HLD-4", "--lease", "30m"], app, holderEnv);
      runCli(["task", "claim", "HLD-5", "--lease", "30m"], app, holderEnv);

      const baselineRaw = runCli(["activity", "list", "--task", "HLD-4", "--json"], app, baseEnv);
      const baselineRow = parseHeldTaskActivities(baselineRaw)[0];
      if (baselineRow === undefined) {
        throw new Error("missing baseline activity for HLD-4");
      }
      const baseline4 = baselineRow.id;
      const afterBaseline = Date.now();

      runCli(["task", "comment", "create", "HLD-1", "--text", "Private note text"], app, humanEnv);
      runCli(["task", "edit", "HLD-1", "--description", "Secret description body"], app, humanEnv);
      runCli(["task", "move", "HLD-1", "Blocked"], app, humanEnv);
      runCli(
        ["task", "relation", "create", "HLD-1", "HLD-2", "--type", "dependency"],
        app,
        humanEnv,
      );
      runCli(
        ["task", "relation", "create", "HLD-1", "HLD-3", "--type", "duplicate"],
        app,
        humanEnv,
      );
      runCli(["task", "comment", "create", "HLD-1", "--text", "Own note text"], app, holderEnv);
      runCli(["task", "heartbeat", "HLD-1"], app, holderEnv);
      runCli(["task", "claim", "HLD-1", "--lease", "30m", "--force"], app, otherAgentEnv);

      runCli(["task", "move", "HLD-4", "Review"], app, humanEnv);

      runCli(["task", "comment", "create", "HLD-5", "--text", "Own note text"], app, holderEnv);
      runCli(
        ["task", "comment", "create", "HLD-5", "--text", "Subagent note text"],
        app,
        holderSubagentEnv,
      );
      runCli(
        ["task", "comment", "create", "HLD-5", "--text", "Thread note text"],
        app,
        threadOnlyEnv,
      );
      runCli(["task", "heartbeat", "HLD-5"], app, holderEnv);

      const capabilitiesRaw = runCli(["capabilities", "--json"], app, baseEnv);
      expect(supportsActivityExcludeSession(JSON.parse(capabilitiesRaw) as unknown)).toBe(true);

      const readList = (taskKey: string, supported: boolean): Array<HeldActivity> => {
        const raw = runCli(
          heldTaskActivityListArgs({
            taskKey,
            excludeSessionId: "ses_holder",
            since: String(afterBaseline),
            supported,
          }),
          app,
          baseEnv,
        );
        return chronologicalHeldTaskActivities(parseHeldTaskActivities(raw, taskKey));
      };
      const shortSuffix = (row: HeldActivity): string => `…${row.id.slice(-8)}`;

      const supportedRows = readList("HLD-1", true);
      const fallbackRows = readList("HLD-1", false);
      expect(fallbackRows.length).toBeGreaterThan(supportedRows.length);
      expect(fallbackRows.map((row) => row.action)).toContain("claim_heartbeat");

      const supportedSelection = selectHeldTaskChanges({
        activities: supportedRows,
        heldKeys: ["hld-1"],
        family,
      });
      const fallbackSelection = selectHeldTaskChanges({
        activities: fallbackRows,
        heldKeys: ["HLD-1"],
        family,
      });
      expect(fallbackSelection.changes.map((row) => row.id)).toEqual(
        supportedSelection.changes.map((row) => row.id),
      );
      expect(supportedSelection.changes.map((row) => row.action)).toEqual([
        "comment_create",
        "edit",
        "move",
        "relation_create",
        "relation_create",
        "claim_take",
      ]);
      expect(supportedSelection.endedKeys).toEqual(["HLD-1"]);

      const selected = supportedSelection.changes;
      const suffixAt = (index: number): string => {
        const row = selected[index];
        if (row === undefined) {
          throw new Error(`missing selected change ${index}`);
        }
        return shortSuffix(row);
      };

      const expectedHld1 = [
        `Zinn: someone else changed HLD-1, which you held.`,
        `Alex (human) added comment HLD-1#1 (activity ${suffixAt(0)}).`,
        `Alex (human) edited the description on HLD-1 (activity ${suffixAt(1)}).`,
        `Alex (human) moved HLD-1 to Blocked (activity ${suffixAt(2)}).`,
        `Alex (human) added a blocker to HLD-1: HLD-1 depends on HLD-2 (activity ${suffixAt(3)}).`,
        `Alex (human) marked HLD-1 as a duplicate of HLD-3 (activity ${suffixAt(4)}).`,
        `opencode (agent) took over the claim on HLD-1 (activity ${suffixAt(5)}).`,
        `Read it with: zinn task view HLD-1`,
      ].join(" ");
      expect(renderHeldTaskNote(selected)).toBe(expectedHld1);
      expect(renderHeldTaskNote(fallbackSelection.changes)).toBe(expectedHld1);
      expect(expectedHld1).not.toContain("Private note text");
      expect(expectedHld1).not.toContain("Secret description body");
      expect(expectedHld1).not.toContain("Own note text");

      const firstChange = selected[0];
      if (firstChange === undefined) {
        throw new Error("missing first selected change");
      }
      expect(renderHeldTaskNote([firstChange])).toBe(
        `Zinn: someone else changed HLD-1, which you hold. Alex (human) added comment HLD-1#1 (activity ${shortSuffix(firstChange)}). Read it with: zinn task view HLD-1`,
      );

      const waitRaw = runCli(
        heldTaskActivityWaitArgs({
          taskKey: "HLD-4",
          excludeSessionId: "ses_holder",
          startingAfter: baseline4,
          timeout: "1m",
          supported: true,
        }),
        app,
        baseEnv,
      );
      const waitSelection = selectHeldTaskChanges({
        activities: parseHeldTaskActivities(waitRaw, "HLD-4"),
        heldKeys: ["HLD-4"],
        family,
      });
      expect(waitSelection.changes.map((row) => row.action)).toEqual(["claim_release", "move"]);
      const releaseChange = waitSelection.changes[0];
      const moveChange = waitSelection.changes[1];
      if (releaseChange === undefined || moveChange === undefined) {
        throw new Error("missing wait changes for HLD-4");
      }
      expect(renderHeldTaskNote(waitSelection.changes)).toBe(
        `Zinn: someone else changed HLD-4, which you held. Alex (human) released the claim on HLD-4 (activity ${shortSuffix(releaseChange)}). Alex (human) moved HLD-4 to Review (activity ${shortSuffix(moveChange)}). Read it with: zinn task view HLD-4`,
      );

      const hld5Supported = readList("HLD-5", true);
      const hld5Fallback = readList("HLD-5", false);
      expect(hld5Fallback.length).toBeGreaterThan(hld5Supported.length);
      const hld5SupportedSelection = selectHeldTaskChanges({
        activities: hld5Supported,
        heldKeys: ["HLD-5"],
        family,
      });
      const hld5FallbackSelection = selectHeldTaskChanges({
        activities: hld5Fallback,
        heldKeys: ["HLD-5"],
        family,
      });
      expect(hld5SupportedSelection.changes).toEqual([]);
      expect(hld5FallbackSelection.changes).toEqual([]);
      expect(renderHeldTaskNote(hld5FallbackSelection.changes)).toBeUndefined();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
