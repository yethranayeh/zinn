import type { Activity } from "../index";

import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";

import { activity, comment, InputValidationError, project, task } from "../index";
import { getDb } from "./db";
import { TASK_SEARCH_DEFINITION } from "./migrations/baseline";
import { SEARCH_TOKENIZER } from "./operations/search";
import { withTestStore } from "./testing";

// ZINN-663

const actor = { name: "Changed text test", email: null, kind: "human" as const };

function changedText(...queries: Array<string>) {
  return activity.getAll({ changedText: queries }).events.map((event) => event.action);
}

function newestEvent(taskKey: string) {
  return activity.getAll({ taskKey, limit: 1 }).events[0]!;
}

test("the throwaway table uses the tokenizer of task_search", () => {
  withTestStore(() => {
    expect(TASK_SEARCH_DEFINITION).toContain(`tokenize = '${SEARCH_TOKENIZER}'`);
    const stored = getDb({ createsDatabase: true })
      .query<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'task_search'")
      .get()!;
    expect(stored.sql).toContain(`tokenize = '${SEARCH_TOKENIZER}'`);
  });
});

test("task events match where the count of the query changes, as git log -S counts", () => {
  withTestStore(() => {
    const app = project.create({ key: "APP", description: "Hominin project" }, actor);
    const item = task.create(
      { project_id: app.id, title: "Names", description: "Use Hominin." },
      actor,
    );
    const created = newestEvent(item.key);
    task.edit({ taskKey: item.key, description: "Use Hominin. Or Dmanisi." }, actor);
    task.edit({ taskKey: item.key, title: "Hominin names" }, actor);
    const titleAdded = newestEvent(item.key);
    task.edit({ taskKey: item.key, description: "Use Hominin, twice: hominin." }, actor);
    const doubled = newestEvent(item.key);
    task.edit({ taskKey: item.key, description: "Use Dmanisi." }, actor);
    const removed = newestEvent(item.key);
    task.edit({ taskKey: item.key, description: null }, actor);

    const ids = activity.getAll({ changedText: ["hominin"] }).events.map((event) => event.id);
    expect(ids).toEqual([removed.id, doubled.id, titleAdded.id, created.id]);
    expect(changedText("dmanisi")).toEqual(["edit", "edit", "edit", "edit"]);
    // The title edit keeps one "names"
    expect(changedText("names")).toEqual(["create"]);
    expect(changedText("missing")).toEqual([]);
  });
});

test("comment events count their text as added, compared or removed", () => {
  withTestStore(() => {
    const app = project.create({ key: "APP" }, actor);
    const item = task.create({ project_id: app.id, title: "Item" }, actor);
    const created = comment.create({ taskKey: item.key, text: "Try whereami first." }, actor);
    comment.edit({ commentKey: created.key, text: "Try whereami first, then info." }, actor);
    comment.edit({ commentKey: created.key, text: "Try info." }, actor);
    comment.create({ taskKey: item.key, text: "Whereami again." }, actor);
    comment.delete({ commentKey: `${item.key}#2` }, actor);

    expect(changedText("whereami")).toEqual([
      "comment_delete",
      "comment_create",
      "comment_edit",
      "comment_create",
    ]);
    expect(changedText("info")).toEqual(["comment_edit"]);
  });
});

test("a task deletion removes its title, and earlier text is not rebuilt", () => {
  withTestStore(() => {
    const app = project.create({ key: "APP" }, actor);
    const item = task.create(
      { project_id: app.id, title: "Setupcalculator", description: "Misinterpretation" },
      actor,
    );
    task.delete(item.key, actor);

    expect(changedText("setupcalculator")).toEqual(["delete", "create"]);
    expect(changedText("misinterpretation")).toEqual(["create"]);
  });
});

test("several words match as one phrase, ignoring case, accents and punctuation between them", () => {
  withTestStore(() => {
    const app = project.create({ key: "APP" }, actor);
    const titles = [
      "Releases named",
      "release, Name",
      "Réléase NAME",
      "name release",
      "release the name",
    ];
    for (const title of titles) {
      task.create({ project_id: app.id, title }, actor);
    }

    const titlesMatching = (query: string) =>
      activity
        .getAll({ changedText: [query] })
        .events.map((event) => event.changes?.title)
        .reverse();
    expect(titlesMatching("release name")).toEqual(titles.slice(0, 3));
    expect(titlesMatching("RELEASE, name")).toEqual(titles.slice(0, 3));
    expect(titlesMatching("relea")).toEqual(titles);
  });
});

test("repeated queries match an event where any of them changed", () => {
  withTestStore(() => {
    const app = project.create({ key: "APP" }, actor);
    task.create({ project_id: app.id, title: "Alpha" }, actor);
    task.create({ project_id: app.id, title: "Beta" }, actor);
    task.create({ project_id: app.id, title: "Gamma" }, actor);

    const titles = activity
      .getAll({ changedText: ["alpha", "gamma"] })
      .events.map((event) => event.changes?.title);
    expect(titles).toEqual(["Gamma", "Alpha"]);
  });
});

