/** @jsxImportSource @opentui/solid */

import type { LeftHeldStore } from "./claim-notices.ts";
import type { PanelSnapshot } from "./commands.ts";
import type { BoardRead } from "./data.ts";
import type { InspectorOptions } from "./options.ts";
import type { DisplayRow } from "./rows.ts";
import type { ScanCache } from "./scan.ts";
import type { Ctx, Loaded, Scan, TaskSummary } from "./types.ts";
import type { ClaimGlyphMap } from "./views.ts";
import type { JSX } from "@opentui/solid";
import type { Store } from "solid-js/store";

import {
  For,
  Show,
  batch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  untrack,
} from "solid-js";

import {
  boardChangesText,
  changedColumns,
  claimsReleased,
  claimsTakenAway,
} from "./board-changes.ts";
import {
  CLEARED_HOLDER,
  EARLIER_HOLDER,
  claimAlertId,
  claimAlertText,
  claimAlerts,
  heldNoticeText,
  isLeftHeldOver,
  leftHeldRecordOf,
  liveHeldClaims,
  stillHeldClaims,
} from "./claim-notices.ts";
import { clearPanel, publishPanel } from "./commands.ts";
import { Overflow, RailLine, Row } from "./components.tsx";
import {
  errorText,
  flaggedFor,
  loadKeyMap,
  log,
  projectKeys,
  refreshKeyMap,
  sessionDirectory,
  shouldReadBoard,
} from "./data.ts";
import { openDetail, openPicker } from "./dialogs.tsx";
import {
  CLAIM_GLYPH,
  PRIORITY_COLUMNS,
  RAIL_COLUMNS,
  RUNNING_FRAMES,
  RUNNING_INTERVAL,
  SECTION_ROWS,
  SLOT_COLUMNS,
} from "./options.ts";
import { columnGlyph } from "./presentation.ts";
import { READ_ALERT_DURATION_MS, createReadAlert } from "./read-alert.ts";
import { renewDueClaims } from "./renew.ts";
import { claimHolder, rowTone, stableRows, truncate, unknownKeyRow } from "./rows.ts";
import { BOARD_TTL_MS, activeTaskMap } from "./rpc.ts";
import { mentionCounts, newestIdleID, scanSession, turnEnded } from "./scan.ts";
import {
  isRecentActivity,
  probeSessions,
  readActivityMarks,
  readDeletedKey,
  sessionRunning,
  shouldProbe,
} from "./session.ts";
import { inspectorTheme } from "./theme.ts";
import { loadViews, resolveClaimGlyphs } from "./views.ts";

// Re-render the mark's expiry while the panel is idle.
const MARK_CLOCK_INTERVAL_MS = 30 * 1000;
// Initial loads, explicit refreshes and the dialog's own write need no change toast.
const QUIET_CHANGE_REASONS = new Set(["mount", "header click", "detail write"]);

