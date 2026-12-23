/**
 * Zinn task keys decorated in the Claude Code transcript
 *
 * This module and ./pane.tsx are the only code that calls `$`, hooks `on(...)` or builds elements.
 * Zero tokens: `ui.render` only. No tool, no prompt section, no `session.append`
 *
 * Reads the store by argv:
 *  `zinn task list --all --json --fields …`, at session.start and on `/zinn refresh`
 *
 * Its writes to a Zinn store are `zinn task heartbeat KEY` (option renewClaims) and `zinn task release KEY` (option
 * releaseClaims, off by default), both for this session's own claims.
 * Nothing under ~/.claude/
 */

import type { LeftHeld } from "../lib/claims";
import type { Config, EnvReads } from "../lib/config";
import type { KeyMap, Mention } from "../lib/keys";
import type { Fault, RenderRecord } from "../lib/log";
import type { ClaimCtx, Plan } from "../lib/plan";
import type { KeyMapState, MapFault } from "../lib/state";
import type { Span } from "../lib/style";
import type { HeartbeatResult, ReleaseResult, ViewResult } from "../lib/watch";
import type { ZinnKeysMap } from "../types/index";
import type {
  EngineInterface,
  NextBudget,
  On,
  PluginOptions,
  SessionStartInput,
  RenderElement,
  RenderInput,
  Timer,
} from "claude-code";

import {
  alertId,
  alertsFor,
  alertText,
  claimedAway,
  claimToastText,
  dueAlerts,
  endNoticeText,
  footerClaimSpans,
  heldKeys,
  isLeftHeldOver,
  LEFT_HELD_PREFIX,
  leftHeldOf,
  nextAlertAt,
  nextExpiry,
  releaseTimeoutMs,
  renewalsDue,
  renewFailText,
  stillHeld,
} from "../lib/claims";
import { parseConfig } from "../lib/config";
import { KEY_MAP_FIELDS, findMentions, parseTaskList } from "../lib/keys";
import {
  appendCapped,
  faultText,
  footerLabelText,
  hasFooterLabel,
  logDirFor,
  logFileFor,
  pinnedStatus,
  renderLine,
  stats,
  statusText,
} from "../lib/log";
import { planFor, UNDER_INDENT } from "../lib/plan";
import { failureReason, runFault, toState } from "../lib/state";
import { restartVerdict, versionCheckApplies } from "../lib/version";
import {
  applyViews,
  changedColumns,
  sortChanges,
  classify,
  newestActivityId,
  readHeartbeat,
  readRelease,
  readView,
  toastText,
} from "../lib/watch";
import { VERSION, zinnEnv } from "./client";
import { sessionDatabase, setSessionDatabase } from "./database";
import { showKey } from "./pane";
import { viewsNow, viewsProblem } from "./views";

// The state contract (types/index.d.ts) and the shape lib/state.ts builds must be the same type.
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const CONTRACT_MATCHES: Equal<KeyMapState, ZinnKeysMap> = true;
void CONTRACT_MATCHES;

// Every task, narrowed to the fields the key map reads, so the output stays under Claude Code's 4 MiB cap.
const ZINN_ARGV = [
  "zinn",
  "task",
  "list",
  "--all",
  "--json",
  "--fields",
  KEY_MAP_FIELDS.join(","),
] as const;
const ACTIVITY_ARGV = ["zinn", "activity", "list", "--limit", "1", "--json"] as const;
const COMMAND = "zinn";
const TICK_MS = 2000;
const FILE_LINES = 20000;
const SEEN_MAX = 500;
const MAP_REF = { plugin: "zinn", key: "map" } as const;
/** A legend is redrawn this long after the first claim it shows runs out. */
const EXPIRY_REDRAW_MS = 1000;
/** A claim notice is given this long after its moment, so a timer that fires early finds it due. */
const ALERT_SLACK_MS = 20;
/** How long one claim write (a heartbeat or a release) may run. */
const CLAIM_WRITE_TIMEOUT_MS = 5000;
/** The longest gap the idle poll grows to. */
const IDLE_MAX_GAP_MS = 10 * 60_000;

type Dollar = EngineInterface;
type Comp = "AssistantMessage" | "UserMessage";
type MsgEvent = RenderInput<"AssistantMessage"> | RenderInput<"UserMessage">;
type NextFn = (e: MsgEvent) => Promise<RenderElement>;

// Module variables: a hot reload starts them over and session.start runs again.
let cfg: Config | null = null;
let map: KeyMap | null = null;
let mapNote = "key map loading";
let restartPrefix = "";
let logPath: string | null = null;
let pending: Array<string> = [];
let ownTimes: Array<number> = [];
let decorated = 0;
let lastStatus: string | null = null; // null: nothing sent yet, so the first call always reaches the engine
let lastProblem = false;
// Faults by source, for the pinned line. Null: none.
let mapFault: MapFault | null = null;
let logFault: Fault | null = null;
let restartFault: Fault | null = null;
let invalidateQueued = false;
let loading: Promise<string> | null = null;
// The live key map. Module variables, so a hot reload starts them over.
let wantFull = false;
let wantKeys = new Set<string>();
/** Keys the pane wrote to, for the next round to read. */
let wantReread = new Set<string>();
/** Moves made in the pane that no round has seen yet: the key and the column moved to. */
const paneMoves = new Map<string, string>();
let draining: Promise<void> | null = null;
let lastActivity: string | null = null;
let polling = false;
// The poll slows while the session is idle: each check without a sign of use doubles the gap to the next.
let pollOn = false;
let pollPeriodMs = 0;
let pollGapMs = 0;
let sinceCheckMs = 0;
const seen = new Map<string, { text: string; at: number }>();
// Keys this session's messages named, for the claim toast. Capped like `seen`.
const mentioned = new Set<string>();
// When the armed claim-expiry redraw fires. Null: none armed.
let expiryAt: number | null = null;
// Keys this session holds, for the footer label. Kept current wherever the map or the clock changes them.
let held: Array<string> = [];
// The claim notices: the timer to the next one, those already given, and when this load began.
let alertTimer: Timer | null = null;
const alertsDone = new Set<string>();
let startedAt = 0;
// Claim renewal: whether the main loop's current turn ran a tool, a round in flight, and keys no longer renewed.
let toolRan = false;
let renewing = false;
const renewStopped = new Set<string>();
// The id of the conversation /clear ended.
let clearedId: string | null = null;
const t0 = typeof performance === "undefined" ? 0 : performance.now();
const now = (): number => (typeof performance === "undefined" ? 0 : performance.now()) - t0;
const errText = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).slice(0, 160);
/** An environment value, trimmed. Null when unset or blank. */
const clean = (v: string | undefined): string | null =>
  v !== undefined && v.trim() !== "" ? v.trim() : null;

