import type { PresentedTaskDetail } from "../result-schemas";
import type { PresentedActivity } from "./activity-presentation";

import { expect, test } from "bun:test";

import { withEnvironment } from "../../../core/src/testing";
import { claimSessionItem, views } from "../views";
import { formatRelationList } from "./relation-presentation";
import { formatTaskDetail, formatTaskList, taskPriorityCell } from "./task-presentation";
import { formatLocalTime } from "./time";

const NO_LABEL_COLORS = new Map<string, string>();

const plainTask: PresentedTaskDetail = {
  id: "task-1",
  key: "APP-1",
  project_id: "project-1",
  status: "Active",
  column: "Backlog",
  column_id: "column-1",
  is_first: true,
  is_last: false,
  column_category: "backlog",
  title: "Plain task",
  description: null,
  priority: null,
  due_at: null,
  labels: [],
  label_ids: [],
  created_at: 1,
  updated_at: 2,
  claim: null,
  relations: [],
  comments: [],
};

const fullTask: PresentedTaskDetail = {
  ...plainTask,
  description: "First line\n  indented line",
  relations: [
    {
      id: "relation-1",
      type: "related",
      direction: null,
      task: {
        id: "task-2",
        key: "APP-2",
        project_id: "project-1",
        column: "Backlog",
        column_id: "column-1",
        is_first: true,
        is_last: false,
        column_category: "backlog",
        title: "Other task",
        status: "Active",
      },
    },
  ],
  comments: [
    {
      id: "comment-1",
      key: "APP-1-C1",
      task_id: "task-1",
      text: "A comment",
      created_at: 3,
      updated_at: 3,
    },
  ],
};

const historyEntry: PresentedActivity = {
  event: {
    id: "019abcdf-1234-7000-8000-123456abcde1",
    created_at: 1,
    actor_name: "Test",
    actor_email: null,
    actor_kind: "human",
    actor_source: null,
    actor_session_id: null,
    actor_thread_id: null,
    actor_agent: null,
    actor_model: null,
    actor_effort: null,
    actor_client: null,
    actor_directory: null,
    entity_type: "task",
    entity_id: "task-1",
    action: "create",
    changes: null,
  },
  displayId: "019abcdf",
  removedTasks: [],
  navigation: { name: "APP-1", status: "current" },
};

/** The first line of each section between the task row and the timestamps, in output order */
function sectionHeadings(text: string) {
  return text
    .split("\n\n")
    .slice(1, -1)
    .map((section) => section.split("\n")[0]!);
}

function render(task: PresentedTaskDetail, options: Parameters<typeof formatTaskDetail>[1] = {}) {
  return withEnvironment({ FORCE_COLOR: "0" }, () =>
    formatTaskDetail(task, { labelColorsByName: NO_LABEL_COLORS, ...options }),
  );
}

test("task detail shows only the task row and timestamps when the task has no other content", () => {
  const text = render(plainTask);
  expect(sectionHeadings(text)).toEqual([]);
  expect(text.split("\n\n")).toHaveLength(2);
  expect(text.startsWith("APP-1 |")).toBe(true);
  expect(text).not.toContain("Active");
});

test("task detail shows description, relations and comments sections when present, in that order", () => {
  const text = render(fullTask);
  expect(sectionHeadings(text)).toEqual(["Description:", "Relations:", "Comments:"]);
  expect(text).toContain(fullTask.description!);
  expect(text).toContain("APP-2");
  expect(text).toContain("A comment");
});

test("task detail shows each section on its own when only that content is present", () => {
  const onlyComments = render({ ...plainTask, comments: fullTask.comments });
  expect(sectionHeadings(onlyComments)).toEqual(["Comments:"]);
  const onlyRelations = render({ ...plainTask, relations: fullTask.relations });
  expect(sectionHeadings(onlyRelations)).toEqual(["Relations:"]);
});

test("task detail shows a history section only when history entries are given", () => {
  expect(sectionHeadings(render(fullTask, { history: [] }))).not.toContain("History:");
  const withHistory = render(fullTask, { history: [historyEntry] });
  expect(sectionHeadings(withHistory).at(-1)).toBe("History:");
  expect(withHistory).toContain(historyEntry.displayId);
});

