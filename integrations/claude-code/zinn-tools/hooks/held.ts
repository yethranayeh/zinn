// The notes about held tasks (option heldTaskNotes): when to look, and how the note reaches the model.
// lib/held.ts decides what counts as news and how it reads.
import type { Change, HeldNoteMode, HeldTask, Read } from "../lib/held";
import type { EngineInterface, On } from "claude-code";

import {
  CHANGES_PER_PAGE,
  canChangeHeld,
  changesArgv,
  heldArgv,
  mergeHeld,
  newsOf,
  noteText,
  readChanges,
  readHeld,
} from "../lib/held";
import { zinnEnv } from "./client";

const PLUGIN_NAME = "zinn-tools";
/** The time between two checks while the agent works. */
const CHECK_MS = 30_000;
/** The longest time between two checks while the agent is idle. */
const IDLE_CHECK_MAX_MS = 10 * 60_000;
/** An idle agent is started once the newest change is this old, so that several quick changes start one turn. */
const SETTLE_MS = 10_000;
/** Each check also reads this far back, for a change that was committed while the last check was reading. */
const OVERLAP_MS = 60_000;
/** The longest a CLI read may take. A prompt waits for the check it starts. */
const READ_TIMEOUT_MS = 3000;

type CheckReason = "timer" | "prompt" | "zinn-command";

// Module variables: a hot reload starts them over and session.start runs again.
let sessionId: string | null = null;
let held: ReadonlyArray<HeldTask> = [];
/** IDs of the changes the agent was already told about. */
let told = new Set<string>();
/** True once a claim ran out. Any later change by the session to that task revives the claim. */
let hasLapsed = false;
/** True once the CLI refused an option these reads need. The feature then stays off until the plugin loads again. */
let isCliTooOld = false;
/** True until a check that must read the held tasks again has finished. */
let mustReadHeld = false;
let hasSettled = false;
let sinceCheckMs = 0;
let gapMs = CHECK_MS;
let queue: Promise<void> = Promise.resolve();

async function read<Row>(
  $: EngineInterface,
  argv: Array<string>,
  parse: (run: Awaited<ReturnType<EngineInterface["process"]["run"]>>) => Read<Row>,
): Promise<Array<Row> | null> {
  const run = await $.process
    .run(argv, { timeoutMs: READ_TIMEOUT_MS, env: await zinnEnv($, "held") })
    .catch(() => null);
  const answer = run === null ? null : parse(run);
  if (answer === null || !answer.ok) {
    isCliTooOld = answer?.why === "old-cli";
    return null;
  }
  return answer.rows;
}

/** Everything others changed since `since`, newest first, or null when a read failed. */
async function readAllChanges(
  $: EngineInterface,
  id: string,
  since: number,
  taskIds: ReadonlyArray<string>,
) {
  const all: Array<Change> = [];
  for (;;) {
    const lastId: string | null = all.at(-1)?.id ?? null;
    const page: Array<Change> | null = await read(
      $,
      changesArgv(id, since, taskIds, lastId),
      readChanges,
    );
    if (page === null) {
      return null;
    }
    all.push(...page);
    if (page.length < CHANGES_PER_PAGE) {
      return all;
    }
  }
}

/** The IDs of the changes this conversation was told about, kept in its transcript so that a resume has them. */
async function readTold($: EngineInterface): Promise<Set<string>> {
  const rows = await $.session.messages({ name: "zinn-tools.told" }).catch(() => []);
  const ids = Array.isArray(rows)
    ? rows.flatMap((row) => (row as { data?: { ids?: Array<string> } }).data?.ids ?? [])
    : [];
  return new Set(ids);
}

/** Adds the note to the conversation. The model reads it with its next request, and no turn starts. */
async function addNote($: EngineInterface, text: string): Promise<void> {
  await $.session.append({ message: { type: "user", content: [{ type: "text", text }] } });
}

/**
 * Gives the model the note. In wake mode an idle agent starts a turn to read it. While the person has text in the
 * prompt, the note waits for their message instead.
 */
async function deliver(
  $: EngineInterface,
  mode: HeldNoteMode,
  status: Status,
  text: string,
): Promise<void> {
  const canStartTurn = mode === "wake" && (await $.prompt.read()).text === "";
  if (!canStartTurn) {
    await addNote($, text);
    return;
  }
  // While a turn runs, `wait: false` lets the note enter it at its next step. If that turn ends first, the note
  // starts the next one. Not awaited: the call resolves only when the model gets the note.
  $.prompt
    .submit(status === "idle" ? { text } : { text, wait: false })
    .catch(() => addNote($, text).catch(() => undefined));
}

type Status = "busy" | "waiting" | "idle";

/** What the session does now. It is `waiting` while a question to the person is open. */
async function readStatus($: EngineInterface): Promise<Status> {
  return (await $.session.info()).state?.status ?? "idle";
}