/** The fault the pinned line states: the most important one, as the engine not being the installed one stops everything. */
function faultNow(): Fault | null {
  const views = viewsProblem();
  return (
    restartFault ??
    mapFault ??
    (views === null ? null : { kind: "views", message: views }) ??
    logFault
  );
}
/** A fault the person should read: the engine is not the installed one, the key map did not load, the log failed. */
const hasProblem = (): boolean => faultNow() !== null;
const statusNow = () => ({
  look: cfg?.look ?? "off",
  enabled: cfg?.enabled ?? true,
  mapNote,
  viewsNote: viewsProblem() ?? "",
  restart: restartPrefix,
  own: stats(ownTimes),
  decorated,
});

/**
 * The pinned line and the footer label. The line is pinned only while there is a fault (option `statusLine`):
 * the engine draws a pinned line as a notice, so a line that says "all is well" reads as a warning. What says
 * "loaded" is the dim `zinn` among the footer's mode labels. `/zinn` alone says the rest in a toast.
 */
function setStatus($: Dollar): void {
  const fault = faultNow();
  const problem = fault !== null;
  const text = pinnedStatus(cfg?.statusLine ?? "problems", { ...statusNow(), fault }) ?? "";
  if (text !== lastStatus) {
    lastStatus = text;
    $.ui.status(text === "" ? undefined : text);
  }
  if (problem !== lastProblem) {
    lastProblem = problem;
    try {
      $.ui.invalidate("ui.render");
    } catch {
      /* the label shows the old state until the next redraw */
    }
  }
}

async function flush($: Dollar, extra: Array<string> = []): Promise<void> {
  setStatus($);
  const lines = [...pending, ...extra];
  pending = [];
  if (lines.length === 0 || logPath === null) {
    return;
  }
  try {
    const existing = (await $.fs.exists(logPath)) ? String(await $.fs.read(logPath)) : "";
    await $.fs.write(logPath, appendCapped(existing, lines, FILE_LINES));
  } catch (err) {
    logPath = null; // one failure stops the log. The transcript is never affected
    logFault = { kind: "log", detail: errText(err) };
    mapNote += ` (log off: ${errText(err)})`;
  }
}

/** One redraw of this plugin's message sites after `delayMs`; at most one queued. */
function queueInvalidate($: Dollar, delayMs: number): void {
  if (invalidateQueued) {
    return;
  }
  invalidateQueued = true;
  $.clock.after(Math.max(1, Math.ceil(delayMs)) + 20, () => {
    invalidateQueued = false;
    $.ui.invalidate("ui.render");
  });
}

/** Loads (or reloads) the key map. Never throws: a failure leaves no map and says why, once. */
async function loadMap($: Dollar): Promise<string> {
  const a = now();
  let error: string | null = null;
  let fault: MapFault | null = null;
  let line: Record<string, unknown>;
  try {
    const r = await $.process.run([...ZINN_ARGV], {
      timeoutMs: 5000,
      env: await zinnEnv($, "mentions"),
    });
    const ms = Math.round(now() - a);
    if (r.exitCode !== 0 || r.isStdoutTruncated) {
      error = failureReason(r);
      fault = runFault(r);
      line = { ev: "map", ok: false, ms, error };
    } else {
      try {
        const p0 = now();
        map = parseTaskList(r.stdout);
        void armExpiry($);
        void refreshHeld($);
        void armAlerts($);
        line = {
          ev: "map",
          ok: true,
          argv: ZINN_ARGV,
          ms,
          parseMs: Math.round((now() - p0) * 1000) / 1000,
          bytes: r.stdout.length,
          keys: map.keys.size,
          archived: map.archived,
          projects: map.projects.size,
        };
      } catch (err) {
        error = `bad JSON: ${errText(err)}`;
        fault = { kind: "json", detail: errText(err) };
        line = { ev: "map", ok: false, ms, error };
      }
    }
  } catch (err) {
    error = `zinn did not run: ${errText(err)}`;
    fault = { kind: "run", detail: errText(err) };
    line = { ev: "map", ok: false, ms: Math.round(now() - a), error };
  }
  if (error !== null) {
    map = null;
  }
  mapFault = fault;
  mapNote = map === null ? `no decorations (${error})` : `${map.keys.size} keys`;
  const at = new Date(await $.clock.now().catch(() => 0)).toISOString();
  await $.state
    .set(MAP_REF, toState(map, error === null ? at : null, ZINN_ARGV, error))
    .catch(() => undefined);
  return JSON.stringify(line);
}

/**
 * A claim runs out without a write to the store, so no refresh sees it. Redraw the legends just after the
 * earliest live claim in the map expires, then arm for the next one.
 */
async function armExpiry($: Dollar): Promise<void> {
  if (map === null) {
    return;
  }
  const at = await $.clock.now().catch(() => null);
  if (at === null) {
    return;
  }
  const next = nextExpiry(
    [...map.keys.values()].map((i) => i.claim),
    at,
  );
  if (next === null) {
    return;
  }
  const armedSooner = expiryAt !== null && expiryAt <= next;
  if (armedSooner) {
    return;
  }
  expiryAt = next;
  $.clock.after(next - at + EXPIRY_REDRAW_MS, () => {
    expiryAt = null;
    $.ui.invalidate("ui.render");
    void refreshHeld($);
    void armExpiry($);
  });
}

/**
 * The notices about this session's own claims (option claimNotices). One timer waits for the next one, read from
 * the map this module already holds, and every new map re-reads it. Nothing is written and no command runs.
 */