test("task detail shows the status only for an archived task", () => {
  const archived = render({ ...plainTask, status: "Archived" });
  expect(archived.split("\n")[0]!.split(" | ").slice(0, 2)).toEqual(["APP-1", "Archived"]);
  expect(render(plainTask).split("\n")[0]!.split(" | ")[1]).toBe("Backlog");
});

test("text output retains fallbacks for unknown stored priorities and relation types", () => {
  expect(taskPriorityCell("constructor", true).text).toBe("Constructor");
  expect(taskPriorityCell("constructor", false).text).toBe("C");
  const relation = {
    ...fullTask.relations[0]!,
    type: "constructor",
    direction: "outgoing",
  } as const;
  expect(formatRelationList([relation])).toStartWith("constructor | APP-2");
});

test("text output shows an empty stored priority like a missing one", () => {
  for (const showsFullPriority of [true, false]) {
    expect(taskPriorityCell("", showsFullPriority)).toEqual(
      taskPriorityCell(null, showsFullPriority),
    );
  }
});

test("task detail headings end with a colon and draw no rule when output is not a terminal", () => {
  for (const terminalWidth of [undefined, 0, 120]) {
    const text = render(fullTask, { isTerminal: false, terminalWidth });
    expect(sectionHeadings(text)).toEqual(["Description:", "Relations:", "Comments:"]);
    expect(text).not.toMatch(/-{2,}/);
  }
});

test("task detail headings in a terminal sit in a rule that fills the terminal width", () => {
  for (const terminalWidth of [20, 120]) {
    const text = render(fullTask, { isTerminal: true, terminalWidth });
    expect(sectionHeadings(text)).toEqual(
      ["Description", "Relations", "Comments"].map(
        (heading) => `${heading} ${"-".repeat(terminalWidth - heading.length - 1)}`,
      ),
    );
  }
});

test("a terminal heading leaves out the rule when a space and one dash do not fit", () => {
  const descriptionHeading = (terminalWidth: number) =>
    sectionHeadings(
      render({ ...plainTask, description: "Text" }, { isTerminal: true, terminalWidth }),
    )[0];
  expect(descriptionHeading(13)).toBe("Description -");
  expect(descriptionHeading(12)).toBe("Description");
  expect(descriptionHeading(5)).toBe("Description");
});

test("a terminal that reports zero or no width gets 60-column heading lines", () => {
  for (const terminalWidth of [undefined, 0]) {
    const text = render(fullTask, { isTerminal: true, terminalWidth });
    for (const heading of sectionHeadings(text)) {
      expect(heading).toHaveLength(60);
      expect(heading).toMatch(/^\w+ -+$/);
    }
  }
});

test("terminal heading rules are bold and dim only when color is on", () => {
  const text = withEnvironment({ FORCE_COLOR: "1" }, () =>
    formatTaskDetail(
      { ...plainTask, description: "Text" },
      { labelColorsByName: NO_LABEL_COLORS, isTerminal: true, terminalWidth: 15 },
    ),
  );
  expect(text).toContain("\x1b[1mDescription\x1b[22m \x1b[2m---\x1b[22m\nText");
});

const { thisSession, otherHolder, unknownOwnership } = views.glyphs.claimHolder;
const sessionClaim: NonNullable<PresentedTaskDetail["claim"]> = {
  state: "live",
  actor_kind: "agent",
  actor_name: "worker",
  actor_session_id: "session-a",
  actor_thread_id: null,
  claimed_at: 1,
  renewed_at: 1,
  worked_at: 1,
  lease_ms: 60_000,
  expires_at: 60_001,
};
const threadClaim = { ...sessionClaim, actor_session_id: null, actor_thread_id: "thread-a" };
const humanClaim = {
  ...sessionClaim,
  actor_kind: "human",
  actor_name: "Ada",
  actor_session_id: null,
};
const worker = { name: "worker", email: null, kind: "agent" as const };
const ada = { name: "Ada", email: null, kind: "human" as const };

/** The claim cell of a task row, or of the task detail's row */
function claimCell(
  claim: PresentedTaskDetail["claim"],
  options: Parameters<typeof formatTaskList>[1] = {},
  detail = false,
) {
  const task = { ...plainTask, claim };
  const text = withEnvironment({ FORCE_COLOR: "0" }, () =>
    detail
      ? formatTaskDetail(task, { labelColorsByName: NO_LABEL_COLORS, ...options })
      : formatTaskList([task], { labelColorsByName: NO_LABEL_COLORS, ...options }),
  );
  return (
    text
      .split("\n")[0]!
      .split(" | ")
      .find((cell) => cell.includes("laim")) ?? null
  );
}