/** Reads what others changed on the held tasks and tells the agent about it once. */
async function check($: EngineInterface, mode: HeldNoteMode, reason: CheckReason): Promise<void> {
  if (isCliTooOld) {
    return;
  }
  sinceCheckMs = 0;
  if (reason !== "timer") {
    gapMs = CHECK_MS;
  }
  const id = await $.session.id();
  if (id !== sessionId) {
    sessionId = id;
    held = [];
    hasLapsed = false;
    mustReadHeld = true;
    told = await readTold($);
  }

  const startedAt = Math.floor(await $.clock.now());
  const before = held;
  const hasExpired = before.some((task) => task.expiresAt <= startedAt);
  mustReadHeld ||= hasExpired || reason === "zinn-command";
  let now = before;
  if (mustReadHeld) {
    const rows = await read($, heldArgv(id), readHeld);
    if (rows === null) {
      return;
    }
    now = mergeHeld(before, rows);
    hasLapsed ||= hasExpired;
  }
  const heldNow = new Set(now.map((task) => task.id));
  // A task that is no longer held is read once more, for changes from the time it was.
  const watched = [...now, ...before.filter((task) => !heldNow.has(task.id))];
  held = watched;
  if (watched.length === 0) {
    mustReadHeld = false;
    return;
  }

  const since = Math.min(...watched.map((task) => task.readFrom));
  const changes = await readAllChanges(
    $,
    id,
    since,
    watched.map((task) => task.id),
  );
  if (changes === null) {
    return;
  }
  const news = newsOf(watched, heldNow, changes, told, id);
  const newIds = news.flatMap((task) => task.changes.map((change) => change.id));
  const newestAt = Math.max(...news.flatMap((task) => task.changes.map((c) => c.created_at)));
  const isStillChanging = newIds.length > 0 && startedAt - newestAt < SETTLE_MS;
  const status = await readStatus($);
  // A prompt is about to start a turn, so its note is only added.
  const deliveryMode = reason === "prompt" ? "next-turn" : mode;
  const wouldWake = deliveryMode === "wake" && status === "idle";
  if (wouldWake && isStillChanging && !hasSettled) {
    hasSettled = true;
    $.clock.after(SETTLE_MS, () => {
      void enqueue($, mode, "timer");
    });
    return;
  }
  hasSettled = false;

  const text = noteText(news);
  if (text !== null) {
    await deliver($, deliveryMode, status, text);
    for (const changeId of newIds) {
      told.add(changeId);
    }
    // A row without text: nothing is drawn and the model never reads it.
    await $.session.append({
      message: { type: "system", name: "zinn-tools.told", content: [], data: { ids: newIds } },
    });
  }
  mustReadHeld = false;
  const stillHeld = new Set(news.filter((task) => task.isHeld).map((task) => task.id));
  held = now
    .filter((task) => stillHeld.has(task.id))
    .map((task) => ({ ...task, readFrom: Math.max(task.readFrom, startedAt - OVERLAP_MS) }));
}

/** Runs one check after the ones already asked for. Never rejects. */
function enqueue($: EngineInterface, mode: HeldNoteMode, reason: CheckReason): Promise<void> {
  queue = queue.then(() => check($, mode, reason)).catch(() => undefined);
  return queue;
}

/** The timer: every CHECK_MS while the agent works. In wake mode also while it is idle, less and less often. */
async function onTick($: EngineInterface, mode: HeldNoteMode): Promise<void> {
  if (isCliTooOld) {
    return;
  }
  const hasSwitched = (await $.session.id()) !== sessionId;
  if (held.length === 0 && !hasSwitched) {
    return;
  }
  sinceCheckMs += CHECK_MS;
  if ((await readStatus($)) === "busy") {
    gapMs = CHECK_MS;
  } else if (mode === "next-turn") {
    return; // the next prompt starts a check
  }
  if (sinceCheckMs >= gapMs) {
    gapMs = Math.min(gapMs * 2, IDLE_CHECK_MAX_MS);
    await enqueue($, mode, "timer");
  }
}

/** The hooks of the feature. register.ts calls startHeldNotes from its own session.start hook. */
export function registerHeldNotes(on: On, mode: HeldNoteMode): void {
  on("prompt.submit", async ($, e, next) => {
    const isOwnNote = e.origin.kind === "plugin" && e.origin.name === PLUGIN_NAME;
    const startsTurn = e.turnId === undefined && !isOwnNote;
    if (startsTurn && (held.length > 0 || (await $.session.id()) !== sessionId)) {
      await enqueue($, mode, "prompt");
    }
    return next(e);
  }).catch(($, e, next) => next(e));

  on("tool.call", { tool: /^(?:Bash|PowerShell)$/ }, async ($, e, next) => {
    const result = await next(e);
    const command = (e as { command?: unknown }).command;
    if (typeof command === "string" && canChangeHeld(command, hasLapsed)) {
      // After the hook has returned, so the tool call is not held up.
      $.clock.after(0, () => {
        void enqueue($, mode, "zinn-command");
      });
    }
    return result;
  }).catch(($, e, next) => next(e));
}

/** Reads the held tasks once and starts the timer. */
export function startHeldNotes($: EngineInterface, mode: HeldNoteMode): void {
  $.clock.after(0, () => {
    void enqueue($, mode, "timer");
  });
  $.clock.every(CHECK_MS, () => {
    void onTick($, mode).catch(() => undefined);
  });
}