async function armAlerts($: Dollar): Promise<void> {
  if (map === null || cfg === null || !cfg.claimNotices || !cfg.enabled) {
    alertTimer?.cancel();
    alertTimer = null;
    return;
  }
  const [me, at] = await Promise.all([
    $.session.id().catch(() => null),
    $.clock.now().catch(() => null),
  ]);
  // The timer is replaced in one synchronous step, so two overlapping calls leave one timer.
  alertTimer?.cancel();
  alertTimer = null;
  if (at === null || map === null) {
    return;
  }
  const next = nextAlertAt(alertsFor(map.keys, me, at, startedAt, alertsDone), at);
  if (next === null) {
    return;
  }
  alertTimer = $.clock.after(next - at + ALERT_SLACK_MS, () => {
    alertTimer = null;
    void giveAlerts($).catch(() => undefined);
  });
}

/** Tells the person about every claim notice now due, once each, then waits for the next. */
async function giveAlerts($: Dollar): Promise<void> {
  if (map !== null && cfg !== null && cfg.claimNotices) {
    const [me, at] = await Promise.all([$.session.id().catch(() => null), $.clock.now()]);
    const due = dueAlerts(alertsFor(map.keys, me, at, startedAt, alertsDone), at);
    // Nothing draws in a session with no screen, so a native notification carries the same words.
    const hasScreen = (await $.session.surfaces().catch(() => [])).length > 0;
    for (const a of due) {
      alertsDone.add(alertId(a));
      const text = alertText(a, at);
      $.ui.toast(text);
      if (!hasScreen) {
        await $.ui.notify(text).catch(() => undefined);
      }
    }
  }
  await armAlerts($);
}

/**
 * Names the claims this session still holds as it ends, leaving out the `settled` ones, and keeps them in the
 * plugin's store for the next conversation: the screen is cleared or torn down after this hook. Never throws.
 */
async function noticeHeldAtEnd(
  $: Dollar,
  sessionId: string,
  settled: ReadonlySet<string>,
): Promise<void> {
  if (map === null || cfg === null || !cfg.claimNotices || !cfg.enabled) {
    return;
  }
  try {
    const at = await $.clock.now();
    const keys = heldKeys(map.keys, sessionId, at).filter((key) => !settled.has(key));
    if (keys.length === 0) {
      return;
    }
    $.ui.log(endNoticeText(keys, map.keys, at));
    const expiries: Record<string, number> = {};
    for (const key of keys) {
      expiries[key] = map.keys.get(key)?.claim?.expiresAt ?? at;
    }
    const record: LeftHeld = { sessionId, database: sessionDatabase(), keys: expiries };
    await $.store.set(`${LEFT_HELD_PREFIX}${sessionId}`, record);
  } catch {
    /* the session ends without the notice */
  }
}

/**
 * Names the claims that ended sessions left held and still hold: after /clear the cleared conversation's, at
 * startup any earlier session's on this database. Each record is read once and deleted. A record of another
 * database stays until its claims have run out. Never throws.
 */
async function reportLeftHeld($: Dollar): Promise<void> {
  if (map === null || cfg === null || !cfg.claimNotices || !cfg.enabled) {
    return;
  }
  try {
    const [me, at, names] = await Promise.all([
      $.session.id().catch(() => null),
      $.clock.now(),
      $.store.keys(),
    ]);
    for (const name of names.filter((n) => n.startsWith(LEFT_HELD_PREFIX))) {
      const record = leftHeldOf(await $.store.get(name));
      const isOtherDatabase = record !== null && record.database !== sessionDatabase();
      if (isOtherDatabase && !isLeftHeldOver(record, at)) {
        continue;
      }
      await $.store.delete(name);
      // A resumed session holds its own claims again: the footer and the notices show them.
      if (record === null || isOtherDatabase || record.sessionId === me) {
        continue;
      }
      const keys = stillHeld(record, map.keys, at);
      if (keys.length > 0) {
        const holder =
          record.sessionId === clearedId ? "the cleared conversation" : "an earlier session";
        $.ui.toast(endNoticeText(keys, map.keys, at, undefined, holder));
      }
    }
  } catch {
    /* no notice */
  }
}

/** Recomputes the keys this session holds and redraws the footer when they changed. */
async function refreshHeld($: Dollar): Promise<void> {
  if (map === null || cfg === null || !cfg.footerLabel || !cfg.footerClaim) {
    return;
  }
  const [me, at] = await Promise.all([
    $.session.id().catch(() => null),
    $.clock.now().catch(() => null),
  ]);
  if (at === null) {
    return;
  }
  const next = heldKeys(map.keys, me, at);
  const isSame = next.length === held.length && next.every((k, i) => k === held[i]);
  if (isSame) {
    return;
  }
  held = next;
  $.ui.invalidate("ui.render");
}

/** What the legend needs to say who holds a task, read only when a mentioned task has a claim. */
async function claimCtx(
  $: Dollar,
  mentions: ReadonlyArray<Mention>,
): Promise<ClaimCtx | undefined> {
  if (!mentions.some((m) => m.info !== null && m.info.claim !== null)) {
    return undefined;
  }
  const [me, at] = await Promise.all([$.session.id().catch(() => null), $.clock.now()]);
  return { me, now: at };
}

/** The tail guard (AssistantMessage only): a key touching the end of a streaming block waits. */
async function tailHeld(
  $: Dollar,
  rid: string,
  text: string,
  rec: { waitMs: number; calls: number },
): Promise<boolean> {
  const w = now();
  const at = await $.clock.now();
  rec.waitMs += now() - w;
  rec.calls++;
  const prev = seen.get(rid);
  if (prev === undefined || prev.text !== text) {
    if (seen.size >= SEEN_MAX) {
      seen.delete(seen.keys().next().value as string);
    }
    seen.set(rid, { text, at });
    queueInvalidate($, cfg!.tailGuardMs);
    return true;
  }
  if (at - prev.at < cfg!.tailGuardMs) {
    queueInvalidate($, cfg!.tailGuardMs - (at - prev.at));
    return true;
  }
  return false;
}

type Props = { text: string; isSummary?: true; isExpanded?: boolean; isFirstOfReply?: boolean };