test("ZINN-648: a terminal row marks a live claim by whether the caller holds it, comparing session, then thread, then a person's name", () => {
  const cases = [
    [sessionClaim, { ...worker, sessionId: "session-a" }, thisSession.glyph],
    // The same name in another session is a different holder.
    [sessionClaim, { ...worker, sessionId: "session-b" }, otherHolder.glyph],
    [sessionClaim, { ...worker, threadId: "thread-a" }, unknownOwnership.glyph],
    [threadClaim, { ...worker, threadId: "thread-a" }, thisSession.glyph],
    [threadClaim, { ...worker, threadId: "thread-b" }, otherHolder.glyph],
    [humanClaim, ada, thisSession.glyph],
    [humanClaim, { ...ada, name: "Bob" }, otherHolder.glyph],
    [sessionClaim, null, unknownOwnership.glyph],
    [humanClaim, null, unknownOwnership.glyph],
  ] as const;

  for (const [claim, caller, glyph] of cases) {
    for (const detail of [false, true]) {
      const cell = claimCell(claim, { isTerminal: true, claimCaller: () => caller }, detail);
      // The mark goes before the unchanged claim words, holder and lease included.
      expect(cell).toBe(`${glyph} ${claimCell(claim, {}, detail)}`);
      expect(cell).toContain(claim.actor_name!);
    }
  }
});

test("ZINN-648: piped rows, expired claims and unclaimed tasks carry no claim mark", () => {
  const caller = () => ({ ...worker, sessionId: "session-a" });
  const marks = [thisSession.glyph, otherHolder.glyph, unknownOwnership.glyph];
  const piped = claimCell(sessionClaim, { isTerminal: false, claimCaller: caller });
  expect(piped).toBe(claimCell(sessionClaim));
  expect(marks.some((glyph) => piped!.startsWith(glyph))).toBe(false);

  const expired = { ...sessionClaim, state: "expired" as const };
  const neverCalled = () => {
    throw new Error("An expired claim needs no caller");
  };
  expect(claimCell(expired, { isTerminal: true, claimCaller: neverCalled })).toBeNull();
  const expiredDetail = claimCell(expired, { isTerminal: true, claimCaller: neverCalled }, true);
  expect(expiredDetail).toBe(claimCell(expired, {}, true));
  expect(marks.some((glyph) => expiredDetail!.startsWith(glyph))).toBe(false);
  expect(claimCell(null, { isTerminal: true, claimCaller: neverCalled })).toBeNull();
});

test("ZINN-718: task rows display session IDs first, thread IDs as a fallback and short IDs in full", () => {
  expect(
    claimCell({
      ...sessionClaim,
      actor_session_id: "AbCDef0123/session",
      actor_thread_id: "ignored",
    }),
  ).toEndWith("worker (agent) AbCDef0123…");
  expect(claimCell({ ...threadClaim, actor_thread_id: "thread/123456" })).toEndWith(
    "worker (agent) thread/123…",
  );
  expect(claimCell({ ...sessionClaim, actor_session_id: "AbCDef0123" })).toEndWith(
    "worker (agent) AbCDef0123",
  );
  expect(claimCell(sessionClaim)).toEndWith("worker (agent) session-a");
  expect(claimCell(humanClaim)).toEndWith("Ada (human)");
  expect(claimCell({ ...sessionClaim, actor_session_id: "🧪123456789xyz" })).toEndWith(
    "worker (agent) 🧪123456789…",
  );
});

