import type { Views } from "../lib/cli-views";
import type { Row } from "../lib/pane/layouts";

// The claim holder's session in the pane: the row it draws and the command a press runs. Pure.
import { test, expect } from "claude-code/testing";

import { claimOf, claimSessionOf } from "../lib/claims";
import { parseViews } from "../lib/cli-views";
import { rowText, taskRows } from "../lib/pane/layouts";
import { resumeArgv, resumeNotice } from "../lib/pane/resume";
import { parseTask } from "../lib/pane/task";
import { claimJson, HOUR } from "./fixtures";
import { CAPABILITIES, TASK } from "./pane-fixtures";

const V = (parseViews(JSON.stringify(CAPABILITIES)) as { ok: true; views: Views }).views;
const ME = "b7e1c0de-0000-4000-8000-00000000c1a1";
const OTHER = "ses_other";
/** 2026-10-19T09:00:00Z. */
const NOW = Date.UTC(2026, 9, 19, 9, 0, 0);

const rows = (
  claim: object | null,
  o: { canResume?: boolean; me?: string | null; views?: Views } = {},
): Array<Row> =>
  taskRows(parseTask(JSON.stringify({ ...TASK, claim })), {
    width: 100,
    views: o.views ?? V,
    claims: { me: o.me === undefined ? ME : o.me, now: NOW },
    ...(o.canResume === undefined ? {} : { canResume: o.canResume }),
  });
const sessionRows = (rs: Array<Row>): Array<Row> =>
  rs.filter((r) => r.kind === "resume" || rowText(r).includes("Holder's session"));

test("claim session: the label and the id from the views description", () => {
  const found = sessionRows(rows(claimJson(OTHER, NOW + HOUR)));
  expect(found.map(rowText)).toEqual([`Holder's session: ${OTHER}`]);
  expect(found[0]?.kind).toBe("line"); // not pressable without Rex
});

test("claim session: no line without a claim, a recorded session, or the item in the views", () => {
  expect(sessionRows(rows(null, { canResume: true }))).toEqual([]);
  expect(
    sessionRows(
      rows({ ...claimJson(OTHER, NOW + HOUR), actor_session_id: null }, { canResume: true }),
    ),
  ).toEqual([]);
  expect(
    sessionRows(
      rows({ ...claimJson(OTHER, NOW + HOUR), actor_session_id: "" }, { canResume: true }),
    ),
  ).toEqual([]);
  const without: Views = {
    ...V,
    sections: V.sections.map((s) => ({
      ...s,
      items: s.items.filter((i) => i.role !== "claimSession"),
    })),
  };
  expect(
    sessionRows(rows(claimJson(OTHER, NOW + HOUR), { canResume: true, views: without })),
  ).toEqual([]);
});

test("claim session: a thread stands in when the claim records no session, as the CLI shows it", () => {
  const claim = {
    ...claimJson(OTHER, NOW + HOUR),
    actor_session_id: null,
    actor_thread_id: "thread-9",
  };
  expect(claimSessionOf(claimOf(claim))).toBe("thread-9");
  expect(claimSessionOf(claimOf({ ...claim, actor_session_id: "ses_a" }))).toBe("ses_a");
  expect(claimSessionOf(claimOf(claimJson(OTHER, NOW + HOUR)))).toBe(OTHER);
  expect(claimSessionOf(null)).toBeNull();
  expect(sessionRows(rows(claim, { canResume: true })).map(rowText)).toEqual([
    "Holder's session: thread-9",
  ]);
});

test("claim session: pressable for another holder when Rex can open it, plain text for this session or otherwise", () => {
  const theirs = sessionRows(rows(claimJson(OTHER, NOW + HOUR), { canResume: true }));
  expect(theirs).toHaveLength(1);
  expect(theirs[0]).toMatchObject({ kind: "resume", task: "ZCC-8", session: OTHER });
  expect(theirs.map(rowText)).toEqual([`Holder's session: ${OTHER}`]);
  // An expired claim records the same session, and it can still be opened.
  expect(
    sessionRows(rows(claimJson(OTHER, NOW - 60_000, "expired"), { canResume: true }))[0]?.kind,
  ).toBe("resume");
  // The claim is this session's own: nothing to open.
  expect(sessionRows(rows(claimJson(ME, NOW + HOUR), { canResume: true }))[0]?.kind).toBe("line");
  // Outside Rex or on a surface that cannot press: plain text.
  expect(sessionRows(rows(claimJson(OTHER, NOW + HOUR), { canResume: false }))[0]?.kind).toBe(
    "line",
  );
  // This session's own id unknown: the claim is not known to be its own.
  expect(sessionRows(rows(claimJson(ME, NOW + HOUR), { canResume: true, me: null }))[0]?.kind).toBe(
    "resume",
  );
});

test("resume: the argv is rex do with the task and the session, by argv and not a shell string", () => {
  expect(resumeArgv("ZCC-8", "ses_other")).toEqual([
    "rex",
    "do",
    "zinn_resume_session",
    "task=ZCC-8",
    "session=ses_other",
  ]);
});

test("resume: the session database goes as dir, and no dir for the default database", () => {
  expect(resumeArgv("ZCC-8", "ses_other", null)).toEqual([
    "rex",
    "do",
    "zinn_resume_session",
    "task=ZCC-8",
    "session=ses_other",
  ]);
  expect(resumeArgv("ZCC-8", "ses_other", "/tmp/zinn db")).toEqual([
    "rex",
    "do",
    "zinn_resume_session",
    "task=ZCC-8",
    "session=ses_other",
    "dir=/tmp/zinn db",
  ]);
});

test("resume notice: none when the session opened or was focused; a short one for a refusal, a failed run or an unreadable answer", () => {
  const ran = (stdout: string, exitCode = 0, stderr = "") =>
    resumeNotice("ZCC-8", "ses_other", { exitCode, stdout, stderr });
  expect(ran('{"resumed":true,"session":"ses_other","task":"ZCC-8","focused":false}')).toBeNull();
  expect(ran('{"resumed":true,"focused":true}')).toBeNull();
  expect(ran('{"resumed":false,"reason":"unknown_session"}')).toContain("ses_other");
  expect(ran('{"resumed":false,"reason":"session_not_found"}')).toContain("no longer exists");
  expect(ran('{"resumed":false,"reason":"cancelled"}')).toContain("cancelled");
  expect(ran('{"resumed":false}')).toContain("did not open");
  expect(ran("{}")).toContain("did not open"); // anything but resumed = true did not open it
  expect(ran("not json")).toContain("JSON");
  const failed = ran("", 1, 'Error: no action named "zinn_resume_session".\nsecond line');
  expect(failed).toContain("no action named");
  expect(failed).not.toContain("second line");
  expect(ran("", 1)).toContain("exit 1");
});