async function handle(comp: Comp, $: Dollar, e: MsgEvent, next: NextFn): Promise<RenderElement> {
  const start = now();
  const rec = { waitMs: 0, calls: 0 };
  let nextMs = 0;
  const timedNext = async (x: MsgEvent): Promise<RenderElement> => {
    const a = now();
    try {
      return await next(x);
    } finally {
      nextMs += now() - a;
    }
  };
  const props = e.props as Props;
  const text = props.text;
  let did = "pass";
  let why = "";
  let mentions: Array<Mention> = [];
  let held = 0;
  let fallbacks = 0;
  let result: RenderElement;
  try {
    // Every pass-through is decided before any `$` call (see the top of this file).
    if (cfg === null) {
      why = "not started";
    } else if (!cfg.enabled) {
      why = "disabled";
    } else if (cfg.look === "off") {
      why = "off";
    } else if (map === null) {
      why = "no map";
    } else if (comp === "UserMessage" && props.isExpanded === true) {
      why = "expanded";
    } else if (comp === "UserMessage" && !cfg.myPrompts) {
      why = "own prompt left";
    }
    if (why === "") {
      const c = cfg!;
      mentions = findMentions(text, map!, { repeat: "first", code: "skip", only: c.only });
      if (
        comp === "AssistantMessage" &&
        c.tailGuardMs > 0 &&
        mentions.some((m) => m.isTail) &&
        (await tailHeld($, e.requestId, text, rec))
      ) {
        held = mentions.filter((m) => m.isTail).length;
        mentions = mentions.filter((m) => !m.isTail);
      }
      for (const m of mentions) {
        if (m.kind === "known" && !mentioned.has(m.key)) {
          if (mentioned.size >= SEEN_MAX) {
            mentioned.delete(mentioned.values().next().value as string);
          }
          mentioned.add(m.key);
        }
      }
      const plan = planFor({
        text,
        markdown: comp === "AssistantMessage",
        mentions,
        look: c.look,
        cfg: c,
        legend: c.legend,
        maxEntries: c.maxEntries,
        claims: c.look === "under" ? await claimCtx($, mentions) : undefined,
      });
      if (plan.kind === "pass") {
        did = held > 0 ? "held" : "plain";
        result = await timedNext(e);
      } else {
        did = "decorated";
        if (plan.kind === "own") {
          fallbacks = plan.fallbacks;
        }
        result = await draw($, e, timedNext, plan, props.isSummary === true);
      }
    } else {
      result = await timedNext(e);
    }
  } catch (err) {
    did = "error";
    why = errText(err);
    result = await timedNext(e);
  }
  const total = now() - start;
  const own = total - nextMs - rec.waitMs;
  if (did === "decorated") {
    decorated++;
    ownTimes.push(own);
    if (ownTimes.length > 5000) {
      ownTimes = ownTimes.slice(-5000);
    }
  }
  if (logPath !== null) {
    const r: RenderRecord = {
      ev: "render",
      t: now(),
      comp,
      rid: e.requestId.slice(0, 12),
      surface: e.surface,
      look: cfg?.look ?? "off",
      did,
      why,
      len: text.length,
      known: mentions.filter((m) => m.kind === "known").length,
      unknown: mentions.filter((m) => m.kind === "unknown").length,
      held,
      fallbacks,
      ownMs: own,
      waitMs: rec.waitMs,
      calls: rec.calls,
      totalMs: total,
      isSummary: comp === "AssistantMessage" ? props.isSummary === true : null,
      isExpanded: comp === "UserMessage" ? props.isExpanded === true : null,
      isFirstOfReply: comp === "AssistantMessage" ? props.isFirstOfReply === true : null,
      fullscreen: e.viewport?.isFullscreen ?? null,
      columns: e.viewport?.columns ?? null,
    };
    pending.push(renderLine(r));
  }
  return result;
}

/** The placeholder target of the `link` press mode: https draws as a link, `.invalid` never resolves. */
const PLACEHOLDER_HREF = "https://zinn.invalid/";

/** A press on a legend key opens the pane on that task, as `/zinn-show KEY` does. Never throws. */
async function openPane($: Dollar, key: string): Promise<void> {
  try {
    await showKey($, key);
  } catch (err) {
    $.ui.toast(`zinn: could not open ${key} (${errText(err)}). Type /zinn-show ${key}`);
  }
}

async function draw(
  $: Dollar,
  e: MsgEvent,
  next: NextFn,
  plan: Exclude<Plan, { kind: "pass" }>,
  isSummary: boolean,
): Promise<RenderElement> {
  if (plan.kind === "rewrite") {
    return next({ ...e, props: { ...e.props, text: plan.text } } as MsgEvent);
  }
  const { Box, Text, Markdown, Button } = $.ui.resolve(
    e as RenderInput<"AssistantMessage", "terminal">,
  );
  const T = Text as unknown as (p: Record<string, unknown>) => RenderElement;
  const line = (spans: ReadonlyArray<Span>, extra: RenderElement | null = null): RenderElement => (
    <T>
      {spans.length === 0 && extra === null
        ? " "
        : spans.map((sp) =>
            Object.keys(sp.style).length === 0 ? sp.s : <T {...sp.style}>{sp.s}</T>,
          )}
      {extra}
    </T>
  );
  if (plan.kind === "under") {
    // The legend sits in a Box padded to the reply's text column (UNDER_INDENT), so a wrapped continuation
    // line starts there as well. `stacked` is one Text per line.
    const drawn = await next(e);
    // keyPress: the key of a stacked line is a Button or a Markdown link, and a press opens the pane on it.
    const mode = cfg?.keyPress ?? "off";
    const rows = plan.lines.map((l, i) => {
      const key = plan.keys[i] ?? null;
      if (mode === "off" || key === null || l.length < 3) {
        return line(l);
      }
      const press = () => {
        void openPane($, key);
      };
      const ctl =
        mode === "button" ? (
          <Button key={`key:${key}`} plain onPress={press}>
            <T bold>{key}</T>
          </Button>
        ) : (
          <Markdown
            key={`key:${key}`}
            text={`[${key}](${PLACEHOLDER_HREF}${key})`}
            onLinkPress={press}
          />
        );
      return (
        <Box key={`row:${i}`} flexDirection="row">
          {line([l[0]!])}
          {ctl}
          {line(l.slice(2))}
        </Box>
      );
    });
    return (
      <Box flexDirection="column">
        {drawn}
        <Box flexDirection="column" paddingLeft={UNDER_INDENT}>
          {rows}
        </Box>
      </Box>
    );
  }
  // own: the engine marks a summary row with a faint " · summary" after its last line, but not a hook's
  // own tree (AssistantMessage.isSummary), so the mod adds the same words after its last line.
  const mark = isSummary ? <T dimColor>{" · summary"}</T> : null;
  const last = plan.blocks.length - 1;
  const parts = plan.blocks.map((b, i) => {
    const body =
      b.t === "md" ? (
        <Markdown text={b.text} />
      ) : (
        <Box flexDirection="column">
          {b.lines.map((l, k) => line(l, i === last && k === b.lines.length - 1 ? mark : null))}
        </Box>
      );
    return <Box marginBottom={i < last ? 1 : 0}>{body}</Box>;
  });
  const trailing = isSummary && plan.blocks[last]?.t === "md" ? mark : null;
  return (
    <Box flexDirection="column">
      {parts}
      {trailing}
    </Box>
  );
}

