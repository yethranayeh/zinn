import type { Views, ViewsState } from "./views.ts";

import { expect, test } from "bun:test";

import { views as cliViews } from "../../../../packages/cli/src/views.ts";
import { parseActivitySessionMatch } from "./cli-features.ts";
import { CLAIM_GLYPH } from "./options.ts";
import {
  CLEAR_PRIORITY_LABEL,
  FIRST_VIEWS_CLI_VERSION,
  parseViews,
  priorityWord,
  relationWord,
  resolveClaimGlyphs,
} from "./views.ts";

const manifest = (views: unknown, version = "0.47.0") =>
  JSON.stringify({ manifestVersion: 1, cli: { version }, views });

function readyViews() {
  const state = parseViews(manifest(cliViews));
  if (state.kind !== "ready") {
    throw new Error(`expected a readable description, got ${state.kind}`);
  }
  return state.views;
}

test("reads the task detail description the CLI publishes, in its order", () => {
  const views = readyViews();
  expect(views.sections.map((section) => section.id)).toEqual(
    cliViews.taskDetail.sections.map((section) => section.id),
  );
  expect(views.sections.find((section) => section.id === "history")?.onRequest).toBe(true);
  expect(views.claimHolder.thisSession).toEqual(cliViews.glyphs.claimHolder.thisSession);
});

test("labels every relation type and direction with the CLI's words", () => {
  const views = readyViews();
  for (const [type, words] of Object.entries(cliViews.words.relations)) {
    if (typeof words === "string") {
      expect(relationWord(views, type, null)).toBe(words);
      continue;
    }
    expect(relationWord(views, type, "outgoing")).toBe(words.outgoing);
    expect(relationWord(views, type, "incoming")).toBe(words.incoming);
  }
  expect(relationWord(views, "blocks", "outgoing")).toBe("blocks");
});

test("words priorities from the description and keeps unknown ones capitalized", () => {
  const views = readyViews();
  for (const [priority, words] of Object.entries(cliViews.words.priorities)) {
    expect(priorityWord(views, priority)).toBe(words.word);
  }
  expect(priorityWord(views, "someday")).toBe("Someday");
});

test("ignores unknown fields, sections and roles in a known major version", () => {
  const extended = {
    ...cliViews,
    version: "1.4",
    extra: true,
    taskDetail: {
      sections: [
        ...cliViews.taskDetail.sections,
        { id: "attachments", rank: 2, heading: "Attachments", items: [{ role: "size", rank: 1 }] },
      ],
    },
  };
  const state = parseViews(manifest(extended));
  expect(state.kind).toBe("ready");
});

test("an older CLI without the description is incompatible and names the CLI release to use", () => {
  const state = parseViews(manifest(undefined, "0.46.0"));
  expect(state.kind).toBe("incompatible");
  expect(state.kind === "incompatible" && state.error).toContain(FIRST_VIEWS_CLI_VERSION);
});

test("an unknown major version is incompatible", () => {
  expect(parseViews(manifest({ ...cliViews, version: "2.0" })).kind).toBe("incompatible");
});

test("output that is not JSON is an error, not an incompatible CLI", () => {
  expect(parseViews("not json").kind).toBe("error");
});

test("reads the task edit priority choices from the same capabilities output", () => {
  const raw = JSON.stringify({
    manifestVersion: 1,
    cli: { version: "0.47.0" },
    commands: [
      {
        path: ["task", "edit"],
        input: {
          options: {
            priority: {
              type: "string",
              value: {
                kind: "enum",
                name: "priority",
                choices: ["low", "high", "none"],
              },
            },
          },
        },
      },
    ],
    views: cliViews,
  });
  const state = parseViews(raw);
  expect(state.kind).toBe("ready");
  if (state.kind !== "ready") {
    return;
  }
  expect(state.views.editPriorities).toEqual([
    { value: "low", label: "Low", clears: false },
    { value: "high", label: "High", clears: false },
    { value: "none", label: CLEAR_PRIORITY_LABEL, clears: true },
  ]);
});

