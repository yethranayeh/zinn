/** @jsxImportSource solid-js */
import type { BoardWrite, BoardWriteResult } from "../board-write.ts";
import type { BoardSummary, SessionKey, TaskEntry } from "../rpc.ts";
import type { Views } from "../views-parse.ts";
import type { Settings } from "./prefs.ts";

import {
  Command,
  ComposerPill,
  MenuItem,
  Panel,
  Plugin,
  SettingsPage,
  Slot,
} from "@opencode/plugin/gui";
import { createSignal } from "solid-js";

import { errorText } from "../parse.ts";
import { READ_ALERT_DURATION_MS, createReadAlert } from "../read-alert.ts";
import { retryRpcUnavailable } from "../rpc-retry.ts";
import { ZinnSnapshot, taskMap } from "../rpc.ts";
import { applyBoardWrite } from "./board-write.ts";
import { BoardPanel } from "./board.tsx";
import { openTaskDetail as openDetailDialog } from "./detail.tsx";
import { SessionHeader } from "./header.tsx";
import { keysDue } from "./keys.ts";
import { currentPill } from "./pill.ts";
import { DEFAULT_SETTINGS, Prefs, REFRESH_CHOICES } from "./prefs.ts";
import { ReceiptPanel } from "./receipt-panel.tsx";
import { createBoardRefresh } from "./refresh.ts";
import { SettingsView } from "./settings.tsx";
import { BoardStrip } from "./strip.tsx";
import { insertText, taskPickerOptions } from "./task-picker.ts";

const isRefreshChoice = (value: number): value is (typeof REFRESH_CHOICES)[number] =>
  REFRESH_CHOICES.includes(value as (typeof REFRESH_CHOICES)[number]);