// ---- the live key map --------------------------------------------------------------------------------
// Zero tokens: nothing here registers a tool, a prompt section or a command, and nothing the model reads.
// Two triggers feed one queue: a zinn write seen in this session's Bash calls (tool.call, observe-only), and
// the poll. The queue is drained from `$.clock.after(0, ...)`, never inside the hook, so the host is not held.

/** Runs `zinn activity list --limit 1 --json`; the newest id, or null when it cannot be read. */
async function activityHead($: Dollar): Promise<string | null> {
  try {
    const r = await $.process.run([...ACTIVITY_ARGV], {
      timeoutMs: 5000,
      env: await zinnEnv($, "mentions"),
    });
    return r.exitCode === 0 && !r.isStdoutTruncated ? newestActivityId(r.stdout) : null;
  } catch {
    return null;
  }
}

/** Asks for a refresh and arms the timer that drains the queue; returns at once. */
function enqueue($: Dollar, want: { full: true } | { keys: Array<string> }): void {
  if ("full" in want) {
    wantFull = true;
  } else {
    for (const k of want.keys) {
      wantKeys.add(k);
    }
  }
  try {
    $.clock.after(0, () => {
      void drain($);
    });
  } catch (err) {
    pending.push(JSON.stringify({ ev: "watch", ok: false, error: `clock.after: ${errText(err)}` }));
  }
}

/** Whether marks are drawn, so the key map is kept fresh. */
function isMapInUse(): boolean {
  return cfg !== null && cfg.enabled && cfg.look !== "off";
}

/** The pane changed a task: its row is read again, as after a zinn write in this session's Bash calls. */
export function refreshKey($: Dollar, key: string): void {
  if (isMapInUse()) {
    wantReread.add(key);
    enqueue($, { keys: [key] });
  }
}

/**
 * The pane is about to move a task, so the key map's toast leaves that change out. Said before the write, since the
 * poll can find the change before the write returns. The returned function takes it back for a refused move.
 */
export function expectMove(key: string, column: string): () => void {
  if (isMapInUse()) {
    paneMoves.set(key, column);
  }
  return () => {
    paneMoves.delete(key);
  };
}

/** One refresh round: the keys by `zinn task view KEY --json`, or the whole map. Never throws. */
async function refreshRound(
  $: Dollar,
  full: boolean,
  keys: Array<string>,
  reread: ReadonlySet<string>,
): Promise<void> {
  const prev = map;
  const a = now();
  let how = full || prev === null ? "full" : "keys";
  if (how === "keys") {
    const results = new Map<string, ViewResult>();
    for (const key of keys) {
      let res: ViewResult;
      try {
        const r = await $.process.run(["zinn", "task", "view", key, "--json"], {
          timeoutMs: 5000,
          env: await zinnEnv($, "mentions"),
        });
        res = readView(key, r);
      } catch (err) {
        res = { kind: "unknown", why: errText(err) };
      }
      // One answer we cannot read means the partial refresh is not certain: the whole map instead.
      if (res.kind === "unknown") {
        how = "full";
        break;
      }
      results.set(key, res);
    }
    if (how === "keys") {
      await foldViews($, prev!, results);
    }
  }
  if (how === "full") {
    pending.push(await reload($));
  }
  pending.push(
    JSON.stringify({
      ev: "watch",
      how,
      keys: how === "keys" ? keys : undefined,
      ms: Math.round(now() - a),
      ok: map !== null,
    }),
  );
  const changes = prev !== null && map !== null ? changedColumns(prev, map) : [];
  const { shown, done } = sortChanges(changes, paneMoves, reread);
  for (const key of done) {
    paneMoves.delete(key);
  }
  if (cfg?.toastOnChange === true && prev !== null && map !== null) {
    if (shown.length > 0) {
      $.ui.toast(toastText(shown));
    }
    const [me, at] = await Promise.all([
      $.session.id().catch(() => null),
      $.clock.now().catch(() => 0),
    ]);
    const taken = claimedAway(prev.keys, map.keys, mentioned, me, at);
    if (taken.length > 0) {
      $.ui.toast(claimToastText(taken));
    }
  }
  setStatus($);
  $.ui.invalidate("ui.render");
}

/** Folds task rows into `base` as the new map, then re-arms what follows the map and publishes it. */
async function foldViews(
  $: Dollar,
  base: KeyMap,
  results: ReadonlyMap<string, ViewResult>,
): Promise<void> {
  map = applyViews(base, results);
  void armExpiry($);
  void refreshHeld($);
  void armAlerts($);
  mapNote = `${map.keys.size} keys`;
  const at = new Date(await $.clock.now().catch(() => 0)).toISOString();
  await $.state.set(MAP_REF, toState(map, at, ZINN_ARGV, null)).catch(() => undefined);
}

/** The environment of a claim write. Claude Code's own process has no session variable, so the write names the session itself. */
async function claimEnv(
  $: Dollar,
  sessionId: string,
): Promise<{ ZINN_CLIENT: string; ZINN_SESSION_ID: string }> {
  return { ...(await zinnEnv($, "claims")), ZINN_SESSION_ID: sessionId };
}

/** Runs `zinn task heartbeat KEY` or `zinn task release KEY` as this session, logs how it went and reads the answer. Never throws. */
async function runClaimWrite(
  $: Dollar,
  verb: "heartbeat" | "release",
  key: string,
  env: Record<string, string>,
  timeoutMs: number,
): Promise<HeartbeatResult | ReleaseResult> {
  const a = now();
  let res: HeartbeatResult | ReleaseResult;
  try {
    const r = await $.process.run(["zinn", "task", verb, key, "--json"], { timeoutMs, env });
    res = verb === "heartbeat" ? readHeartbeat(key, r) : readRelease(key, r);
  } catch (err) {
    res = { kind: "failed", why: errText(err) };
  }
  let reason: string | undefined;
  if (res.kind === "refused") {
    reason = res.reason;
  } else if (res.kind === "failed") {
    reason = res.why;
  }
  pending.push(
    JSON.stringify({
      ev: verb,
      key,
      ms: Math.round(now() - a),
      result: res.kind,
      reason,
    }),
  );
  return res;
}