export function Sidebar(props: {
  ctx: Ctx;
  sessionID: string;
  options: InspectorOptions;
  leftHeld: Store<LeftHeldStore>;
  updateLeftHeld: (mutation: (draft: LeftHeldStore) => void) => Promise<void>;
}): JSX.Element {
  const theme = () => inspectorTheme(props.ctx);
  const startedAt = Date.now();
  const alertsDone = new Set<string>();
  const [map, setMap] = createSignal<Loaded<Map<string, TaskSummary>>>({
    ok: false,
    error: "Zinn unavailable",
  });
  const activeMap = createMemo(() => {
    const loaded = map();
    return loaded.ok ? activeTaskMap(loaded.value) : undefined;
  });
  const [loading, setLoading] = createSignal(true);
  const [boardError, setBoardError] = createSignal("");
  const [probeDue, setProbeDue] = createSignal(0);
  let alive = true;
  let probeCycle = 0;
  const [baselineReady, setBaselineReady] = createSignal(false);
  let lastIdleID: string | undefined;
  let lastBoardReadAt = 0;
  let lastBoardReadZinn = 0;
  let lastProbeAt = 0;
  let lastProbeZinn = 0;
  let lastGoodBoard: Map<string, TaskSummary> | undefined;
  // Kept with the panel, so a due claim renews once and a refused key stays quiet at later turns.
  const renewedLocally = new Map<string, number>();
  const stoppedClaims = new Set<string>();
  const readAlert = createReadAlert();

  const announceBoardChanges = (
    previous: ReadonlyMap<string, TaskSummary>,
    next: ReadonlyMap<string, TaskSummary>,
    reason: string,
  ): void => {
    const listed = new Set(untrack(() => scan()).known.map((mention) => mention.key));
    const family = new Set(untrack(() => sessions()));
    const now = Date.now();
    const moved = changedColumns(previous, next, listed);
    const taken = claimsTakenAway(previous, next, listed, family, now);
    const released = claimsReleased(previous, next, listed, now);
    const message = boardChangesText({ moved, taken, released });
    if (message !== undefined) {
      props.ctx.ui.toast.show({
        variant: "info",
        title: "Zinn",
        message,
        sessionID: props.sessionID,
      });
      log(props.ctx, "board changes", {
        reason,
        moved: moved.map((change) => `${change.key}:${change.from}->${change.to}`),
        taken,
        released,
      });
    }
  };

  const apply = (reading: BoardRead, reason: string, force: boolean) => {
    if (!alive) {
      return;
    }

    // A host rejection can arrive as a plain object, so the panel's line is always a string.
    const boardError = errorText(reading.error);

    if (reading.map) {
      log(props.ctx, "board keys loaded", {
        reason,
        keys: reading.map.size,
        readAt: reading.readAt,
      });
    } else {
      log(props.ctx, "board keys failed", { reason, error: boardError });
    }

    // One update, so a new key set and a due probe round start together.
    batch(() => {
      setLoading(false);
      if (!reading.map) {
        setMap({ ok: false, error: boardError });
        setBoardError("");
        // A failed read must not wait out the previous successful read's TTL.
        lastBoardReadAt = 0;
        return;
      }

      setMap({ ok: true, value: reading.map });
      // A clean read carries an empty message.
      setBoardError(typeof reading.error === "string" ? reading.error : boardError);
      const now = Date.now();
      const zinnCommands = untrack(() => scan().zinnCommands);
      lastBoardReadAt = reading.readAt;
      lastBoardReadZinn = zinnCommands;
      if (
        shouldProbe({
          force,
          zinnCommands,
          lastProbeZinn,
          msSinceProbe: now - lastProbeAt,
        })
      ) {
        lastProbeAt = now;
        lastProbeZinn = zinnCommands;
        setProbeDue((n) => n + 1);
      }
    });

    // A failed read keeps the last good map, so a later success still reports changes since it.
    if (reading.map) {
      const previous = lastGoodBoard;
      lastGoodBoard = reading.map;
      if (
        previous !== undefined &&
        props.options.toastOnChange &&
        !QUIET_CHANGE_REASONS.has(reason)
      ) {
        announceBoardChanges(previous, reading.map, reason);
      }
    }

    // A failure says why once, and a read that succeeds lets the next failure speak.
    const readMessage = typeof reading.error === "string" ? reading.error : boardError;
    const alertText = reading.map ? readMessage : boardError;
    const message = readAlert.observe(
      alertText === "" ? { kind: "ok" } : { kind: "failed", reason: alertText },
    );
    if (message !== undefined) {
      props.ctx.ui.toast.show({
        variant: "warning",
        title: "Zinn",
        message,
        duration: READ_ALERT_DURATION_MS,
        sessionID: props.sessionID,
      });
    }
  };

  // Merge overlapping refresh requests into one read.
  let refreshInflight: Promise<void> | undefined;
  const refresh = (
    reason: string,
    showLoading: boolean,
    forceLabels = false,
    forceBoard = false,
  ): Promise<void> => {
    if (!alive) {
      return Promise.resolve();
    }

    if (refreshInflight !== undefined) {
      return refreshInflight;
    }

    const run = (async () => {
      if (showLoading) {
        setLoading(true);
      }

      try {
        await props.ctx.data.session.message.sync(props.sessionID);
      } catch (error) {
        log(props.ctx, "message sync failed", { reason, error: errorText(error) });
      }

      if (!alive) {
        return;
      }

      const zinnTotal = untrack(() => scan().zinnCommands);
      const msSinceRead = Date.now() - lastBoardReadAt;
      // A command since the last read must not be served from a pre-command snapshot.
      const force = forceBoard || reason === "header click" || zinnTotal !== lastBoardReadZinn;
      if (
        !shouldReadBoard({
          force,
          zinnTotal,
          lastReadZinn: lastBoardReadZinn,
          msSinceRead,
          ttl: BOARD_TTL_MS,
        })
      ) {
        log(props.ctx, "board read skipped", {
          reason,
          zinnTotal,
          lastReadZinn: lastBoardReadZinn,
          msSinceRead,
        });
        readAlert.observe({ kind: "skipped" });
        if (showLoading) {
          setLoading(false);
        }
        return;
      }
      const result = await refreshKeyMap(props.ctx, props.sessionID, forceLabels, force);
      apply(result, reason, force);
    })().finally(() => {
      if (refreshInflight === run) {
        refreshInflight = undefined;
      }
    });
    refreshInflight = run;
    return run;
  };

  const reload = () => {
    void refresh("header click", true, true);
  };

  // A second turn can end while the first renewal round is still waiting on the CLI. Join that round.
  let renewInflight: Promise<void> | undefined;
  const renew = (
    tasks: ReadonlyMap<string, TaskSummary>,
    family: ReadonlySet<string>,
  ): Promise<void> => {
    if (!alive) {
      return Promise.resolve();
    }
    if (renewInflight !== undefined) {
      return renewInflight;
    }
    const run = renewDueClaims({
      ctx: props.ctx,
      tasks,
      family,
      localRenewals: renewedLocally,
      stopped: stoppedClaims,
      alive: () => alive,
    }).finally(() => {
      if (renewInflight === run) {
        renewInflight = undefined;
      }
    });
    renewInflight = run;
    return run;
  };

  onMount(() => {
    log(props.ctx, "sidebar mounted", { session: props.sessionID });
    onCleanup(() => {
      alive = false;
      probeCycle += 1;
      clearPanel(published);
      void endHeldClaims();
    });
    void (async () => {
      try {
        await props.ctx.data.session.message.sync(props.sessionID);
      } catch (error) {
        log(props.ctx, "message sync failed", { reason: "mount", error: errorText(error) });
      }
      if (!alive) {
        return;
      }
      lastIdleID = newestIdleID(props.ctx.data.session.message.list(props.sessionID));
      setBaselineReady(true);
      const result = await loadKeyMap(props.ctx, props.sessionID);
      apply(result, "mount", false);
    })();
  });

  createEffect(() => {
    if (!baselineReady()) {
      return;
    }
    const turn = turnEnded(props.ctx.data.session.message.list(props.sessionID), lastIdleID);
    if (turn === undefined) {
      return;
    }
    lastIdleID = turn.id;
    void refresh("turn ended", false).then(() => {
      if (!alive || !turn.ranTool || !props.options.renewClaims) {
        return;
      }
      const loaded = untrack(() => map());
      if (!loaded.ok) {
        return;
      }
      void renew(loaded.value, new Set(untrack(() => sessions())));
    });
  });

  const running = () => sessionRunning(props.ctx, props.sessionID);
  const [frame, setFrame] = createSignal(0);
  const [claimGlyphs, setClaimGlyphs] = createSignal<ClaimGlyphMap>(CLAIM_GLYPH);

  createEffect(() => {
    if (props.options.current !== "glyph") {
      setClaimGlyphs(CLAIM_GLYPH);
      return;
    }
    let active = true;
    onCleanup(() => {
      active = false;
    });
    void loadViews().then((state) => {
      if (!alive || !active) {
        return;
      }
      const resolved = resolveClaimGlyphs(state);
      setClaimGlyphs(resolved.glyphs);
      if (state.kind !== "ready" || resolved.fallback.length > 0) {
        log(props.ctx, "sidebar claim glyphs fallback", {
          kind: state.kind,
          error: state.kind === "ready" ? undefined : state.error,
          fallback: resolved.fallback,
        });
      }
    });
  });

  createEffect(() => {
    void props.ctx.data.session.message.list(props.sessionID).length;
    if (props.options.current !== "glyph" || !running()) {
      setFrame(0);
      return;
    }

    const timer = setInterval(() => {
      if (!running()) {
        clearInterval(timer);
        setFrame(0);
        return;
      }
      setFrame((current) => (current + 1) % RUNNING_FRAMES.length);
    }, RUNNING_INTERVAL);
    onCleanup(() => clearInterval(timer));
  });

  const scanCache: ScanCache = { byID: new Map(), computes: 0 };
  const [deletedKeySet, setDeletedKeySet] = createSignal<ReadonlySet<string>>(new Set<string>());
  // Verdicts for keys checked in the activity log, keyed by uppercase task key.
  const deletedChecked = new Map<string, boolean>();
  const deletedInflight = new Set<string>();
  const scan = createMemo<Scan>(() => {
    const loaded = map();
    if (!loaded.ok) {
      return {
        known: [],
        unknown: [],
        deleted: [],
        tokens: 0,
        textParts: 0,
        streamingParts: 0,
        zinnCommands: 0,
        ms: 0,
      };
    }
    const result = scanSession(
      props.ctx,
      props.sessionID,
      loaded.value,
      scanCache,
      deletedKeySet(),
      projectKeys(),
    );
    const flagged = flaggedFor(props.sessionID);
    for (const mention of result.deleted) {
      flagged.delete(mention.key);
    }
    for (const mention of result.unknown) {
      flagged.add(mention.key);
    }
    return result;
  });

  // Check only the unknown candidate keys in this chat, caching each verdict.
  createEffect(() => {
    const result = scan();
    const candidates = new Set<string>();
    for (const mention of [...result.unknown, ...result.deleted]) {
      candidates.add(mention.key.toUpperCase());
    }

    for (const key of deletedChecked.keys()) {
      if (!candidates.has(key)) {
        deletedChecked.delete(key);
      }
    }
    const current = deletedKeySet();
    const stale = [...current].some((key) => !candidates.has(key));
    if (stale) {
      setDeletedKeySet(new Set([...current].filter((key) => candidates.has(key))));
    }

    for (const mention of result.unknown) {
      const key = mention.key.toUpperCase();
      if (deletedChecked.has(key) || deletedInflight.has(key)) {
        continue;
      }
      deletedInflight.add(key);
      void readDeletedKey(mention.key).then((read) => {
        deletedInflight.delete(key);
        if (!alive) {
          return;
        }
        if (!read.ok) {
          log(props.ctx, "deleted key lookup failed", { key: mention.key, error: read.error });
          return;
        }
        deletedChecked.set(key, read.value);
        if (read.value) {
          setDeletedKeySet((previous) => new Set([...previous, key]));
        }
      });
    }
  });

  let lastScanSig = "";
  createEffect(() => {
    const result = scan();
    const deletedKeys = result.deleted.map((m) => m.key).join(",");
    const sig = `${result.tokens}|${result.textParts}|${result.streamingParts}|${result.known.map((m) => m.key).join(",")}|${deletedKeys}`;
    if (sig === lastScanSig) {
      return;
    }

    lastScanSig = sig;
    log(props.ctx, "scan", {
      tokens: result.tokens,
      known: result.known.length,
      unknown: result.unknown.length,
      unknownKeys: result.unknown.map((m) => m.key),
      deleted: result.deleted.length,
      deletedKeys: result.deleted.map((m) => m.key),
      textParts: result.textParts,
      streamingParts: result.streamingParts,
      ms: result.ms,
    });
  });

  const createdKeys = createMemo<ReadonlySet<string>>(() => {
    const active = activeMap();
    if (active === undefined) {
      return new Set<string>();
    }

    const flagged = flaggedFor(props.sessionID);
    const out = new Set<string>();

    for (const key of flagged) {
      if (active.has(key)) {
        out.add(key);
      }
    }
    return out;
  });

  const [mineKeyMap, setMineKeyMap] = createSignal<ReadonlyMap<string, number>>(new Map());
  const [clock, setClock] = createSignal(Date.now());
  let lastProbeSig = "";
  let lastSessionsSig = "";
  let markTimer: ReturnType<typeof setInterval> | undefined;

  onCleanup(() => {
    if (markTimer !== undefined) {
      clearInterval(markTimer);
    }
  });

  const sessions = createMemo(() => probeSessions(props.ctx, props.sessionID));

  /** Names the claims this session still holds at cleanup, toasts after /clear, or stores for the next start. */
  const endHeldClaims = async (): Promise<void> => {
    try {
      const loaded = map();
      if (!loaded.ok) {
        return;
      }
      const now = Date.now();
      const held = liveHeldClaims(
        loaded.value,
        new Set(probeSessions(props.ctx, props.sessionID)),
        now,
        renewedLocally,
      );
      if (Object.keys(held).length === 0) {
        if (props.leftHeld[props.sessionID] !== undefined) {
          await props.updateLeftHeld((draft) => {
            delete draft[props.sessionID];
          });
        }
        return;
      }
      const route = props.ctx.ui.router.current();
      if (route.type === "home") {
        props.ctx.ui.toast.show({
          variant: "warning",
          title: "Zinn",
          message: heldNoticeText(held, CLEARED_HOLDER),
        });
        if (props.leftHeld[props.sessionID] !== undefined) {
          await props.updateLeftHeld((draft) => {
            delete draft[props.sessionID];
          });
        }
        return;
      }
      // Switching conversations has not ended this one.
      if (route.type === "session" && route.sessionID !== props.sessionID) {
        return;
      }
      await props.updateLeftHeld((draft) => {
        draft[props.sessionID] = {
          sessionId: props.sessionID,
          database: sessionDirectory(props.ctx, props.sessionID),
          keys: held,
        };
      });
    } catch (error) {
      log(props.ctx, "claim end notice failed", { error: errorText(error) });
    }
  };

  /** Reports claims an ended conversation on this database still holds, then deletes those records. */
  const reportLeftHeld = async (tasks: ReadonlyMap<string, TaskSummary>): Promise<void> => {
    try {
      const now = Date.now();
      const database = sessionDirectory(props.ctx, props.sessionID);
      const deletions: Array<string> = [];
      for (const [storeKey, value] of Object.entries({ ...props.leftHeld })) {
        const record = leftHeldRecordOf(value);
        if (record === null) {
          deletions.push(storeKey);
          continue;
        }
        if (record.database !== database) {
          if (isLeftHeldOver(record, now)) {
            deletions.push(storeKey);
          }
          continue;
        }
        // A resumed session or a hot reload already holds its own claims again.
        if (record.sessionId === props.sessionID) {
          deletions.push(storeKey);
          continue;
        }
        const held = stillHeldClaims(record, tasks, now);
        if (Object.keys(held).length > 0) {
          props.ctx.ui.toast.show({
            variant: "warning",
            title: "Zinn",
            message: heldNoticeText(held, EARLIER_HOLDER),
          });
        }
        deletions.push(storeKey);
      }
      if (deletions.length > 0) {
        await props.updateLeftHeld((draft) => {
          for (const storeKey of deletions) {
            delete draft[storeKey];
          }
        });
      }
    } catch (error) {
      log(props.ctx, "left-held report failed", { error: errorText(error) });
    }
  };

  let leftHeldReported = false;
  createEffect(() => {
    const loaded = map();
    if (!loaded.ok || leftHeldReported || !alive) {
      return;
    }
    leftHeldReported = true;
    void reportLeftHeld(loaded.value);
  });

  createEffect(() => {
    const loaded = map();
    const tick = clock();
    if (!loaded.ok) {
      return;
    }
    const now = Math.max(tick, Date.now());
    const due = claimAlerts(
      loaded.value,
      new Set(sessions()),
      now,
      startedAt,
      alertsDone,
      renewedLocally,
    );
    for (const alert of due) {
      alertsDone.add(claimAlertId(alert));
      props.ctx.ui.toast.show({
        variant: "warning",
        title: "Zinn",
        message: claimAlertText(alert),
      });
    }
  });

  createEffect(() => {
    if (props.options.current === "off") {
      return;
    }
    const sessionIDs = sessions();
    const sessionsSig = sessionIDs.join(",");
    if (sessionsSig !== lastSessionsSig) {
      lastSessionsSig = sessionsSig;
      log(props.ctx, "current-session probe set", { sessions: sessionIDs });
    }
    const keys = visibleKnown().map((row) => row.key);
    const sig = `${sessionsSig}|${probeDue()}|${keys.join(",")}`;
    if (sig === lastProbeSig) {
      return;
    }
    lastProbeSig = sig;
    // Recheck tasks without a recent mark, including expired ones.
    const marked = untrack(() => mineKeyMap());
    const now = Date.now();
    const pending = keys.filter((key) => {
      const at = marked.get(key);
      return at === undefined || !isRecentActivity(at, now);
    });
    const cycle = ++probeCycle;
    if (pending.length === 0) {
      return;
    }
    void readActivityMarks(sessionIDs, pending).then((read) => {
      if (!alive || cycle !== probeCycle) {
        return;
      }
      // A failed read keeps the existing marks.
      if (!read.ok) {
        log(props.ctx, "activity probe failed", { error: read.error });
        return;
      }
      const settled = new Map<string, number>(marked);
      for (const key of pending) {
        const at = read.value.get(key);
        if (at === undefined) {
          settled.delete(key);
        } else {
          settled.set(key, at);
        }
      }
      const settledAt = Date.now();
      setMineKeyMap(settled);
      setClock(settledAt);
      const matches = [...settled]
        .filter(([, at]) => isRecentActivity(at, settledAt))
        .map(([key]) => key);
      log(props.ctx, "activity probes settled", { matches });
    });
  });
  const knownRowCache = new Map<string, DisplayRow>();
  const unknownRowCache = new Map<string, DisplayRow>();

  const knownRows = createMemo<Array<DisplayRow>>(() => {
    const loaded = map();
    const created = createdKeys();
    const mineKeys = mineKeyMap();
    const now = clock();
    const family = new Set(sessions());
    const candidates = scan().known.map((mention): DisplayRow => {
      const summary = loaded.ok ? loaded.value.get(mention.key) : undefined;
      const isCreated = created.has(mention.key);
      const column = summary?.column ?? "";
      const category = summary?.columnCategory ?? null;
      const priority = summary?.priority ?? null;
      const labels = summary?.labels ?? [];
      const claim = summary?.claim ?? null;
      const at = mineKeys.get(mention.key);
      const mine = at !== undefined && isRecentActivity(at, now);
      return {
        key: mention.key,
        title: summary?.title ?? "",
        priority,
        labels: [...labels],
        column,
        category,
        glyph: isCreated ? "+" : columnGlyph(column, category, summary?.status ?? "Active"),
        tone: rowTone(column, category, false, isCreated),
        unknown: false,
        created: isCreated,
        mine,
        claim,
        holder: claimHolder(claim, family, now),
      };
    });
    return stableRows(knownRowCache, candidates);
  });
  // Expire marks and claim deadlines without waiting for a turn or a remount.
  createEffect(() => {
    const marked = mineKeyMap();
    const now = clock();
    const hasRecent = [...marked.values()].some((at) => isRecentActivity(at, now));
    // A claim only draws a mark under the glyph option.
    const hasClaim =
      props.options.current === "glyph" && knownRows().some((row) => row.holder !== null);
    const loaded = map();
    const hasOwnClaim =
      loaded.ok &&
      Object.keys(liveHeldClaims(loaded.value, new Set(sessions()), Date.now(), renewedLocally))
        .length > 0;
    const keepsClock = hasRecent || hasClaim || hasOwnClaim;
    if (keepsClock && markTimer === undefined) {
      markTimer = setInterval(() => setClock(Date.now()), MARK_CLOCK_INTERVAL_MS);
    } else if (!keepsClock && markTimer !== undefined) {
      clearInterval(markTimer);
      markTimer = undefined;
    }
  });
  const unknownRows = createMemo<Array<DisplayRow>>(() => {
    const candidates = scan().unknown.map((mention): DisplayRow => unknownKeyRow(mention.key));
    return stableRows(unknownRowCache, candidates);
  });
  const mentionCountsByKey = createMemo(() => mentionCounts(scan().known));
  const open = (key: string, unknown: boolean, deleted = false) =>
    openDetail(
      props.ctx,
      key,
      unknown,
      deleted,
      mentionCountsByKey(),
      props.sessionID,
      undefined,
      () => {
        void refresh("detail write", false, false, true);
      },
    );
  const visibleKnown = createMemo(() => knownRows().slice(0, SECTION_ROWS));
  const knownOverflow = createMemo(() => knownRows().length - visibleKnown().length);
  const visibleUnknown = createMemo(() => unknownRows().slice(0, SECTION_ROWS));
  const unknownOverflow = createMemo(() => unknownRows().length - visibleUnknown().length);
  const titleColumns = createMemo(() => {
    const rows = [...visibleKnown(), ...visibleUnknown()];
    let key = 0;
    for (const row of rows) {
      key = Math.max(key, row.key.length);
    }
    const gaps = props.options.rows === 2 ? 2 : 3;
    const priority = props.options.rows === 2 ? 0 : PRIORITY_COLUMNS;
    return Math.max(8, SLOT_COLUMNS - RAIL_COLUMNS - priority - key - gaps);
  });
  const metaColumns = Math.max(8, SLOT_COLUMNS - RAIL_COLUMNS - 1);
  let published: PanelSnapshot | undefined;
  createEffect(() => {
    const loaded = map();
    published = {
      map: loaded.ok ? loaded.value : undefined,
      activeMap: activeMap(),
      known: scan().known,
      sessionID: props.sessionID,
    };
    publishPanel(published);
  });
  const headerDetail = createMemo(() => {
    if (loading()) {
      return "loading…";
    }
    const loaded = map();
    if (!loaded.ok) {
      return truncate(loaded.error, 32);
    }
    const count = activeMap()?.size ?? 0;
    return `${count} ${count === 1 ? "task" : "tasks"}`;
  });
  const failure = createMemo(() => {
    if (loading()) {
      return undefined;
    }
    const loaded = map();
    if (!loaded.ok) {
      return loaded.error;
    }
    return boardError() || undefined;
  });
  const deletedMentions = () => scan().deleted;
  const sectionHasRows = () =>
    knownRows().length + unknownRows().length + deletedMentions().length > 0;
  const knownKeys = () => scan().known.map((mention) => mention.key);
  const unknownKeys = () => scan().unknown.map((mention) => mention.key);
  const deletedKeys = () => deletedMentions().map((mention) => mention.key);
  const knownPicker = () => {
    const loaded = map();
    openPicker(
      props.ctx,
      "Zinn | keys in this chat",
      knownKeys(),
      loaded.ok ? loaded.value : undefined,
      false,
      mentionCountsByKey(),
      props.sessionID,
    );
  };
  const unknownPicker = () => {
    const loaded = map();
    openPicker(
      props.ctx,
      "Zinn | unknown keys in this chat",
      unknownKeys(),
      loaded.ok ? loaded.value : undefined,
      true,
      mentionCountsByKey(),
      props.sessionID,
    );
  };
  const deletedPicker = () => {
    const loaded = map();
    openPicker(
      props.ctx,
      "Zinn | deleted keys in this chat",
      deletedKeys(),
      loaded.ok ? loaded.value : undefined,
      false,
      mentionCountsByKey(),
      props.sessionID,
      new Set(deletedKeys().map((key) => key.toUpperCase())),
    );
  };

  return (
    <box flexDirection="column">
      <RailLine ctx={props.ctx} glyph="┏" onMouseDown={reload}>
        <text fg={theme().text}>
          <b>ZINN</b>
        </text>
        <text fg={theme().textMuted}>[{headerDetail()}]</text>
      </RailLine>

      <Show when={failure()}>
        <RailLine ctx={props.ctx} glyph={sectionHasRows() ? "│" : "┗"}>
          <text wrapMode="none" flexShrink={1} fg={theme().error}>
            {truncate(failure() ?? "", 40)}
          </text>
        </RailLine>
      </Show>

      <Show when={!loading() && map().ok && !sectionHasRows()}>
        <RailLine ctx={props.ctx} glyph="┗">
          <text fg={theme().textMuted}>no task keys in this chat</text>
        </RailLine>
      </Show>

      <For each={visibleKnown()}>
        {(row, index) => (
          <>
            <Show when={props.options.rows === 2 && index() > 0}>
              <RailLine ctx={props.ctx} glyph="│">
                <box
                  flexGrow={1}
                  height={1}
                  borderStyle="single"
                  border={["top"]}
                  borderColor={theme().borderSubtle}
                />
              </RailLine>
            </Show>
            <Row
              ctx={props.ctx}
              row={row}
              titleColumns={titleColumns()}
              metaColumns={metaColumns}
              dense={props.options.rows === 2}
              current={props.options.current}
              claimGlyphs={claimGlyphs()}
              markGlyph={
                props.options.current === "glyph" && row.mine && running()
                  ? RUNNING_FRAMES[frame() % RUNNING_FRAMES.length]
                  : undefined
              }
              onOpen={() => open(row.key, row.unknown)}
            />
          </>
        )}
      </For>

      <Show when={knownOverflow() > 0}>
        <Overflow ctx={props.ctx} count={knownOverflow()} label="more" onOpen={knownPicker} />
      </Show>

      <Show when={deletedMentions().length > 0}>
        <Overflow
          ctx={props.ctx}
          count={deletedMentions().length}
          label="deleted"
          color={theme().error}
          onOpen={deletedPicker}
        />
      </Show>

      <Show when={unknownRows().length > 0}>
        <RailLine ctx={props.ctx} glyph="⚠" color={theme().warning}>
          <text fg={theme().warning}>unknown keys (not in store)</text>
        </RailLine>
        <For each={visibleUnknown()}>
          {(row) => (
            <Row
              ctx={props.ctx}
              row={row}
              titleColumns={titleColumns()}
              metaColumns={metaColumns}
              dense={props.options.rows === 2 && !row.unknown}
              current={props.options.current}
              claimGlyphs={claimGlyphs()}
              onOpen={() => open(row.key, row.unknown)}
            />
          )}
        </For>
        <Show when={unknownOverflow() > 0}>
          <Overflow
            ctx={props.ctx}
            count={unknownOverflow()}
            label="more unknown"
            onOpen={unknownPicker}
          />
        </Show>
      </Show>

      <Show when={!loading() && map().ok && sectionHasRows()}>
        <RailLine ctx={props.ctx} glyph="┗">
          <text fg={theme().textMuted}>recent mentions</text>
        </RailLine>
      </Show>
    </box>
  );
}