export default Plugin.define({
  setup(ctx) {
    const prefs = ctx.storage.store("prefs", { schema: Prefs, initial: DEFAULT_SETTINGS });
    const [settings, setSettings] = createSignal<Settings>(DEFAULT_SETTINGS);
    const [summary, setSummary] = createSignal<BoardSummary | undefined>();
    const [error, setError] = createSignal("");
    const [directory, setDirectory] = createSignal("");
    const [keys, setKeys] = createSignal<Array<SessionKey>>([]);
    const [current, setCurrent] = createSignal<SessionKey | undefined>();
    const [keysOwner, setKeysOwner] = createSignal("");
    const [tasks, setTasks] = createSignal<ReadonlyMap<string, TaskEntry>>(new Map());
    const [views, setViews] = createSignal<Views | undefined>();
    let syncTimer: ReturnType<typeof setInterval> | undefined;
    let generation = 0;
    let keysGeneration = 0;
    let keysSession = "";
    let keysAt = 0;
    let boardShown = false;
    const readAlert = createReadAlert();

    const activeSessionId = () =>
      ctx.tabs.list().find((tab) => tab.active)?.session?.id ?? ctx.sessions.current()?.id ?? "";

    const readKeys = async (sessionID: string) => {
      const request = ++keysGeneration;

      try {
        const result = await ctx.client.rpc(ZinnSnapshot).keys({ session: sessionID });
        if (request !== keysGeneration) {
          return;
        }
        setKeys([...result.touched]);
        setCurrent(result.current ?? undefined);
        setKeysOwner(sessionID);
      } catch {
        // A failed read keeps the last keys for the same session.
      }
    };

    const announceBoardRead = (reason: string) => {
      const message = readAlert.observe(
        reason === "" ? { kind: "ok" } : { kind: "failed", reason },
      );
      if (message !== undefined) {
        ctx.toast.show({
          title: "Zinn",
          description: message,
          variant: "error",
          duration: READ_ALERT_DURATION_MS,
        });
      }
    };

    const readBoard = async (force: boolean) => {
      const request = ++generation;
      const target = directory();

      try {
        const board = ctx.client.rpc(ZinnSnapshot);
        const snapshot = await retryRpcUnavailable(() =>
          board.snapshot({ directory: target, force }),
        );
        if (request !== generation) {
          return;
        }

        setTasks(taskMap(snapshot.tasks));
        if (snapshot.readAt > 0) {
          setSummary({
            total: snapshot.total,
            columns: snapshot.columns,
            readAt: snapshot.readAt,
          });
        }
        setError(snapshot.error);
        announceBoardRead(snapshot.error);
      } catch (cause) {
        if (request !== generation) {
          return;
        }

        const reason = errorText(cause);
        // A failed read keeps the last counts. The stamp says no read.
        setError(reason);
        announceBoardRead(reason);
      }
    };

    const readViews = async () => {
      const target = directory();
      if (views() !== undefined || target === "") {
        return;
      }

      try {
        const result = await ctx.client.rpc(ZinnSnapshot).views({ directory: target });
        if (result.kind === "ready" && result.views !== null) {
          setViews(result.views as Views);
        }
      } catch {
        // A failed read keeps the stored priority values and no claim mark.
      }
    };

    const boardVisible = () => {
      const session = ctx.sessions.current();
      return session !== undefined && ctx.layout.state(`${ctx.id}:board`, session) === "visible";
    };

    // The board the strip already read, else one read through the same reader.
    const tasksForPicker = async (): Promise<ReadonlyMap<string, TaskEntry>> => {
      if (tasks().size > 0) {
        return tasks();
      }
      await readBoard(false);
      return tasks();
    };

    const board = createBoardRefresh({
      shown: () => settings().summary || boardShown,
      directory: () => directory(),
      routed: () => ctx.sessions.current() !== undefined,
      seconds: () => settings().refreshSeconds,
      read: readBoard,
    });

    const writeTask = (write: BoardWrite): Promise<BoardWriteResult> =>
      applyBoardWrite({
        write: () =>
          write.kind === "move"
            ? ctx.client.rpc(ZinnSnapshot).move({
                directory: directory(),
                key: write.key,
                from: write.from,
                to: write.to,
              })
            : ctx.client.rpc(ZinnSnapshot).archive({ directory: directory(), key: write.key }),
        refresh: () => board.force(),
      });

    const update = (patch: Partial<Settings>) => {
      const next = { ...settings(), ...patch };

      setSettings(next);
      prefs.set(next);
      board.arm();

      void board.refresh();
    };

    const sync = () => {
      const current = ctx.sessions.current();
      const nextDirectory = current?.directory ?? "";

      if (nextDirectory !== directory()) {
        setDirectory(nextDirectory);
        board.arm();
        void board.refresh();
      }

      const visible = boardVisible();
      if (visible !== boardShown) {
        boardShown = visible;
        board.arm();
        void board.refresh();
        if (visible) {
          void readViews();
        }
      }

      const session = activeSessionId();
      const now = Date.now();

      if (session !== keysSession) {
        keysSession = session;
        keysGeneration += 1;
        setKeys([]);
        setCurrent(undefined);
        setKeysOwner("");
        keysAt = 0;
      }

      if (keysDue({ session, at: keysAt, now })) {
        keysAt = now;
        void readKeys(session);
      }

      const stored = prefs.value;

      if (!stored) {
        return;
      }

      const next = {
        summary: stored.summary !== false,
        refreshSeconds: isRefreshChoice(stored.refreshSeconds)
          ? stored.refreshSeconds
          : DEFAULT_SETTINGS.refreshSeconds,
      };

      if (
        next.summary !== settings().summary ||
        next.refreshSeconds !== settings().refreshSeconds
      ) {
        setSettings(next);
        board.arm();
        void board.refresh();
      }
    };

    sync();
    board.arm();

    syncTimer = setInterval(sync, 1_000);

    const openTaskDetailForKey = (key: string) => {
      const session = ctx.sessions.current();
      if (session === undefined) {
        ctx.toast.show({
          title: "Zinn",
          description: "Open a session to open a task's detail.",
        });
        return;
      }

      openDetailDialog(ctx, { key, directory: session.directory, session: session.id });
    };

    const strip: Slot = {
      at: "window.bottom",
      order: -1000,
      render: () => (
        <BoardStrip
          summary={summary}
          error={error}
          keys={keys}
          tasks={tasks}
          ready={() => ctx.sessions.current() !== undefined && directory() !== ""}
          onOpenDocs={() => ctx.system.openExternal("https://zinn.sh/docs")}
          onRefresh={() => void board.force()}
          onOpenTask={openTaskDetailForKey}
        />
      ),
    };

    ctx.add(Slot, () => (settings().summary ? strip : undefined));

    ctx.add(Slot, {
      at: "session.header",
      render: (input) => (
        <SessionHeader
          active={() => input.active}
          keys={keys}
          tasks={tasks}
          onOpenTask={openTaskDetailForKey}
        />
      ),
    });

    const receiptKey = `${ctx.id}:activity`;
    const openReceipt = () => {
      const session = ctx.sessions.current();
      if (session === undefined) {
        return;
      }
      ctx.layout.open(receiptKey, session);
    };
    const receiptTab = { id: "activity", title: "Activity" };
    const boardTab = { id: "board", title: "Board" };
    const openBoard = () => {
      const session = ctx.sessions.current();
      if (session === undefined) {
        ctx.toast.show({
          title: "Zinn",
          description: "Open a session to open the board.",
        });
        return;
      }
      ctx.layout.open(`${ctx.id}:board`, session);
    };

    const pickTask = async (title: string, emptyToast: string): Promise<string | undefined> => {
      const options = taskPickerOptions(await tasksForPicker());
      if (options.length === 0) {
        ctx.toast.show({
          title: "Zinn",
          description: emptyToast,
        });
        return undefined;
      }

      return ctx.dialogs.select({
        title,
        placeholder: "Search tasks by key or title",
        options,
      });
    };

    const insertTaskKey = async () => {
      if (ctx.screen.current() === undefined) {
        ctx.toast.show({
          title: "Zinn",
          description: "Open a session to insert a task key.",
        });
        return;
      }

      const key = await pickTask("Insert a task key", "The board has no tasks to insert.");
      if (key === undefined) {
        return;
      }

      const screen = ctx.screen.current();
      if (screen === undefined) {
        ctx.toast.show({
          title: "Zinn",
          description: "Open a session to insert a task key.",
        });
        return;
      }

      screen.composer.insert(insertText(key));
      screen.composer.focus();
    };

    const openTaskDetail = async () => {
      const session = ctx.sessions.current();
      if (session === undefined) {
        ctx.toast.show({
          title: "Zinn",
          description: "Open a session to open a task's detail.",
        });
        return;
      }

      const key = await pickTask("Open a task", "The board has no tasks to open.");
      if (key === undefined) {
        return;
      }

      openTaskDetailForKey(key);
    };

    const copyTaskKey = async (key: string) => {
      try {
        await ctx.system.copy(key);
        ctx.toast.show({ title: "Zinn", description: `Copied ${key}.` });
      } catch (cause) {
        ctx.toast.show({ title: "Zinn", description: errorText(cause) });
      }
    };

    const togglePin = async (session: string, key: string, pinned: boolean) => {
      try {
        const result = await ctx.client.rpc(ZinnSnapshot).pin({ session, key, pinned });
        if (keysOwner() === session) {
          keysGeneration += 1;
          setKeys([...result.touched]);
          setCurrent(result.current ?? undefined);
        }
        ctx.toast.show({
          title: "Zinn",
          description: pinned ? `Pinned ${key}.` : `Unpinned ${key}.`,
        });
      } catch (cause) {
        ctx.toast.show({ title: "Zinn", description: errorText(cause) });
      }
    };

    ctx.add(Panel, {
      id: "activity",
      region: "side",
      width: 360,
      list: ({ open }) => [
        ...(open.includes("activity") ? [receiptTab] : []),
        ...(open.includes("board") ? [boardTab] : []),
      ],
      render: (props) =>
        props.tab.id === "board" ? (
          <BoardPanel
            ctx={ctx}
            summary={summary}
            error={error}
            ready={() => ctx.sessions.current() !== undefined && directory() !== ""}
            tasks={tasks}
            views={views}
            session={() => props.session.id}
            onOpenTask={openTaskDetailForKey}
            onOpenDocs={() => ctx.system.openExternal("https://zinn.sh/docs")}
            onWrite={writeTask}
          />
        ) : (
          <ReceiptPanel
            ctx={ctx}
            session={props.session}
            onOpenDocs={() => ctx.system.openExternal("https://zinn.sh/docs")}
          />
        ),
    });

    ctx.add(MenuItem, {
      menu: "session.panel",
      id: "activity",
      title: "Zinn activity",
      description: "This chat's recorded changes",
      icon: "checklist",
      run: openReceipt,
    });

    ctx.add(MenuItem, {
      menu: "session.panel",
      id: "board",
      title: "Zinn board",
      description: "Every column and its tasks",
      icon: "layout-left",
      run: openBoard,
    });

    ctx.add(Command, {
      id: "activity",
      title: "Zinn: this session's activity",
      description: "What this chat changed, grouped by task.",
      keywords: "receipt recap changes activity",
      section: "session",
      run: openReceipt,
    });

    ctx.add(Command, {
      id: "board",
      title: "Zinn: open the board",
      description: "Read the board's columns and tasks in the side panel.",
      keywords: "board columns tasks panel side",
      section: "session",
      run: openBoard,
    });

    ctx.add(Command, {
      id: "task",
      title: "Zinn: insert a task key",
      description: "Pick a board task and insert its key at the composer.",
      keywords: "task key mention reference picker insert",
      section: "prompt",
      slash: { name: "task" },
      run: insertTaskKey,
    });

    ctx.add(Command, {
      id: "detail",
      title: "Zinn: open a task's detail",
      description: "Pick a board task and read its detail.",
      keywords: "task detail view open inspect show",
      section: "session",
      slash: { name: "detail" },
      run: openTaskDetail,
    });

    ctx.add(ComposerPill, {
      id: "task",
      show: (input) => {
        const view = currentPill({
          session: input.session.id,
          routed: ctx.sessions.current()?.id ?? "",
          keysFor: keysOwner(),
          current: current(),
          task: current() === undefined ? undefined : tasks().get(current()!.key),
        });
        if (view === undefined) {
          return undefined;
        }
        return {
          label: view.label,
          title: view.title,
          rows: [
            {
              id: "open",
              label: "Open task",
              icon: "eye",
              run: () => {
                if (ctx.sessions.current()?.id === input.session.id) {
                  openTaskDetailForKey(view.label);
                }
              },
            },
            {
              id: "pick",
              label: "Pick a task…",
              icon: "magnifying-glass",
              run: () => {
                if (ctx.sessions.current()?.id === input.session.id) {
                  void insertTaskKey();
                }
              },
            },
            {
              id: "copy",
              label: "Copy task key",
              icon: "copy",
              run: () => {
                void copyTaskKey(view.label);
              },
            },
            {
              id: "pin",
              label: view.pinned ? "Unpin task" : "Pin task",
              icon: "lock",
              run: () => {
                void togglePin(input.session.id, view.label, !view.pinned);
              },
            },
            { id: "rung", label: "Why it's current", detail: view.rung },
          ],
        };
      },
    });

    ctx.add(SettingsPage, {
      id: "zinn",
      title: "Zinn",
      icon: "outline-console",
      entries: [
        {
          id: "summary",
          title: "Show board summary",
          description: "The task total, per-column counts and last read under the window content.",
          keywords: "strip bar slot bottom hide",
        },
        {
          id: "refresh",
          title: "Read the board every",
          description:
            "How often the summary strip and the Board tab re-read Zinn. Home and drafts make no reads, and a closed tab reads nothing.",
          keywords: "interval poll sync",
        },
      ],
      render: () => <SettingsView ui={ctx.ui} title="Zinn" settings={settings} update={update} />,
    });

    return () => {
      board.stop();
      if (syncTimer !== undefined) {
        clearInterval(syncTimer);
      }
    };
  },
});