/**
 * Renews this session's own claims with less than half their lease left (option renewClaims), one heartbeat per
 * key, judged from the map this module already holds. The answer carries the new expiry, so no read follows. A
 * refusal gives one toast and ends renewing that key. A run that gives no answer is logged only. Never throws.
 */
async function renewClaims($: Dollar): Promise<void> {
  if (renewing || map === null || cfg === null || !cfg.enabled || !cfg.renewClaims) {
    return;
  }
  renewing = true;
  try {
    const [me, at] = await Promise.all([
      $.session.id().catch(() => null),
      $.clock.now().catch(() => null),
    ]);
    if (me === null || at === null) {
      return;
    }
    const due = renewalsDue(map.keys, me, at, renewStopped);
    if (due.length === 0) {
      return;
    }
    const env = await claimEnv($, me);
    const renewed = new Map<string, ViewResult>();
    for (const key of due) {
      const res = await runClaimWrite($, "heartbeat", key, env, CLAIM_WRITE_TIMEOUT_MS);
      if (res.kind === "renewed") {
        renewed.set(key, { kind: "row", info: res.info });
      } else if (res.kind === "refused") {
        renewStopped.add(key);
        $.ui.toast(renewFailText(key, res));
      }
    }
    if (renewed.size > 0 && map !== null) {
      await foldViews($, map, renewed);
      $.ui.invalidate("ui.render");
    }
  } catch (err) {
    pending.push(JSON.stringify({ ev: "heartbeat", ok: false, error: errText(err) }));
  } finally {
    renewing = false;
  }
}

/**
 * Releases the claims this session holds as it ends, /clear and a resume included (option
 * releaseClaims), one `zinn task release` per key, all at once. Each may run only as long as the end's time limit leaves,
 * so a release the limit cuts off is left to the lease. Never throws. Resolves the keys the store answered for.
 */
async function releaseClaimsAtEnd(
  $: Dollar,
  sessionId: string,
  budget: NextBudget,
): Promise<ReadonlySet<string>> {
  const settled = new Set<string>();
  if (map === null || cfg === null || !cfg.enabled || !cfg.releaseClaims) {
    return settled;
  }
  try {
    const keys = heldKeys(map.keys, sessionId, await $.clock.now());
    if (keys.length === 0) {
      return settled;
    }
    const env = await claimEnv($, sessionId);
    const timeoutMs = releaseTimeoutMs(budget.remainingMs, CLAIM_WRITE_TIMEOUT_MS);
    if (timeoutMs === null) {
      return settled;
    }
    const results = await Promise.all(
      keys.map(async (key) => ({
        key,
        res: await runClaimWrite($, "release", key, env, timeoutMs),
      })),
    );
    for (const { key, res } of results) {
      if (res.kind !== "failed") {
        settled.add(key);
      }
    }
  } catch (err) {
    pending.push(JSON.stringify({ ev: "release", ok: false, error: errText(err) }));
  }
  return settled;
}

function drain($: Dollar): Promise<void> {
  if (draining !== null) {
    return draining;
  }
  draining = (async () => {
    while (wantFull || wantKeys.size > 0) {
      const full = wantFull;
      const keys = [...wantKeys];
      wantFull = false;
      wantKeys = new Set();
      const reread = wantReread;
      wantReread = new Set();
      try {
        await refreshRound($, full, keys, reread);
      } catch (err) {
        pending.push(JSON.stringify({ ev: "watch", ok: false, error: errText(err) }));
      }
    }
    await flush($).catch(() => undefined);
  })().finally(() => {
    draining = null;
  });
  return draining;
}

/** One poll tick: one cheap CLI call; a full refresh only when the newest activity id is not the last seen. */
async function pollTick($: Dollar): Promise<void> {
  if (polling) {
    return;
  }
  polling = true;
  try {
    const id = await activityHead($);
    if (id === null) {
      return;
    }
    if (lastActivity === null) {
      lastActivity = id;
      return;
    }
    if (id !== lastActivity) {
      lastActivity = id;
      enqueue($, { full: true });
    }
  } finally {
    polling = false;
  }
}

/** A turn or a tool call: back to the normal interval, with one check at once when a tick went unchecked. */
function markUse($: Dollar): void {
  if (!pollOn) {
    return;
  }
  pollGapMs = pollPeriodMs;
  const mapIsBehind = sinceCheckMs >= pollPeriodMs;
  if (mapIsBehind) {
    sinceCheckMs = 0;
    void pollTick($).catch(() => undefined);
  }
}

async function readEnv($: Dollar): Promise<EnvReads> {
  // `$.env.get` takes a literal name (validate lists the variables a module reads).
  const none = (): undefined => undefined;
  const [look, legend, maxEntries, keyPress, marks, myPrompts, log, statusLine] = await Promise.all(
    [
      $.env.get("ZINN_MENTIONS_LOOK").catch(none),
      $.env.get("ZINN_MENTIONS_LEGEND").catch(none),
      $.env.get("ZINN_MENTIONS_MAX_ENTRIES").catch(none),
      $.env.get("ZINN_MENTIONS_KEY_PRESS").catch(none),
      $.env.get("ZINN_MENTIONS_MARKS").catch(none),
      $.env.get("ZINN_MENTIONS_MY_PROMPTS").catch(none),
      $.env.get("ZINN_MENTIONS_LOG").catch(none),
      $.env.get("ZINN_MENTIONS_STATUS_LINE").catch(none),
    ],
  );
  return { look, legend, maxEntries, keyPress, marks, myPrompts, log, statusLine };
}