test("an identical query given twice yields its excerpts once", () => {
  withTestStore(() => {
    const app = project.create({ key: "APP" }, actor);
    task.create({ project_id: app.id, title: "Hominin" }, actor);

    const result = activity.getAll({ changedText: ["hominin", "hominin"], includeMatches: true });
    expect(result.events).toHaveLength(1);
    expect(result.matchesByEventId!.get(result.events[0]!.id)).toHaveLength(1);
  });
});

test("changed text combines with the task, session and action filters and paginates", () => {
  withTestStore(() => {
    const app = project.create({ key: "APP" }, actor);
    const first = task.create({ project_id: app.id, title: "Draft one" }, actor);
    const second = task.create(
      { project_id: app.id, title: "Draft two" },
      { ...actor, sessionId: "Session" },
    );
    task.edit({ taskKey: first.key, title: "Draft one, final draft" }, actor);

    expect(activity.getAll({ changedText: ["draft"], taskKey: second.key }).events).toEqual([
      newestEvent(second.key),
    ]);
    expect(activity.getAll({ changedText: ["draft"], sessionId: "Session" }).events).toEqual([
      newestEvent(second.key),
    ]);
    expect(activity.getAll({ changedText: ["draft"], actions: ["edit"] }).events).toEqual([
      newestEvent(first.key),
    ]);

    const all = activity.getAll({ changedText: ["draft"] }).events;
    expect(all).toHaveLength(3);
    const page = activity.getAll({ changedText: ["draft"], limit: 2 });
    expect(page.events).toEqual(all.slice(0, 2));
    expect(page.hasMore).toBe(true);
    const rest = activity.getAll({
      changedText: ["draft"],
      limit: 2,
      startingAfter: page.nextCursor,
    });
    expect(rest).toEqual({ events: all.slice(2), hasMore: false });
  });
});

test("matches name the field and change, with an excerpt around the first hit", () => {
  withTestStore(() => {
    const app = project.create({ key: "APP" }, actor);
    const item = task.create(
      { project_id: app.id, title: "Hominin", description: "Pick hominin or hominin." },
      actor,
    );
    const added = comment.create({ taskKey: item.key, text: "Hominin is long." }, actor);
    comment.delete({ commentKey: added.key }, actor);

    const result = activity.getAll({ changedText: ["hominin"], includeMatches: true });
    const matchesOf = (event: Activity) => result.matchesByEventId!.get(event.id);
    const [deleted, commented, created] = result.events;
    expect(matchesOf(created!)).toEqual([
      {
        field: "title",
        query: "hominin",
        change: "added",
        snippet: "Hominin",
        highlights: [[0, 7]],
      },
      {
        field: "description",
        query: "hominin",
        change: "added",
        snippet: "Pick hominin or hominin.",
        highlights: [
          [5, 12],
          [16, 23],
        ],
      },
    ]);
    expect(matchesOf(commented!)).toEqual([
      {
        field: "comment",
        comment_key: added.key,
        query: "hominin",
        change: "added",
        snippet: "Hominin is long.",
        highlights: [[0, 7]],
      },
    ]);
    expect(matchesOf(deleted!)).toEqual([
      {
        field: "comment",
        comment_key: added.key,
        query: "hominin",
        change: "removed",
        snippet: "Hominin is long.",
        highlights: [[0, 7]],
      },
    ]);
    expect(activity.getAll({ changedText: ["hominin"] }).matchesByEventId).toBeUndefined();
  });
});

test("queries are validated as task search queries are", () => {
  withTestStore(() => {
    for (const query of ["", "   ", "a\u{E000}b"]) {
      expect(() => activity.getAll({ changedText: [query] })).toThrow(InputValidationError);
      expect(() => activity.follow({ changedText: [query] })).toThrow(InputValidationError);
    }
  });
});

test("a follower applies changed text to what other connections commit", () => {
  withTestStore((directory) => {
    project.create({ key: "APP" }, actor);
    const follower = activity.follow({ changedText: ["hominin"], includeMatches: true });
    const db = new Database(join(directory, "data", "zinn.sqlite"));
    try {
      const insert = db.query(
        "INSERT INTO activity (id, created_at, actor_name, actor_kind, entity_type, entity_id, action, changes) VALUES (?, 1, 'Other process', 'agent', 'task', 'task-id', 'edit', ?)",
      );
      insert.run(
        "01900000-0000-7000-8000-000000000001",
        JSON.stringify({ description: ["Old", "New hominin"] }),
      );
      insert.run(
        "01900000-0000-7000-8000-000000000002",
        JSON.stringify({ description: ["Old", "Unrelated"] }),
      );
    } finally {
      db.close();
    }

    const polled = follower.poll();
    if ("stopped" in polled) {
      throw new Error(`The follower stopped: ${polled.stopped}`);
    }
    expect(polled.events.map((event) => event.id)).toEqual([
      "01900000-0000-7000-8000-000000000001",
    ]);
    expect(polled.matchesByEventId?.get(polled.events[0]!.id)).toEqual([
      {
        field: "description",
        query: "hominin",
        change: "added",
        snippet: "New hominin",
        highlights: [[4, 11]],
      },
    ]);
  });
});