test("views without a task edit command have no priority choices", () => {
  expect(readyViews().editPriorities).toEqual([]);
});

const activityCapabilities = (session: unknown) => ({
  manifestVersion: 1,
  cli: { version: "0.50.0" },
  commands: [
    {
      path: ["activity", "list"],
      input: { options: { session } },
    },
  ],
});

test("detects the wider activity session match from the session value name", () => {
  const withMatch = activityCapabilities({
    type: "string",
    value: { kind: "text", name: "id|@me" },
  });
  expect(parseActivitySessionMatch(withMatch)).toBe(true);
});

test("an older or malformed activity list command has no wider session match", () => {
  const older = activityCapabilities({
    type: "string",
    value: { kind: "text", name: "text" },
  });
  expect(parseActivitySessionMatch(older)).toBe(false);
  expect(parseActivitySessionMatch({})).toBe(false);
  expect(parseActivitySessionMatch(null)).toBe(false);
  expect(parseActivitySessionMatch({ commands: "nope" })).toBe(false);
  expect(parseActivitySessionMatch({ commands: [{ path: ["activity", "list"] }] })).toBe(false);
  expect(parseActivitySessionMatch(activityCapabilities("nope"))).toBe(false);
});

const viewsState = (over: Partial<Views> = {}): ViewsState => ({
  kind: "ready",
  views: { ...readyViews(), ...over },
});

test("resolves the sidebar claim glyphs from a ready views description", () => {
  const state = viewsState({
    claimHolder: {
      thisSession: { glyph: "★", words: "this session" },
      otherHolder: { glyph: "☆", words: "another holder" },
    },
  });
  expect(resolveClaimGlyphs(state)).toEqual({
    glyphs: { mine: "★", theirs: "☆" },
    fallback: [],
  });
});

test("falls back to the static claim glyphs without a readable description", () => {
  expect(resolveClaimGlyphs(undefined)).toEqual({
    glyphs: CLAIM_GLYPH,
    fallback: ["mine", "theirs"],
  });
  expect(resolveClaimGlyphs({ kind: "incompatible", error: "older CLI" })).toEqual({
    glyphs: CLAIM_GLYPH,
    fallback: ["mine", "theirs"],
  });
  expect(resolveClaimGlyphs({ kind: "error", error: "not JSON" })).toEqual({
    glyphs: CLAIM_GLYPH,
    fallback: ["mine", "theirs"],
  });
});

test("falls back per mark when one claim glyph is absent", () => {
  expect(
    resolveClaimGlyphs(
      viewsState({ claimHolder: { otherHolder: { glyph: "☆", words: "another holder" } } }),
    ),
  ).toEqual({
    glyphs: { mine: CLAIM_GLYPH.mine, theirs: "☆" },
    fallback: ["mine"],
  });
  expect(
    resolveClaimGlyphs(
      viewsState({ claimHolder: { thisSession: { glyph: "★", words: "this session" } } }),
    ),
  ).toEqual({
    glyphs: { mine: "★", theirs: CLAIM_GLYPH.theirs },
    fallback: ["theirs"],
  });
});

test("treats an empty or whitespace-only claim glyph as malformed", () => {
  for (const glyph of ["", "   ", "\t\n"]) {
    expect(
      resolveClaimGlyphs(
        viewsState({
          claimHolder: {
            thisSession: { glyph, words: "this session" },
            otherHolder: { glyph, words: "another holder" },
          },
        }),
      ),
    ).toEqual({ glyphs: CLAIM_GLYPH, fallback: ["mine", "theirs"] });
  }
});

test("the CLI's claim glyphs match the sidebar glyphs", () => {
  const resolved = resolveClaimGlyphs(viewsState());
  expect(resolved.glyphs).toEqual({
    mine: cliViews.glyphs.claimHolder.thisSession.glyph,
    theirs: cliViews.glyphs.claimHolder.otherHolder.glyph,
  });
  expect(resolved.fallback).toEqual([]);
});