async function versionCheck(
  $: Dollar,
): Promise<{ running: string | null; installed: string | null; verdict: string }> {
  const entrypoint = await $.env.get("CLAUDE_CODE_ENTRYPOINT").catch(() => undefined);
  if (!versionCheckApplies(entrypoint)) {
    const running = await $.session
      .version()
      .then((v) => v.version)
      .catch(() => null);
    return { running, installed: null, verdict: `not applicable (${entrypoint})` };
  }
  const [running, installedOut] = await Promise.all([
    $.session
      .version()
      .then((v) => v.version)
      .catch(() => null),
    $.process
      .run(["claude", "--version"], { timeoutMs: 8000 })
      .then((r) => (r.exitCode === 0 ? r.stdout : null))
      .catch(() => null),
  ]);
  const rv = restartVerdict(running, installedOut);
  return { running, installed: rv.installed, verdict: rv.verdict };
}

/** Reloads the map once at a time; a second /zinn refresh while one runs waits for it. */
function reload($: Dollar): Promise<string> {
  if (loading === null) {
    loading = loadMap($).finally(() => {
      loading = null;
    });
  }
  return loading;
}

/** `HOME`, then Windows' `USERPROFILE`. Empty when neither is readable, which sends the log to the
 *  plugin folder's sibling. Memoised for the load; `register` resets it. */
let homeP: Promise<string | null> | null = null;
async function readHome($: Dollar): Promise<string | null> {
  const home = await $.env.get("HOME").catch(() => undefined);
  if (clean(home) !== null) {
    return clean(home);
  }
  return clean(await $.env.get("USERPROFILE").catch(() => undefined));
}
function homeDir($: Dollar): Promise<string | null> {
  if (homeP === null) {
    homeP = readHome($);
  }
  return homeP;
}

export const registerMentions = (on: On, options: PluginOptions): void => {
  on("session.end", async ($, e, next) => {
    alertTimer?.cancel();
    alertTimer = null;
    // Turning this plugin off ends its hooks, not the session, so the claims stay to the lease.
    const pluginTurnedOff = e.reason === "unload";
    const settled = pluginTurnedOff
      ? new Set<string>()
      : await releaseClaimsAtEnd($, e.sessionId, next.budget);
    clearedId = e.reason === "clear" ? e.sessionId : null;
    await noticeHeldAtEnd($, e.sessionId, settled);
    await flush($, [JSON.stringify({ ev: "end", own: stats(ownTimes), decorated })]).catch(
      () => undefined,
    );
    return next(e);
  });

  // A /clear ends the conversation and wipes the screen after session.end, and no session.start follows. This
  // runs once the new conversation is drawn. The hook adds nothing to what the classic hooks return.
  on("classic.SessionStart", async ($, e, next) => {
    const r = await next(e);
    if (e.source === "clear") {
      try {
        $.clock.after(0, () => {
          void reportLeftHeld($).catch(() => undefined);
        });
      } catch {
        /* no notice */
      }
    }
    return r;
  });

  // Signs of use for the poll, and the turns that renew claims. Observe-only: every turn and tool call, the main
  // loop's and each subagent's, passes as it came. A main-loop turn that saw a tool call renews claims as it ends.
  on("tool.call", async ($, e, next) => {
    markUse($);
    toolRan = true;
    return next(e);
  });
  on("turn.start", async ($, e, next) => {
    markUse($);
    if (e.agentId === undefined) {
      toolRan = false;
    }
    return next(e);
  });
  on("turn.complete", async ($, e, next) => {
    markUse($);
    const isMainToolTurn = e.agentId === undefined && toolRan;
    if (isMainToolTurn) {
      toolRan = false;
      try {
        // After the hook has returned, so the turn's end is not held.
        $.clock.after(0, () => {
          void renewClaims($).catch(() => undefined);
        });
      } catch {
        /* no renewal this turn */
      }
    }
    return next(e);
  });

  // `/zinn <sub>`: `refresh` reloads the map. It answers with NO text: a command's text is read by the
  // model on the next request, so the answer is a toast and the status line.
  on("command.run", { command: COMMAND }, async ($, e) => {
    const sub = e.args.trim().toLowerCase().split(/\s+/)[0] ?? "";
    if (sub === "refresh") {
      if (cfg !== null && !cfg.enabled) {
        $.ui.toast("zinn is off (userConfig enabled = false)");
        return {};
      }
      const line = await reload($);
      pending.push(line);
      setStatus($);
      $.ui.toast(
        mapFault === null ? `zinn: key map reloaded, ${mapNote}` : `zinn: ${faultText(mapFault)}`,
      );
      $.ui.invalidate("ui.render");
      return {};
    }
    // No word, or `status`: what the pinned line said in 0.1.0, on demand and gone again.
    if (sub === "" || sub === "status") {
      $.ui.toast(statusText(statusNow()));
      return {};
    }
    $.ui.toast("zinn: usage /zinn [status | refresh]");
    return {};
  }).catch(($, _e, _next) => {
    // A failing /zinn never runs anything else and never breaks the transcript: one toast, no text.
    $.ui.toast("zinn: /zinn failed. See the status line");
    return {};
  });

  // Observe-only. The call, its command and its result pass through untouched; a zinn WRITE in the command
  // queues a refresh that runs after this hook has returned. Bash only: this mod does not hook PowerShell.
  on("tool.call", { tool: "Bash" }, async ($, e, next) => {
    if (!isMapInUse()) {
      return next(e);
    }
    let verdict: ReturnType<typeof classify> = { kind: "none" };
    try {
      verdict = classify(typeof e.command === "string" ? e.command : "");
    } catch {
      verdict = { kind: "full", why: "classifier error" };
    }
    if (verdict.kind === "none") {
      return next(e);
    }
    const result = await next(e);
    if ("deny" in result && result.deny !== undefined) {
      return result;
    } // refused: nothing ran
    try {
      enqueue($, verdict.kind === "keys" ? { keys: verdict.keys } : { full: true });
    } catch {
      /* the poll is the net */
    }
    return result;
  }).catch(($, e, next) => next(e));

  // The footer label: one dim `zinn` among the mode labels at the right of the prompt footer (terminal and
  // desktop draw SessionMode; elsewhere this never fires). It is the one always-on sign that Zinn is loaded;
  // `zinn ✗` while there is a fault. Skipped when a label is already there, so several Zinn mods show one.
  // While this session holds a task, the engine's labels are followed by ` ◆ KEY` in the key's colour: a mode
  // label is a string the engine draws dim, so the coloured part is drawn here. A throw draws the engine's own footer.
  if (options["footerLabel"] !== false) {
    on("ui.render", { component: "SessionMode" }, async ($, e, next) => {
      if (cfg === null || !cfg.enabled || hasFooterLabel(e.props.modes)) {
        return next(e);
      }
      const drawn = next({
        ...e,
        props: { ...e.props, modes: [...e.props.modes, footerLabelText(hasProblem())] },
      });
      // The claim mark is the CLI's (hooks/views.ts). Without a usable description, no mark is drawn.
      const views = viewsNow();
      const claim =
        cfg.footerClaim && views.state === "ready"
          ? footerClaimSpans(held, views.views.claimHolder.thisSession.glyph)
          : [];
      if (claim.length === 0) {
        return drawn;
      }
      const { Box, Text } = $.ui.resolve(e);
      const T = Text as unknown as (p: Record<string, unknown>) => RenderElement;
      return (
        <Box flexDirection="row">
          {await drawn}
          {claim.map((sp, i) =>
            sp.color === undefined ? (
              <T key={String(i)} dimColor>
                {sp.s}
              </T>
            ) : (
              <T key={String(i)} color={sp.color}>
                {sp.s}
              </T>
            ),
          )}
        </Box>
      );
    });
  }

  on("ui.render", { component: "AssistantMessage" }, ($, e, next) =>
    handle("AssistantMessage", $, e, next as unknown as NextFn),
  );
  // The UserMessage hook is registered only when it can do something. `register` receives the options
  // before any `$` exists, so the environment variable (`$.env.get`, async) cannot be read here: the hook is
  // skipped when the OPTION itself says `leave` (an explicit option beats the variable, lib/config.ts
  // `pick`), and registered for `from-env` and `decorate`, where it passes an own prompt through untouched
  // while the variable and the default say `leave`. A change of option reloads the plugin, so the choice is
  // always current. A hook cannot be unregistered.
  const promptsOption =
    typeof options["myPrompts"] === "string" ? options["myPrompts"].trim().toLowerCase() : "";
  if (promptsOption !== "leave") {
    on("ui.render", { component: "UserMessage" }, ($, e, next) =>
      handle("UserMessage", $, e, next as unknown as NextFn),
    );
  }
};

