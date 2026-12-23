import type { Actor } from "../index";

import { expect, test } from "bun:test";

import { activity, matchClaimHolder, project } from "../index";
import * as dbActivity from "./db/activity";
import { withTestStore } from "./testing";

const kinds = ["agent", "human"] as const;
const names = [null, "worker", "Worker", "alice"];
// "shared" is both a session ID and a thread ID, so comparing the wrong pair shows.
const sessionIds = [null, "session-a", "session-b", "shared"];
const threadIds = [null, "thread-a", "thread-b", "shared"];

/** Every combination of identity fields */
const identities = kinds.flatMap((kind) =>
  names.flatMap((name) =>
    sessionIds.flatMap((sessionId) =>
      threadIds.map((threadId) => ({ kind, name, sessionId, threadId })),
    ),
  ),
);

/** Records one event for each combination and returns them newest first */
function recordEveryIdentity() {
  const owner: Actor = { kind: "human", name: "Setup", email: null };
  project.create({ key: "APP" }, owner);
  const { id: _id, ...template } = activity.getAll().events[0]!;

  return identities
    .map(({ kind, name, sessionId, threadId }, index) =>
      dbActivity.create({
        ...template,
        created_at: template.created_at + 1 + index,
        actor_kind: kind,
        actor_name: name,
        actor_session_id: sessionId,
        actor_thread_id: threadId,
      }),
    )
    .toReversed();
}

test("ZINN-756: an actor selects exactly the events matchClaimHolder gives it, for every recorded identity", () => {
  withTestStore(() => {
    const events = recordEveryIdentity();
    // A person always has a name.
    const actors = identities.filter(({ kind, name }) => kind === "agent" || name !== null);
    let selectedCount = 0;

    for (const identity of actors) {
      const actor: Actor = { ...identity, email: null };
      const expected = events.filter((event) => matchClaimHolder(event, actor) === "holder");
      const description = JSON.stringify(identity);

      expect(activity.getAll({ sessionId: actor }).events, description).toEqual(expected);
      expect(activity.getAll({ sessionId: actor, limit: 2 }).events, description).toEqual(
        expected.slice(0, 2),
      );
      selectedCount += expected.length;
    }
    expect(selectedCount).toBeGreaterThan(actors.length);
  });
});

test("ZINN-756: an ID selects events by their session, else by their thread", () => {
  withTestStore(() => {
    const events = recordEveryIdentity();

    for (const id of ["session-a", "thread-a", "shared", "Shared", "absent"]) {
      expect(activity.getAll({ sessionId: id }).events, id).toEqual(
        events.filter((event) => (event.actor_session_id ?? event.actor_thread_id) === id),
      );
    }

    const actor: Actor = {
      kind: "agent",
      name: "worker",
      email: null,
      sessionId: "session-a",
      threadId: "thread-a",
    };
    expect(activity.getAll({ sessionId: actor, threadId: "thread-b" }).events).toEqual(
      events.filter(
        (event) => event.actor_session_id === "session-a" && event.actor_thread_id === "thread-b",
      ),
    );
    expect(() => activity.getAll({ sessionId: { ...actor, sessionId: "" } })).toThrow();
  });
});