test("ZINN-718: colliding visible holder IDs lengthen within the rendered collection", () => {
  const first = { ...sessionClaim, actor_session_id: "AbCDef0123-A/first" };
  const second = { ...threadClaim, actor_thread_id: "AbCDef0123-B/second" };
  const claims = [
    first,
    second,
    first,
    { ...second, actor_name: "another" },
    { ...second, actor_kind: "human" },
    { ...first, actor_name: "another" },
    { ...sessionClaim, actor_session_id: "Different-first" },
    { ...sessionClaim, actor_session_id: "Different-second", actor_name: "another" },
    { ...sessionClaim, actor_session_id: "abcdef0123-A/first" },
    { ...sessionClaim, actor_session_id: "9876543210…" },
    { ...sessionClaim, actor_session_id: "9876543210-more" },
    { ...sessionClaim, actor_session_id: "0123456789" },
    { ...sessionClaim, actor_session_id: "0123456789-more" },
    { ...sessionClaim, actor_session_id: "1234567890a" },
    { ...sessionClaim, actor_session_id: "1234567890ab" },
    { ...sessionClaim, actor_session_id: "abcdefghij-only" },
    { ...sessionClaim, actor_session_id: "abcdefghij-expired", state: "expired" as const },
  ];
  const tasks = claims.map((claim, index) => ({ ...plainTask, key: `APP-${index + 1}`, claim }));
  const rows = withEnvironment({ FORCE_COLOR: "0" }, () =>
    formatTaskList(tasks, { labelColorsByName: NO_LABEL_COLORS }),
  ).split("\n");
  const expectedHolders = [
    "worker (agent) AbCDef0123-A…",
    "worker (agent) AbCDef0123-B…",
    "worker (agent) AbCDef0123-A…",
    "another (agent) AbCDef0123-B…",
    "worker (human) AbCDef0123-B…",
    "another (agent) AbCDef0123-A…",
    "worker (agent) Different-…",
    "another (agent) Different-…",
    "worker (agent) abcdef0123…",
    "worker (agent) 9876543210…",
    "worker (agent) 9876543210-…",
    "worker (agent) 0123456789",
    "worker (agent) 0123456789…",
    "worker (agent) 1234567890a",
    "worker (agent) 1234567890a…",
    "worker (agent) abcdefghij…",
  ];
  expect(rows).toHaveLength(claims.length);
  for (const [index, holder] of expectedHolders.entries()) {
    expect(rows[index]).toEndWith(holder);
  }
  expect(rows.at(-1)).not.toContain("Claim");
  expect(claimCell(first)).toEndWith("worker (agent) AbCDef0123…");
});

test("ZINN-718: compact countdowns floor the remaining effective lease to whole minutes", () => {
  const minute = 60_000;
  const readAt = 123_456;
  const cases = [
    [1, "<1m"],
    [minute - 1, "<1m"],
    [minute, "1m"],
    [2 * minute - 1, "1m"],
    [42 * minute, "42m"],
    [60 * minute - 1, "59m"],
    [60 * minute, "1h"],
    [61 * minute - 1, "1h"],
    [120 * minute, "2h"],
    [135 * minute + 59_999, "2h 15m"],
  ] as const;
  for (const [remaining, display] of cases) {
    const claim = { ...sessionClaim, expires_at: readAt + remaining };
    expect(claimCell(claim, { claimReadAt: readAt })).toEndWith(`session-a (${display} left)`);
    expect(claimCell(claim)).toEndWith("session-a");
  }
  expect(claimCell({ ...sessionClaim, expires_at: minute }, { claimReadAt: 0 })).toEndWith(
    "session-a (1m left)",
  );
  const expired = { ...sessionClaim, state: "expired" as const, expires_at: readAt };
  expect(claimCell(expired, { claimReadAt: readAt })).toBeNull();
});

test("ZINN-718: task detail shows the full holder ID once and claim confirmations keep absolute expiry", () => {
  const claim = { ...sessionClaim, actor_session_id: "LongSession-12345" };
  const expiresAt = formatLocalTime(claim.expires_at, { includesSeconds: true });
  const detail = render({ ...plainTask, claim });
  expect(detail).toContain(`${claimSessionItem.label}: ${claim.actor_session_id}`);
  expect(detail).toContain(expiresAt);
  expect(detail).not.toContain("LongSessio…");
  expect(detail.split(claim.actor_session_id)).toHaveLength(2);
  expect(detail).not.toContain("left)");

  const claimOptions = { showsClaimDetail: true, claimReadAt: 1 };
  for (const resumedExpiredClaim of [false, true]) {
    const confirmation = claimCell(claim, { ...claimOptions, resumedExpiredClaim });
    expect(confirmation).toEndWith(`worker (agent) LongSessio… until ${expiresAt}`);
    expect(confirmation).not.toContain("left)");
  }
});