/** The part's `session.start`, which register.tsx runs. */
export async function startMentions(
  options: PluginOptions,
  $: Dollar,
  e: SessionStartInput,
  views: Promise<unknown>,
): Promise<void> {
  cfg = parseConfig(options, await readEnv($));
  homeP = null;
  setSessionDatabase(clean(await $.env.get("ZINN_DIR").catch(() => undefined)));
  startedAt = await $.clock.now().catch(() => 0);
  const sessionId = await $.session.id().catch(() => "nosession");
  logPath = cfg.log
    ? logFileFor(
        logDirFor($.plugin.root, cfg.logDir, await homeDir($)),
        new Date(await $.clock.now()).toISOString().slice(0, 10),
        sessionId,
      )
    : null;
  await $.state.set(MAP_REF, toState(null, null, ZINN_ARGV, null)).catch(() => undefined);
  let registered = "not registered";
  try {
    const r = await $.command.register({
      name: COMMAND,
      description: "zinn: say what is loaded (/zinn), reload the Zinn key map (/zinn refresh)",
      argumentHint: "[status | refresh]",
    });
    registered = `/${r.command}`;
  } catch (err) {
    registered = `refused: ${errText(err)}`;
  }
  // The version check, the key map and the view description (started by register.tsx) run side by side.
  // The poll's baseline is read beside the map load, so a write that lands between the two is seen on the first tick.
  const baseline = cfg.enabled && cfg.pollSeconds > 0 ? activityHead($) : Promise.resolve(null);
  const [v, mapLine] = await Promise.all([
    versionCheck($),
    cfg.enabled
      ? reload($)
      : Promise.resolve(JSON.stringify({ ev: "map", ok: false, skipped: "disabled" })),
    views,
  ]);
  // A running engine that is not the installed one draws nothing and says so.
  if (v.verdict === "restart needed") {
    restartPrefix = `RESTART NEEDED (running ${v.running}, installed ${v.installed}): `;
    restartFault = { kind: "restart", running: String(v.running), installed: String(v.installed) };
    cfg = { ...cfg, look: "off", lookSource: "stopped" };
  }
  const startLine = JSON.stringify({
    ev: "session",
    mod: `zinn@${VERSION}`,
    surface: e.surface,
    running: v.running,
    installed: v.installed,
    restart: v.verdict,
    look: cfg.look,
    lookSource: cfg.lookSource,
    legend: cfg.legend,
    keyPress: cfg.keyPress,
    maxEntries: cfg.maxEntries,
    marks: cfg.marks,
    titleMax: cfg.titleMax,
    only: cfg.only ? [...cfg.only] : null,
    myPrompts: cfg.myPrompts,
    tailGuardMs: cfg.tailGuardMs,
    command: registered,
  });
  lastActivity = await baseline;
  await flush($, [startLine, mapLine]);
  $.clock.every(TICK_MS, () => {
    void flush($).catch(() => undefined);
  });
  // The poll. Off with pollSeconds 0, when decorations are off, and when the mod stopped itself (RESTART NEEDED).
  // The timer ticks every pollSeconds. A tick checks once the current gap has passed, and each check
  // doubles the gap, up to IDLE_MAX_GAP_MS, until a sign of use resets it.
  pollOn = cfg.enabled && cfg.look !== "off" && cfg.pollSeconds > 0;
  pollPeriodMs = cfg.pollSeconds * 1000;
  pollGapMs = pollPeriodMs;
  sinceCheckMs = 0;
  if (pollOn) {
    const maxGapMs = Math.max(pollPeriodMs, IDLE_MAX_GAP_MS);
    $.clock.every(pollPeriodMs, () => {
      sinceCheckMs += pollPeriodMs;
      if (sinceCheckMs < pollGapMs) {
        return;
      }
      sinceCheckMs = 0;
      pollGapMs = Math.min(pollGapMs * 2, maxGapMs);
      void pollTick($).catch(() => undefined);
    });
  }
  // Sites drawn before the map arrived were passed through (no $ call, no cost): draw them again.
  if (map !== null && cfg.look !== "off" && cfg.enabled) {
    $.ui.invalidate("ui.render");
  }
  await reportLeftHeld($);
}