test("ZINN-729: compact expired claims show elapsed whole minutes and hours", () => {
  const minute = 60_000;
  const expiresAt = 123_456;
  const expired = { ...sessionClaim, state: "expired" as const, expires_at: expiresAt };
  const cases = [
    [0, "<1m"],
    [1, "<1m"],
    [minute - 1, "<1m"],
    [minute, "1m"],
    [2 * minute - 1, "1m"],
    [42 * minute, "42m"],
    [60 * minute - 1, "59m"],
    [60 * minute, "1h"],
    [61 * minute - 1, "1h"],
    [120 * minute, "2h"],
    [135 * minute + 59_999, "2h 15m"],
    [(320 * 60 + 8) * minute, "320h 8m"],
  ] as const;

  for (const [elapsed, display] of cases) {
    expect(claimCell(expired, { expiredClaimReadAt: expiresAt + elapsed })).toEndWith(
      `worker (agent) session-a (expired ${display} ago)`,
    );
  }
  expect(claimCell({ ...expired, expires_at: 0 }, { expiredClaimReadAt: 0 })).toEndWith(
    "(expired <1m ago)",
  );
  expect(claimCell(expired)).toBeNull();
  expect(claimCell(null, { expiredClaimReadAt: expiresAt })).toBeNull();
  expect(claimCell(sessionClaim, { expiredClaimReadAt: expiresAt })).toEndWith("session-a");
});

test("ZINN-729: displayed expired holders share the session-first abbreviation rules", () => {
  const first = {
    ...sessionClaim,
    state: "expired" as const,
    actor_session_id: "AbCDef0123-A/first",
    actor_thread_id: "ignored",
  };
  const second = {
    ...threadClaim,
    state: "expired" as const,
    actor_thread_id: "AbCDef0123-B/second",
  };
  const live = { ...sessionClaim, actor_session_id: "AbCDef0123-C/live" };
  const tasks = [first, second, live, first].map((claim, index) => ({
    ...plainTask,
    key: `APP-${index + 1}`,
    claim,
  }));
  const rows = withEnvironment({ FORCE_COLOR: "0" }, () =>
    formatTaskList(tasks, { labelColorsByName: NO_LABEL_COLORS, expiredClaimReadAt: 120_001 }),
  ).split("\n");

  expect(rows[0]).toEndWith("Claim by worker (agent) AbCDef0123-A… (expired 1m ago)");
  expect(rows[1]).toEndWith("Claim by worker (agent) AbCDef0123-B… (expired 1m ago)");
  expect(rows[2]).toEndWith("Claimed by worker (agent) AbCDef0123-C…");
  expect(rows[3]).toEndWith("Claim by worker (agent) AbCDef0123-A… (expired 1m ago)");

  const ordinaryRows = withEnvironment({ FORCE_COLOR: "0" }, () =>
    formatTaskList(tasks, { labelColorsByName: NO_LABEL_COLORS }),
  ).split("\n");
  expect(ordinaryRows[0]).not.toContain("Claim");
  expect(ordinaryRows[1]).not.toContain("Claim");
  expect(ordinaryRows[2]).toEndWith("Claimed by worker (agent) AbCDef0123…");
  expect(
    claimCell({ ...first, actor_session_id: "🧪123456789xyz" }, { expiredClaimReadAt: 60_001 }),
  ).toContain("🧪123456789…");
});

test("ZINN-729: expired claims have no ownership mark and detail keeps the full ID and expiry", () => {
  const expired = {
    ...sessionClaim,
    state: "expired" as const,
    actor_session_id: "LongSession-12345",
  };
  const neverCalled = () => {
    throw new Error("An expired claim needs no caller");
  };
  const options = { isTerminal: true, claimCaller: neverCalled, expiredClaimReadAt: 60_001 };
  const cell = claimCell(expired, options);
  expect(cell).toBe("Claim by worker (agent) LongSessio… (expired <1m ago)");
  for (const glyph of [thisSession.glyph, otherHolder.glyph, unknownOwnership.glyph]) {
    expect(cell).not.toContain(glyph);
  }
  const detail = render({ ...plainTask, claim: expired }, options);
  expect(detail).toContain(`${claimSessionItem.label}: ${expired.actor_session_id}`);
  expect(detail).toContain(formatLocalTime(expired.expires_at, { includesSeconds: true }));
  expect(detail).not.toContain("ago)");
  expect(detail).not.toContain("LongSessio…");
});
