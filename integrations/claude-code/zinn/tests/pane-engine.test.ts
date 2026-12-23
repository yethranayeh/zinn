// The pane loaded by the engine's own host, a stubbed world beneath it, on the
// terminal and desktop surfaces. `claude plugin test` calls no model. `process.run` is stubbed, so no
// store is touched. The kit exercises hooks, never a surface's paint: the colour, the
// seating width and keys taken by hidden Buttons are looked at live.

import type { On, PluginOptions } from "claude-code";

import { test, expect, mock } from "claude-code/testing";

import { VERSION } from "../hooks/client";
import { registerPane } from "../hooks/pane";
import { claimJson } from "./fixtures";
import {
  BARE,
  BOARD_TASKS,
  CAPABILITIES,
  LONG,
  NOT_FOUND,
  PROJECT,
  PROJECTS,
  TASK,
  VIEWS,
} from "./pane-fixtures";

const SURFACES = ["terminal", "desktop"] as const;
/** This session's own id, which a claim by another session differs from. */
const SELF = "ses_self";
type Zinn = { exitCode: number; stdout: string; stderr?: string } | "throw";
type Seen = {
  kind: string;
  key: string;
  state: string;
  error?: string | null;
  showAll?: boolean;
};
type World = {
  runs: Array<Array<string>>;
  toasts: Array<string>;
  opens: Array<{ id: string; title?: string; focus?: true; closeOnEscape?: true }>;
  registered: Array<string>;
  immediate: Array<boolean>;
  closes: Array<string>;
  /** How many entries the pane held each time it closed. */
  heldAtClose: Array<number>;
  selection: { text: string } | undefined;
  view: () => { stack: Array<Seen> } | undefined;
  raw: () => unknown;
  seed: (value: unknown) => void;
  /** The pages kept in the transcript: each write that asked for that. */
  kept: Array<unknown>;
  /** What the engine brought back of them before session.start. */
  pages: unknown;
  locked: boolean;
  envs: Array<Record<string, string> | undefined>;
  capabilities: Array<Record<string, string> | undefined>;
  rex: Array<Array<string>>;
  clock: ReturnType<typeof mock.clock>;
  /** What the store holds of ZCC-8 beside the fixture. A move and an archive the stub takes land here. */
  changed: Record<string, unknown>;
  /** A write waits for this before it answers. */
  hold: Promise<void> | null;
  /** What the store holds of ZCC-6 beside the fixture. */
  other: Record<string, unknown>;
  /** The newest activity id, which the poll compares. A new one makes it read the key map again. */
  activity: string;
};

function world(
  on: On,
  o: {
    task?: Zinn;
    board?: Zinn;
    projects?: Zinn;
    selection?: string;
    env?: Record<string, string>;
    placed?: boolean;
    capabilities?: Zinn | Array<Zinn>;
    rex?: Zinn | Array<Zinn>;
    project?: unknown;
    write?: Zinn;
    /** The store is locked for every run after a write. */
    locksAfterWrite?: true;
    /** The key map holds the board's tasks. Left out, it is empty and toasts nothing. */
    mapped?: true;
  } = {},
): World {
  const w: World = {
    runs: [],
    toasts: [],
    opens: [],
    registered: [],
    immediate: [],
    closes: [],
    heldAtClose: [],
    selection: o.selection === undefined ? undefined : { text: o.selection },
    view: () => undefined,
    raw: () => undefined,
    seed: () => undefined,
    kept: [],
    pages: undefined,
    locked: false,
    envs: [],
    capabilities: [],
    rex: [],
    clock: undefined as never,
    changed: {},
    hold: null,
    other: {},
    activity: "a1",
  };
  // The test is the state store. The mod keeps its value under a shape tag (`{ shape, value }`, the engine's Shaped).
  let stored: unknown;
  let version = 0;
  w.raw = () => stored;
  w.seed = (value) => {
    stored = value;
    version += 1;
  };
  w.view = () => (stored as { value?: ReturnType<World["view"]> } | undefined)?.value;
  const REF = { plugin: "zinn", key: "view" } as const;
  on("state.set", REF, async (_$, e) => {
    if (e.ifVersion !== undefined && e.ifVersion !== version) {
      return { value: { isSet: false as const, version } };
    }
    stored = e.value;
    version += 1;
    return { value: { isSet: true as const, version } };
  });
  on("state.get", REF, async () => ({ value: { value: stored, version } }));
  const PAGES = { plugin: "zinn", key: "pages" } as const;
  on("state.set", PAGES, async (_$, e) => {
    w.pages = e.value;
    if (e.lasts === "transcript") {
      w.kept.push(e.value);
    }
    return { value: { isSet: true as const, version: 1 } };
  });
  on("state.get", PAGES, async () => ({ value: { value: w.pages as never, version: 1 } }));
  on("ui.toast", async (_$, e) => {
    w.toasts.push(String(e.text));
    return { value: undefined };
  });
  on("ui.log", async () => ({ value: undefined }));
  // The plugin also registers /zinn for its transcript part. These tests count the pane's command only.
  on("command.register", async (_$, e) => {
    if (e.name === "zinn-show") {
      w.registered.push(e.name);
      w.immediate.push(e.immediate === true);
    }
    return { value: { command: e.name } };
  });
  on("ui.close", async (_$, e) => {
    w.closes.push(e.id);
    w.heldAtClose.push(w.view()?.stack.length ?? 0);
    return { value: undefined };
  });
  on("ui.selection", async () => ({ value: w.selection }));
  on("ui.open", async (_$, e) => {
    w.opens.push({
      id: e.id,
      ...(e.title === undefined ? {} : { title: e.title }),
      ...(e.focus ? { focus: true as const } : {}),
      ...(e.closeOnEscape ? { closeOnEscape: true as const } : {}),
    });
    return {
      value:
        o.placed === false
          ? { isPlaced: false as const, reason: "no surface" }
          : { isPlaced: true as const },
    };
  });
  const answer = (z: Zinn) => {
    if (z === "throw") {
      throw new Error("spawn zinn ENOENT");
    }
    return {
      value: {
        exitCode: z.exitCode,
        stdout: z.stdout,
        stderr: z.stderr ?? "",
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    };
  };
  on("process.run", async (_$, e) => {
    const argv = [...e.argv];
    // The transcript part's own reads at session start are answered and not recorded: these tests are about the pane.
    if (argv[0] === "claude") {
      return answer({ exitCode: 0, stdout: "2.1.326 (Claude Code)\n" });
    }
    if (argv[1] === "activity") {
      return answer({ exitCode: 0, stdout: JSON.stringify([{ id: w.activity }]) });
    }
    if (argv[2] === "list" && argv[3] === "--all") {
      const rows = o.mapped ? BOARD_TASKS.map((t) => inStore(t)) : [];
      return answer({ exitCode: 0, stdout: JSON.stringify(rows) });
    }
    // The CLI's task view description, read at session start: counted apart from the store reads.
    if (argv[1] === "capabilities") {
      w.capabilities.push(e.init?.env);
      const ok = { exitCode: 0, stdout: JSON.stringify(CAPABILITIES) };
      return answer(
        Array.isArray(o.capabilities) ? (o.capabilities.shift() ?? ok) : (o.capabilities ?? ok),
      );
    }
    // The Rex action a press on the holder's session runs: counted apart from the store reads.
    if (argv[0] === "rex") {
      w.rex.push(argv);
      const opened = { exitCode: 0, stdout: '{"resumed":true,"focused":false}' };
      return answer(Array.isArray(o.rex) ? (o.rex.shift() ?? opened) : (o.rex ?? opened));
    }
    w.runs.push(argv);
    w.envs.push(e.init?.env);
    if (w.locked) {
      return answer({
        exitCode: 1,
        stdout: "",
        stderr: '{"error":{"code":"storage","message":"database is locked"}}',
      });
    }
    if (argv[1] === "task" && (argv[2] === "move" || argv[2] === "archive")) {
      await w.hold;
      w.locked = o.locksAfterWrite === true;
      if (o.write !== undefined) {
        return answer(o.write);
      }
      Object.assign(w.changed, argv[2] === "move" ? { column: argv[4] } : { status: "Archived" });
      return answer({ exitCode: 0, stdout: "{}" });
    }
    if (argv[0] === "zinn" && argv[1] === "project" && argv[2] === "list") {
      return answer(o.projects ?? { exitCode: 0, stdout: JSON.stringify(PROJECTS) });
    }
    if (argv[0] === "zinn" && (argv[1] === "project" || argv[2] === "list")) {
      // A board: `project view KEY` and `task list KEY`.
      if (o.board !== undefined) {
        return answer(o.board);
      }
      if (argv[3] !== "ZCC") {
        return answer({ exitCode: 1, stdout: "", stderr: NOT_FOUND(`Project ${argv[3]}`) });
      }
      return answer({
        exitCode: 0,
        stdout: JSON.stringify(
          argv[1] === "project"
            ? (o.project ?? PROJECT)
            : BOARD_TASKS.map((t) => (t.key === "ZCC-8" ? { ...t, ...w.changed } : t)),
        ),
      });
    }
    if (argv[0] === "zinn" && argv[2] === "view") {
      const z = o.task;
      if (z !== undefined) {
        return answer(z);
      }
      if (argv[3] === "ZCC-8") {
        return answer({ exitCode: 0, stdout: JSON.stringify({ ...TASK, ...w.changed }) });
      }
      if (argv[3] === "ZCC-1") {
        return answer({ exitCode: 0, stdout: JSON.stringify(BARE) });
      }
      if (argv[3] === "ZCC-9" || argv[3] === "ZCC-6") {
        return answer({
          exitCode: 0,
          stdout: JSON.stringify({ ...BARE, key: argv[3], status: "Active" }),
        });
      }
      return answer({ exitCode: 1, stdout: "", stderr: NOT_FOUND(`Task ${argv[3]}`) });
    }
    return answer({ exitCode: 127, stdout: "", stderr: "unknown" });
  });
  function inStore(t: (typeof BOARD_TASKS)[number]) {
    if (t.key === "ZCC-8") {
      return { ...t, ...w.changed };
    }
    return t.key === "ZCC-6" ? { ...t, ...w.other } : t;
  }
  // A claim is drawn against this session's id and the clock.
  w.clock = mock.clock(on, { now: Date.UTC(2026, 9, 12, 9, 0, 0) });
  on("session.id", async () => ({ value: SELF }));
  const env = o.env ?? {};
  on("env.get", async (_$, e) => ({ value: env[e.name] }));
  on("session.start", async (_$, e) => ({ cwd: e.cwd }));
  return w;
}

const START = { cwd: "/tmp", surface: "terminal", isInteractive: true } as const;
const VIEW = { columns: 100, rows: 40, isFullscreen: true } as const;
const RUN = (args: string) =>
  ({
    command: "zinn-show",
    args,
    origin: { kind: "composer" },
    presentation: { isFullscreen: true, columns: 200 },
  }) as const;
const opts = (o: PluginOptions): { options: PluginOptions } => ({ options: o });
const PANE_PROPS = {
  title: "ZCC-8",
  isFocused: true,
  bodyColumns: 96,
  placement: "dock",
  scroll: { bodyRows: 30 },
  view: {},
} as never;
const text = (tree: unknown): string => JSON.stringify(tree);
const names = (w: World): Array<string> =>
  (w.view()?.stack ?? []).map((x) => `${x.kind}:${x.key}:${x.state}`);
const mount = (
  $: { ui: { mount: (a: never) => Promise<unknown> } },
  surface: (typeof SURFACES)[number] | "mobile" = "terminal",
  props: Record<string, unknown> = {},
) =>
  $.ui.mount({
    plugin: "zinn",
    surface,
    component: "Pane",
    requestId: "zinn-show",
    props: { ...(PANE_PROPS as object), ...props },
    viewport: VIEW,
  } as never) as Promise<{
    drawn: () => Promise<unknown>;
    press: (a: { key: string }) => Promise<unknown>;
    find: (a: { key: string }) => Promise<{ text?: string } | undefined>;
    unmount: () => Promise<void>;
  }>;

test(
  "session.start registers /zinn-show, reads the task view description once, and reads no store",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await $.session.start(START);
    expect(w.registered).toEqual(["zinn-show"]);
    expect(w.immediate).toEqual([true]); // runs mid-turn, so a press does not wait for the turn
    expect(w.runs).toEqual([]);
    expect(w.capabilities).toEqual([{ ZINN_CLIENT: `zinn-claude-code:views/${VERSION}` }]);
    await $.command.run(RUN("ZCC-8"));
    await $.command.run(RUN("ZCC"));
    expect(w.capabilities).toHaveLength(1); // kept for the session
  },
);

test(
  "ZCC-31 a CLI without the views description: /zinn-show KEY and PROJECT say to update the CLI; no pane, no store read; the boards still open",
  opts({}),
  async ($, on) => {
    const w = world(on, {
      capabilities: {
        exitCode: 0,
        stdout: JSON.stringify({
          ...CAPABILITIES,
          cli: { name: "zinn", version: "0.46.0" },
          views: undefined,
        }),
      },
    });
    await $.session.start(START);
    await $.command.run(RUN("ZCC-8"));
    await $.command.run(RUN("ZCC"));
    expect(w.toasts).toHaveLength(2);
    for (const t of w.toasts) {
      expect(t).toContain("Update the Zinn CLI");
      expect(t).toContain("0.46.0");
    }
    expect(w.opens).toEqual([]);
    expect(w.runs).toEqual([]);
    await $.command.run(RUN(""));
    expect(names(w)).toEqual(["projects:*:ready"]);
  },
);

test(
  "ZCC-31 a views description of a newer major: /zinn-show KEY says to update the plugin",
  opts({}),
  async ($, on) => {
    const w = world(on, {
      capabilities: {
        exitCode: 0,
        stdout: JSON.stringify({ ...CAPABILITIES, views: { ...VIEWS, version: "2.0" } }),
      },
    });
    await $.session.start(START);
    await $.command.run(RUN("ZCC-8"));
    expect(w.toasts.length).toBe(1);
    expect(w.toasts[0]).toContain("Update the zinn plugin");
    expect(w.opens).toEqual([]);
  },
);

test(
  "ZCC-31 a description that did not load at start is read again when the pane opens",
  opts({}),
  async ($, on) => {
    const w = world(on, { capabilities: [{ exitCode: 1, stdout: "", stderr: "boom" }] });
    await $.session.start(START);
    await $.command.run(RUN("ZCC-8"));
    expect(w.capabilities).toHaveLength(2);
    expect(names(w)).toEqual(["task:ZCC-8:ready"]);
    expect(w.toasts).toEqual([]);
  },
);

test(
  "ZCC-31 pane off and no footer claim mark: the description is not read",
  opts({ pane: false, footerClaim: false }),
  async ($, on) => {
    const w = world(on);
    await $.session.start(START);
    expect(w.capabilities).toEqual([]);
  },
);

test(
  "ZCC-2 /zinn-show declares the pane in ZINN_CLIENT after the inherited chain",
  opts({}),
  async ($, on) => {
    const w = world(on, { env: { ZINN_CLIENT: " rex/0.9 " } });
    await $.session.start(START);
    await $.command.run(RUN("ZCC"));
    expect(w.runs.length).toBeGreaterThan(1);
    expect(w.envs).toEqual(
      w.runs.map(() => ({ ZINN_CLIENT: `rex/0.9 zinn-claude-code:pane/${VERSION}` })),
    );
  },
);

test("pane off: no /zinn-show is registered", opts({ pane: false }), async ($, on) => {
  const w = world(on);
  await $.session.start(START);
  expect(w.registered).toEqual([]);
});

test(
  "/zinn-show KEY: argv only, the pane opens with no Esc handling, the answer has no text",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await $.session.start(START);
    const r = await $.command.run(RUN("ZCC-8"));
    expect(r.text).toBeUndefined();
    expect(r.context).toBeUndefined();
    expect(w.runs).toEqual([["zinn", "task", "view", "ZCC-8", "--json"]]);
    expect(w.opens).toEqual([{ id: "zinn-show", title: "ZCC-8", focus: true }]); // no closeOnEscape
    expect(names(w)).toEqual(["task:ZCC-8:ready"]);
    expect((w.raw() as { shape?: string }).shape).toBe("view-8"); // kept under the shape tag
    expect(w.toasts).toEqual([]);
  },
);

test(
  "no argument: the first key of the selection that the store has; the list of all keys is never read",
  opts({}),
  async ($, on) => {
    const w = world(on, { selection: "blocked by SHA-256, then see ZCC-8 and ZCC-6" });
    await $.session.start(START);
    await $.command.run(RUN(""));
    // SHA-256 is key-shaped: the CLI says not_found, and the next word is tried.
    expect(w.runs).toEqual([
      ["zinn", "task", "view", "SHA-256", "--json"],
      ["zinn", "task", "view", "ZCC-8", "--json"],
    ]);
    expect(names(w)).toEqual(["task:ZCC-8:ready"]);
    expect(w.toasts).toEqual([]);
  },
);

test(
  "no argument, nothing selected: the list of boards, one read; a press opens a board, a press there opens a task",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await $.session.start(START);
    const r = await $.command.run(RUN(""));
    expect(r.text).toBeUndefined();
    expect(w.runs).toEqual([["zinn", "project", "list", "--json"]]);
    expect(w.opens).toEqual([{ id: "zinn-show", title: "boards", focus: true }]);
    const ui = await mount($);
    const t = text(await ui.drawn());
    for (const must of ["Boards", "SAM", "Sandboxes", "31 active", "ZCC", "TS"]) {
      expect(t).toContain(must);
    }
    expect(t).not.toContain("nav:back");
    await ui.press({ key: "open:ZCC" });
    expect(w.runs.slice(1).sort()).toEqual([
      ["zinn", "project", "view", "ZCC", "--json"],
      ["zinn", "task", "list", "ZCC", "--json"],
    ]);
    expect(names(w)).toEqual(["projects:*:ready", "board:ZCC:ready"]);
    await ui.unmount();
    const board = await mount($);
    const b = text(await board.drawn());
    for (const must of [
      "Claude Code mods",
      "14 open",
      "7 closed",
      "Backlog",
      "TODO",
      "In Progress",
      "Done",
      "Task detail pane",
      "back to boards",
      "all tasks",
    ]) {
      expect(b).toContain(must);
    }
    expect(b).not.toContain("nav:boards"); // no `[p] all boards`: the list is already one step back
    await board.press({ key: "open:ZCC-8" });
    expect(names(w)).toEqual(["projects:*:ready", "board:ZCC:ready", "task:ZCC-8:ready"]);
    await board.unmount();
    const task = await mount($);
    expect(text(await task.drawn())).toContain("back to ZCC board (2 behind)");
    await task.press({ key: "nav:back" });
    await task.press({ key: "nav:back" });
    expect(names(w)).toEqual(["projects:*:ready"]);
    expect(w.toasts).toEqual([]);
    await task.unmount();
  },
);

test(
  "/zinn-show PROJECT: its board, two reads side by side; `t` shows every task; an unknown project is a toast",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await $.session.start(START);
    await $.command.run(RUN("zcc"));
    expect(w.opens).toEqual([{ id: "zinn-show", title: "ZCC board", focus: true }]);
    expect(names(w)).toEqual(["board:ZCC:ready"]);
    for (const surface of SURFACES) {
      const ui = await mount($, surface);
      const t = text(await ui.drawn());
      expect(t).toContain("… 2 more");
      expect(t).toContain("ZCC-206");
      expect(t).not.toContain("ZCC-200"); // the oldest done task is under the cut
      await ui.unmount();
    }
    const ui = await mount($);
    await ui.drawn();
    await ui.press({ key: "nav:all" });
    expect(w.view()?.stack[0]?.showAll).toBe(true);
    await ui.unmount();
    const all = await mount($);
    const t = text(await all.drawn());
    expect(t).toContain("ZCC-200");
    expect(t).toContain("fewer");
    await all.press({ key: "nav:boards" }); // up to the list of boards
    expect(names(w)).toEqual(["board:ZCC:ready", "projects:*:ready"]);
    await all.unmount();
    await $.command.run(RUN("NOPE"));
    expect(w.toasts).toEqual(["zinn-show: NOPE board: exit 1: Project NOPE not found"]);
    expect(w.opens).toHaveLength(1);
  },
);

test(
  "a selection with no key, and one with an unknown key: a message, no pane",
  opts({}),
  async ($, on) => {
    const w = world(on, { selection: "just words" });
    await $.session.start(START);
    await $.command.run(RUN(""));
    w.selection = { text: "ZCC-99" };
    await $.command.run(RUN(""));
    expect(w.toasts).toEqual([
      "zinn-show: no Zinn task key in the selection",
      "zinn-show: ZCC-99 is not a task in the store",
    ]);
    expect(w.opens).toEqual([]);
  },
);

test("a selection that is one project key opens its board", opts({}), async ($, on) => {
  const w = world(on, { selection: "ZCC" });
  await $.session.start(START);
  await $.command.run(RUN(""));
  expect(names(w)).toEqual(["board:ZCC:ready"]);
});

test(
  "unknown key typed: a toast with the CLI reason, no pane; nothing throws",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await $.session.start(START);
    await $.command.run(RUN("ZCC-99"));
    expect(w.opens).toEqual([]);
    expect(w.view()?.stack ?? []).toEqual([]);
    expect(w.toasts).toEqual(["zinn-show: ZCC-99: exit 1: Task ZCC-99 not found"]);
  },
);

test(
  "a word that is neither: a toast that names the two things it could be",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await $.session.start(START);
    await $.command.run(RUN("--help"));
    expect(w.toasts).toEqual(['zinn-show: "--help" is not a task key or a project key']);
    expect(w.runs).toEqual([]);
  },
);

test(
  "zinn fails to run: no crash, no pane, a toast that says so; a store failure ends the search of a selection",
  opts({}),
  async ($, on) => {
    const w = world(on, { task: "throw", projects: "throw", board: "throw" });
    await $.session.start(START);
    await $.command.run(RUN("ZCC-8"));
    await $.command.run(RUN(""));
    await $.command.run(RUN("ZCC"));
    expect(w.opens).toEqual([]);
    // A test hook that throws is skipped by the kit, so the mod sees the kit's own "no implementation" rejection:
    // the same branch as a real ENOENT (zinn not on PATH).
    expect(w.toasts.map((t) => t.replace(/(did not run): .*/, "$1"))).toEqual([
      "zinn-show: ZCC-8: zinn did not run",
      "zinn-show: boards: zinn did not run",
      "zinn-show: ZCC board: zinn did not run",
    ]);
    w.selection = { text: "ZCC-8 ZCC-6 ZCC-1" };
    const before = w.runs.length;
    await $.command.run(RUN(""));
    expect(w.runs.length - before).toBe(1); // not "no such task": the other words are not tried
    expect(w.toasts.at(-1)).toContain("zinn-show: ZCC-8: zinn did not run");
  },
);

test("a pane that cannot be placed says so in a toast", opts({}), async ($, on) => {
  const w = world(on, { placed: false });
  await $.session.start(START);
  await $.command.run(RUN("ZCC-8"));
  expect(w.toasts).toEqual(["zinn-show: pane waits undrawn (no surface)"]);
});

test(
  "ZCC-41 one page draws the whole task on both surfaces, from one read",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "ZCC-8");
    for (const surface of SURFACES) {
      const ui = await mount($, surface);
      const t = text(await ui.drawn());
      for (const must of [
        "ZCC-8",
        "Task detail pane",
        "In Progress",
        "Medium",
        "frontend",
        "ZCC-6",
        "ZCC-9",
        "ZCC-16",
        "meta.agent: sonnet (medium)", // the description's last line
        '"type":"Markdown"',
        "Agent picked `table`.",
        "First note",
        "2026-10-13",
      ]) {
        expect(t).toContain(must);
      }
      expect(t.indexOf("ZCC-8#2") < t.indexOf("ZCC-8#1")).toBe(true);
      await ui.unmount();
    }
    expect(w.runs).toEqual([VIEW_TASK]);
  },
);

test(
  "ZCC-41 a layout option and variable of an older version change nothing",
  opts({ layout: "card" }),
  async ($, on) => {
    world(on, { env: { ZINN_TASK_PANE_LAYOUT: "table" } });
    await opened($, "ZCC-8");
    const page = (await looked($)).screen;
    expect(page).toContain("Description ─");
    expect(page).toContain("Comments ─");
    expect(page).toContain("ZCC-8#1"); // the older comment too
  },
);

test("ZCC-41 a relation opens that task on top of this one", opts({}), async ($, on) => {
  const w = world(on);
  await opened($, "ZCC-8");
  const ui = await mount($);
  await ui.drawn();
  await ui.press({ key: "open:ZCC-9" });
  expect(w.runs.at(-1)).toEqual(["zinn", "task", "view", "ZCC-9", "--json"]);
  expect(w.view()?.stack.map((x) => x.key)).toEqual(["ZCC-8", "ZCC-9"]);
  await ui.unmount();
});

test(
  "ZCC-41 every page scrolls in one Box that holds no key of the footer, with the hidden keys outside it",
  opts({}),
  async ($, on) => {
    world(on);
    const scrollers = async (): Promise<{ inside: Drawn; whole: Drawn }> => {
      const ui = await mount($);
      const tree = (await ui.drawn()) as Node;
      await ui.unmount();
      const found: Array<Node> = [];
      const walk = (n: Node | string): void => {
        if (typeof n === "string") {
          return;
        }
        if (n.props?.["overflowY"] === "scroll") {
          found.push(n);
        }
        (n.children ?? []).forEach(walk);
      };
      walk(tree);
      expect(found).toHaveLength(1);
      return { inside: look(found[0]), whole: look(tree) };
    };
    const page = async (body: string): Promise<void> => {
      const { inside, whole } = await scrollers();
      expect(inside.screen).toContain(body);
      expect([...inside.keys, ...inside.idle]).toEqual([]);
      for (const key of whole.keys.filter((k) => !/\d/.test(k))) {
        expect(inside.screen).not.toContain(`[${key}] `);
      }
      expect(whole.screen.trimEnd().split("\n").at(-1)).toMatch(/\[[a-z]\] /);
    };
    await opened($, "ZCC-8");
    await page("Comments ─");
    await pressed($, "m");
    await page("Move to");
    await pressed($, "b", "a");
    await page("Archive ZCC-8 from");
    await pressed($, "n", "p");
    await page("Task detail pane");
    await pressed($, "p");
    await page("Sandboxes");
  },
);

test(
  "ZCC-41 a relation's title is cut to the pane's width, less the room of the scrollbar",
  opts({}),
  async ($, on) => {
    const first = TASK.relations[0]!;
    const long = { ...first, task: { ...first.task, title: LONG } };
    world(on, {
      task: { exitCode: 0, stdout: JSON.stringify({ ...TASK, relations: [long] }) },
    });
    await opened($, "ZCC-8");
    for (const bodyColumns of [60, 96]) {
      const { screen } = await looked($, "terminal", { bodyColumns });
      // The row is a label Box and a Button, which `look` puts on lines of their own.
      const lines = screen.split("\n");
      const at = lines.findIndex((x) => x.startsWith("[1] ZCC-6"));
      const label = lines.slice(0, at).findLast((x) => x !== "")!;
      expect(`${label}${lines[at]}`).toMatch(/^Depends on  \[1\] ZCC-6 .*…$/);
      const columns = label.length + lines[at]!.length;
      expect(columns).toBeLessThanOrEqual(bodyColumns - 3);
      expect(columns).toBeGreaterThan(bodyColumns - 6);
    }
  },
);

test(
  "p goes up to the task's board; r reads the top again; a failed re-read keeps what is drawn",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await $.session.start(START);
    await $.command.run(RUN("ZCC-8"));
    const ui = await mount($);
    await ui.drawn();
    await ui.press({ key: "nav:refresh" });
    expect(w.runs).toEqual([
      ["zinn", "task", "view", "ZCC-8", "--json"],
      ["zinn", "task", "view", "ZCC-8", "--json"],
    ]);
    expect(w.toasts).toEqual(["zinn-show: ZCC-8 re-read"]);
    await ui.press({ key: "nav:board" });
    expect(names(w)).toEqual(["task:ZCC-8:ready", "board:ZCC:ready"]);
    await ui.unmount();
  },
);

test("a failed re-read: a toast, and the entry stays ready", opts({}), async ($, on) => {
  const w = world(on);
  await $.session.start(START);
  await $.command.run(RUN("ZCC-8"));
  w.locked = true;
  const ui = await mount($);
  await ui.drawn();
  await ui.press({ key: "nav:refresh" });
  expect(w.toasts).toEqual(["zinn-show: ZCC-8 not re-read: exit 1: database is locked"]);
  expect(names(w)).toEqual(["task:ZCC-8:ready"]);
  await ui.unmount();
});

test(
  "a relation that cannot be loaded settles inside the pane, with the reason",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await $.session.start(START);
    await $.command.run(RUN("ZCC-8"));
    const ui = await mount($);
    await ui.drawn();
    await ui.press({ key: "open:ZCC-16" }); // the stub has no ZCC-16
    expect(names(w)).toEqual(["task:ZCC-8:ready", "task:ZCC-16:failed"]);
    await ui.unmount();
    const again = await mount($);
    const t = text(await again.drawn());
    expect(t).toContain("Task ZCC-16 not found");
    expect(t).toContain("back to ZCC-8");
    await again.unmount();
  },
);

test(
  "a value an older build stored (no shape tag) reads as empty, not as a half-right stack",
  opts({}),
  async ($, on) => {
    const w = world(on);
    w.seed({ stack: [{ key: "ZCC-8", state: "ready", task: TASK, error: null }], layout: "card" }); // 0.1.0's value
    await $.session.start(START);
    const ui = await mount($);
    expect(text(await ui.drawn())).toContain("nothing opened");
    await ui.unmount();
    await $.command.run(RUN("ZCC-8"));
    expect(names(w)).toEqual(["task:ZCC-8:ready"]);
  },
);

const CLEAR_END = { reason: "clear", sessionId: SELF, resume: { id: SELF } } as const;

test(
  "ZCC-51 /clear: the open pane keeps its page and history, reads the page again and says nothing",
  opts({}),
  async ($, on) => {
    const w = world(on);
    on("session.end", async (_$, e) => ({ sessionId: e.sessionId }));
    on("classic.SessionStart", async () => ({}));
    await $.session.start(START);
    await $.command.run(RUN("ZCC"));
    await $.command.run(RUN("ZCC-8"));
    const ui = await mount($);
    await ui.drawn();
    await ui.press({ key: "task:archive" }); // an open question is not brought back
    await ui.unmount();
    const runs = w.runs.length;
    const opens = w.opens.length;
    w.changed = { title: "Renamed while cleared" };
    await $.session.end(CLEAR_END);
    w.seed(undefined); // the engine empties the state
    await $.classic.SessionStart({ source: "clear" });
    await w.clock.advance(0);
    expect(names(w)).toEqual(["board:ZCC:ready", "task:ZCC-8:ready"]);
    expect(w.runs.slice(runs)).toEqual([["zinn", "task", "view", "ZCC-8", "--json"]]);
    const after = await mount($);
    const t = text(await after.drawn());
    expect(t).toContain("Renamed while cleared");
    expect(t).not.toContain("archive:yes");
    expect(w.opens).toHaveLength(opens); // the pane never closed, and the prompt keeps the keyboard
    expect(w.toasts).toEqual([]);
    await after.press({ key: "nav:back" });
    expect(names(w)).toEqual(["board:ZCC:ready"]);
    await after.unmount();
  },
);

test(
  "ZCC-51 /clear after the pane was closed: no page comes back and nothing is read",
  opts({}),
  async ($, on) => {
    const w = world(on);
    on("session.end", async (_$, e) => ({ sessionId: e.sessionId }));
    on("classic.SessionStart", async () => ({}));
    await $.session.start(START);
    await $.command.run(RUN("ZCC-8"));
    const ui = await mount($);
    await ui.drawn();
    await ui.press({ key: "nav:close" });
    const runs = w.runs.length;
    await $.session.end(CLEAR_END);
    w.seed(undefined);
    await $.classic.SessionStart({ source: "clear" });
    await w.clock.advance(0);
    expect(w.view()?.stack ?? []).toEqual([]);
    expect(w.runs).toHaveLength(runs);
    await ui.unmount();
  },
);

const PAGES_OPEN = [
  { kind: "board", key: "ZCC" },
  { kind: "task", key: "ZCC-8" },
];

test(
  "ZCC-51 the transcript keeps which pages are open, never their content, and none after a close",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await $.session.start(START);
    await $.command.run(RUN("ZCC"));
    await $.command.run(RUN("ZCC-8"));
    expect(w.kept).toEqual([PAGES_OPEN.slice(0, 1), PAGES_OPEN]);
    const ui = await mount($);
    await ui.drawn();
    await ui.press({ key: "nav:refresh" }); // the same pages: nothing to keep
    expect(w.kept).toHaveLength(2);
    await ui.press({ key: "nav:close" });
    expect(w.kept[2]).toEqual([]);
    await ui.unmount();
  },
);

test(
  "ZCC-51 --resume: the pane opens on the kept page, read now, without the keyboard; b reads the page behind",
  opts({}),
  async ($, on) => {
    const w = world(on, { placed: false }); // a terminal too narrow to draw it says nothing
    w.pages = PAGES_OPEN;
    await $.session.start(START);
    await w.clock.advance(0);
    expect(w.opens).toEqual([{ id: "zinn-show", title: "ZCC-8" }]);
    expect(w.toasts).toEqual([]);
    expect(names(w)).toEqual(["board:ZCC:loading", "task:ZCC-8:ready"]);
    expect(w.runs).toEqual([["zinn", "task", "view", "ZCC-8", "--json"]]);
    const ui = await mount($);
    await ui.drawn();
    await ui.press({ key: "nav:back" });
    await w.clock.advance(0);
    expect(names(w)).toEqual(["board:ZCC:ready"]);
    await ui.unmount();
  },
);

for (const [what, pages, start] of [
  ["a pane that was closed", [], START],
  ["a conversation without a pane", undefined, START],
  ["entries that name no page", [{ kind: "task", key: "--all" }, { kind: "x" }, null], START],
  ["a run with nobody at the prompt", PAGES_OPEN, { ...START, isInteractive: false }],
] as const) {
  test(`ZCC-51 --resume with ${what}: no pane and no read`, opts({}), async ($, on) => {
    const w = world(on);
    w.pages = pages;
    await $.session.start(start);
    await w.clock.advance(0);
    expect(w.opens).toEqual([]);
    expect(w.runs).toEqual([]);
  });
}

for (const [command, source] of [
  ["/resume", "resume"],
  ["/branch", "fork"],
] as const) {
  test(
    `ZCC-51 ${command}: the open pane stays on its page, and keeps nothing over what the engine brings back`,
    opts({}),
    async ($, on) => {
      const w = world(on);
      on("session.end", async (_$, e) => ({ sessionId: e.sessionId }));
      on("classic.SessionStart", async () => ({}));
      await $.session.start(START);
      await $.command.run(RUN("ZCC-8"));
      const kept = w.kept.length;
      await $.session.end({ ...CLEAR_END, reason: "resume" });
      w.seed(undefined);
      await $.classic.SessionStart({ source });
      await w.clock.advance(0);
      expect(names(w)).toEqual(["task:ZCC-8:ready"]);
      expect(w.kept).toHaveLength(kept);
    },
  );
}

test("a minimized pane on the desktop app: one line, no buttons", opts({}), async ($, on) => {
  world(on);
  await $.session.start(START);
  await $.command.run(RUN("ZCC"));
  const ui = await $.ui.mount({
    plugin: "zinn",
    surface: "desktop",
    component: "Pane",
    requestId: "zinn-show",
    props: { ...(PANE_PROPS as object), placement: "widget" } as never,
    viewport: VIEW,
  });
  const t = text(await ui.drawn());
  expect(t).toContain("Zinn · ZCC board");
  expect(t).not.toContain("Button");
  await ui.unmount();
});

test(
  "ZCC-42 b goes back one entry and never closes; q closes; there is no Esc",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "ZCC-8");
    const first = await mount($);
    expect(text(await first.drawn())).not.toContain("nav:back");
    await first.press({ key: "open:ZCC-9" });
    await first.unmount();
    const again = await mount($);
    expect(text(await again.drawn())).toContain("back to ZCC-8");
    await again.press({ key: "nav:back" });
    expect(w.view()?.stack.map((x) => x.key)).toEqual(["ZCC-8"]);
    await again.unmount();
    const ui = await mount($);
    await ui.drawn();
    const before = w.raw();
    await ui.press({ key: "idle:b" });
    expect(w.raw()).toBe(before);
    expect(w.closes).toEqual([]);
    await ui.press({ key: "nav:close" });
    expect(w.closes).toEqual(["zinn-show"]);
    expect(w.opens.every((o) => o.closeOnEscape === undefined)).toBe(true);
    await ui.unmount();
  },
);

test(
  "ZCC-42 more presses of b than there are entries end on the first one, with the pane open",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "ZCC-8");
    await pressed($, "p", "1");
    expect(names(w)).toEqual(["task:ZCC-8:ready", "board:ZCC:ready", "task:ZCC-8:ready"]);
    await pressed($, "b", "b");
    const runs = w.runs.length;
    for (let press = 0; press < 3; press++) {
      const d = await looked($);
      expect(d.screen).not.toContain("[b] ");
      expect(d.idle).toEqual(["b"]);
      const ui = await mount($);
      await ui.drawn();
      await ui.press({ key: "idle:b" });
      await ui.unmount();
    }
    expect(names(w)).toEqual(["task:ZCC-8:ready"]);
    expect(w.runs).toHaveLength(runs);
    expect(w.closes).toEqual([]);
  },
);

test("ZCC-42 two presses of b at once each go back, and close nothing", opts({}), async ($, on) => {
  const w = world(on);
  await opened($, "ZCC-8");
  await pressed($, "p", "1");
  const ui = await mount($);
  await ui.drawn();
  await Promise.all([ui.press({ key: "hotkey:b" }), ui.press({ key: "hotkey:b" })]);
  expect(names(w)).toEqual(["task:ZCC-8:ready"]);
  expect(w.closes).toEqual([]);
  await ui.unmount();
});

test(
  "ZCC-42 a first entry that is loading or failed, and the list of boards, take b and do not list it",
  opts({}),
  async ($, on) => {
    const w = world(on);
    const loading = { kind: "task", key: "ZCC-8", state: "loading", task: null, action: null };
    for (const entry of [
      { ...loading, error: null },
      { ...loading, state: "failed", error: "database is locked" },
      { kind: "projects", key: "*", state: "ready", projects: PROJECTS, error: null },
    ]) {
      w.seed({ shape: "view-8", value: { stack: [entry] } });
      const d = await looked($);
      expect(d.screen).toContain("[q] close");
      expect(d.screen).not.toContain("[b] ");
      expect(d.idle).toEqual(entry.kind === "projects" ? ["p", "b"] : ["b"]);
    }
  },
);

test(
  "ZCC-46 p goes up a level: to the entry right behind it steps back unlisted, and on the list of boards it does nothing",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "");
    const ui = await mount($);
    await ui.drawn();
    await ui.press({ key: "open:ZCC" });
    await ui.unmount();
    await pressed($, "t", "1");
    expect(names(w)).toEqual(["projects:*:ready", "board:ZCC:ready", "task:ZCC-8:ready"]);
    const runs = w.runs.length;
    for (const behind of [["projects:*:ready", "board:ZCC:ready"], ["projects:*:ready"]]) {
      const d = await looked($);
      expect(d.keys).toContain("p");
      expect(d.screen).not.toContain("[p] ");
      await pressed($, "p");
      expect(names(w)).toEqual(behind);
      expect(w.view()?.stack[1]?.showAll ?? true).toBe(true);
    }
    const list = await looked($);
    expect(list.idle).toContain("p");
    expect(list.screen).not.toContain("[p] ");
    const before = w.raw();
    const again = await mount($);
    await again.drawn();
    await again.press({ key: "idle:p" });
    await again.unmount();
    expect(w.raw()).toBe(before);
    expect(w.runs).toHaveLength(runs);
    expect(w.closes).toEqual([]);
  },
);

// The claim holder's session (ZCC-33): pressable inside Rex on a surface that presses, plain text elsewhere.
const FAR_FUTURE = Date.UTC(2099, 0, 1);
const HOLDER = "ses_holder";
const heldBy = (session: string): Zinn => ({
  exitCode: 0,
  stdout: JSON.stringify({ ...TASK, claim: claimJson(session, FAR_FUTURE) }),
});
const IN_REX = { REX_SERVER: "https://rex.example" };
const RESUME_ARGV = ["rex", "do", "zinn_resume_session", "task=ZCC-8", `session=${HOLDER}`];

test(
  `ZCC-33 in Rex, a press on another holder's session runs the action by argv, with no notice when it opened`,
  opts({}),
  async ($, on) => {
    const w = world(on, { task: heldBy(HOLDER), env: IN_REX });
    await $.session.start(START);
    await $.command.run(RUN("ZCC-8"));
    const ui = await mount($);
    const t = text(await ui.drawn());
    expect(t).toContain("Holder's session");
    expect(t).toContain(HOLDER);
    await ui.press({ key: `resume:${HOLDER}` });
    expect(w.rex).toEqual([RESUME_ARGV]);
    expect(w.toasts).toEqual([]);
    expect(w.runs).toHaveLength(1); // no zinn call for a press
    await ui.unmount();
  },
);

for (const [label, dir, expected] of [
  ["set", "/data/other zinn", [...RESUME_ARGV, "dir=/data/other zinn"]],
  ["empty", "", RESUME_ARGV],
  ["blank", "  ", RESUME_ARGV],
] as const) {
  test(
    `ZCC-35 ZINN_DIR ${label}: the press ${expected.length > RESUME_ARGV.length ? "passes the database as dir" : "leaves the argv unchanged"}`,
    opts({}),
    async ($, on) => {
      const w = world(on, { task: heldBy(HOLDER), env: { ...IN_REX, ZINN_DIR: dir } });
      await $.session.start(START);
      await $.command.run(RUN("ZCC-8"));
      const ui = await mount($);
      await ui.drawn();
      await ui.press({ key: `resume:${HOLDER}` });
      expect(w.rex).toEqual([expected]);
      expect(w.toasts).toEqual([]);
      await ui.unmount();
    },
  );
}

test(
  "ZCC-33 a refusal, a failed run and a run that cannot start each show a short notice",
  opts({}),
  async ($, on) => {
    const w = world(on, {
      task: heldBy(HOLDER),
      env: IN_REX,
      rex: [
        { exitCode: 0, stdout: '{"resumed":false,"reason":"unknown_session"}' },
        { exitCode: 1, stdout: "", stderr: 'Error: no action named "zinn_resume_session"' },
        "throw",
      ],
    });
    await $.session.start(START);
    await $.command.run(RUN("ZCC-8"));
    const ui = await mount($);
    await ui.drawn();
    for (let press = 1; press <= 3; press++) {
      await ui.press({ key: `resume:${HOLDER}` });
      expect(w.toasts).toHaveLength(press);
    }
    expect(w.rex).toEqual([RESUME_ARGV, RESUME_ARGV, RESUME_ARGV]);
    expect(w.toasts[0]).toContain(HOLDER);
    expect(w.toasts[1]).toContain("no action named");
    expect(w.toasts[2]).toContain("rex did not run");
    for (const toast of w.toasts) {
      expect(toast.startsWith("zinn-show: ")).toBe(true);
    }
    await ui.unmount();
  },
);

test("ZCC-33 outside Rex: plain text, no button, no run", opts({}), async ($, on) => {
  const w = world(on, { task: heldBy(HOLDER) });
  await $.session.start(START);
  await $.command.run(RUN("ZCC-8"));
  for (const surface of SURFACES) {
    const ui = await mount($, surface);
    const t = text(await ui.drawn());
    expect(t).toContain(HOLDER); // still drawn
    expect(t).not.toContain(`resume:${HOLDER}`);
    await ui.unmount();
  }
  expect(w.rex).toEqual([]);
});

test(
  "ZCC-33 the claim is this session's own: the id is drawn as plain text, never a button",
  opts({}),
  async ($, on) => {
    const w = world(on, { task: heldBy(SELF), env: IN_REX });
    await $.session.start(START);
    await $.command.run(RUN("ZCC-8"));
    const ui = await mount($);
    const t = text(await ui.drawn());
    expect(t).toContain(SELF);
    expect(t).not.toContain(`resume:${SELF}`);
    expect(w.rex).toEqual([]);
    await ui.unmount();
  },
);

test("ZCC-33 on the desktop surface, even inside Rex: plain text", opts({}), async ($, on) => {
  world(on, { task: heldBy(HOLDER), env: IN_REX });
  await $.session.start(START);
  await $.command.run(RUN("ZCC-8"));
  const terminal = await mount($, "terminal");
  expect(text(await terminal.drawn())).toContain(`resume:${HOLDER}`);
  await terminal.unmount();
  const desktop = await mount($, "desktop");
  const t = text(await desktop.drawn());
  expect(t).toContain(HOLDER);
  expect(t).not.toContain(`resume:${HOLDER}`);
  await desktop.unmount();
});

// Keys, and the move and the archive of the shown task (ZCC-40).
type Node = { type?: string; props?: Record<string, unknown>; children?: Array<Node | string> };
type Drawn = {
  screen: string;
  keys: Array<string>;
  ownKeys: Array<string>;
  idle: Array<string>;
  dimmed: Array<string>;
};

/** The text on screen, the keys the hidden Buttons take, keys a visible Button carries, keys that do nothing, and the dim text. */
function look(tree: unknown): Drawn {
  const out: Drawn = { screen: "", keys: [], ownKeys: [], idle: [], dimmed: [] };
  const walk = (n: Node | string, isHidden: boolean, isDim: boolean): void => {
    if (typeof n === "string") {
      if (!isHidden) {
        out.screen += n;
        if (isDim) {
          out.dimmed.push(n);
        }
      }
      return;
    }
    const hidden = isHidden || n.props?.["display"] === "none";
    if (n.type === "Button" && typeof n.props?.["hotkey"] === "string") {
      const takers = hidden ? out.keys : out.ownKeys;
      const isIdle = String(n.props["key"]).startsWith("idle:");
      (isIdle ? out.idle : takers).push(n.props["hotkey"]);
    }
    const label = n.props?.["label"];
    if (n.children === undefined && typeof label === "string") {
      walk(label, hidden, isDim || n.props?.["dimColor"] === true);
    }
    for (const c of n.children ?? []) {
      walk(c, hidden, isDim || (n.type === "Text" && n.props?.["dimColor"] === true));
    }
    if (n.type !== "Text" && !hidden) {
      out.screen += "\n";
    }
  };
  walk(tree as Node, false, false);
  return out;
}

type Kit = Parameters<typeof mount>[0] & {
  session: { start: (a: typeof START) => Promise<unknown> };
  command: { run: (a: ReturnType<typeof RUN>) => Promise<unknown> };
};
const looked = async (
  $: Kit,
  surface: Parameters<typeof mount>[1] = "terminal",
  props: Record<string, unknown> = {},
): Promise<Drawn> => {
  const ui = await mount($, surface, props);
  const drawn = look(await ui.drawn());
  await ui.unmount();
  return drawn;
};
const pressed = async ($: Kit, ...keys: Array<string>): Promise<void> => {
  for (const key of keys) {
    const ui = await mount($);
    await ui.drawn();
    await ui.press({ key: `hotkey:${key}` });
    await ui.unmount();
  }
};
const opened = async ($: Kit, args: string): Promise<void> => {
  await $.session.start(START);
  await $.command.run(RUN(args));
};
const writes = (w: World): Array<Array<string>> =>
  w.runs.filter((argv) => argv[2] === "move" || argv[2] === "archive");
const envOf = (w: World, verb: string): Record<string, string> =>
  w.envs[w.runs.findIndex((argv) => argv[2] === verb)] ?? {};
const MOVE_TO_DONE = ["zinn", "task", "move", "ZCC-8", "Done", "--from", "In Progress", "--json"];
const VIEW_TASK = ["zinn", "task", "view", "ZCC-8", "--json"];

test(
  "ZCC-40 keys: each page takes its own, each once, drawn as a keycap that carries no hotkey itself",
  opts({}),
  async ($, on) => {
    world(on);
    await opened($, "ZCC-8");
    const page = async (keys: string): Promise<void> => {
      for (const surface of SURFACES) {
        const d = await looked($, surface);
        expect([...d.keys].sort().join("")).toBe([...keys].sort().join(""));
        expect(new Set(d.keys).size).toBe(d.keys.length);
        expect(d.ownKeys).toEqual([]);
        for (const key of d.keys) {
          // The archive question takes `b` without showing it.
          expect(d.screen.includes(`[${key}] `)).toBe(!(keys === "ynb" && key === "b"));
        }
      }
    };
    await page("123maprq"); // the task, three relations; nothing behind it
    await pressed($, "m");
    await page("123b"); // three other columns
    await pressed($, "b", "a");
    await page("ynb");
    await pressed($, "n", "p");
    await page("123456789tpbrq"); // the board
    await pressed($, "p");
    await page("123brq"); // the list of boards
  },
);

test(
  "ZCC-40 on the move and archive pages the pane's other keys do nothing, so a second press stays out of the prompt",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "ZCC-8");
    expect((await looked($)).idle).toEqual(["b"]); // nothing behind the task
    for (const [key, page] of [
      ["m", "Move to"],
      ["a", "Archive ZCC-8"],
    ] as const) {
      await pressed($, key);
      const d = await looked($);
      expect(d.idle).toContain(key);
      expect([...d.keys, ...d.idle].sort().join("")).toBe("123456789abmnpqrty");
      const reads = w.runs.length;
      const ui = await mount($);
      await ui.drawn();
      await ui.press({ key: `idle:${key}` });
      await ui.unmount();
      expect((await looked($)).screen).toContain(page);
      expect(w.runs).toHaveLength(reads);
      await pressed($, "b");
    }
  },
);

test("ZCC-40 t shows all tasks and fewer", opts({}), async ($, on) => {
  world(on);
  await opened($, "ZCC");
  expect((await looked($)).screen).toContain("[t] all tasks");
  await pressed($, "t");
  expect((await looked($)).screen).toContain("[t] fewer");
});

test(
  "ZCC-40 without the keyboard the footer is dim and says how to get it; never on mobile",
  opts({}),
  async ($, on) => {
    world(on);
    await opened($, "ZCC-8");
    const hint = "[ctrl+q] or [ctrl+x] then [tab]";
    const focused = await looked($);
    expect(focused.screen).not.toContain(hint);
    expect(focused.dimmed).not.toContain("move");
    const away = await looked($, "terminal", { isFocused: false });
    expect(away.screen).toContain(hint);
    expect(away.dimmed).toContain("move");
    expect(away.keys).toEqual(focused.keys);
    const phone = await looked($, "mobile", { isFocused: false });
    expect(phone.screen).not.toContain(hint);
    expect(phone.dimmed).not.toContain("move");
  },
);

test(
  "ZCC-40 move: the other columns in board order, the empty one too; a press writes with the shown column as --from, as the person",
  opts({}),
  async ($, on) => {
    const w = world(on, { env: { ZINN_CLIENT: "rex/0.9", AI_AGENT: "claude-code_agent" } });
    await opened($, "ZCC-8");
    await pressed($, "m");
    expect(w.runs.at(-1)).toEqual(["zinn", "project", "view", "ZCC", "--json"]);
    const list = (await looked($)).screen;
    expect(list).toContain("ZCC-8 | In Progress | Task detail pane");
    expect(list.match(/\[\d\] .*/g)).toEqual(["[1] Backlog", "[2] TODO", "[3] Done"]);
    expect(writes(w)).toEqual([]);
    await pressed($, "3");
    expect(writes(w)).toEqual([MOVE_TO_DONE]);
    expect(w.runs.at(-1)).toEqual(VIEW_TASK); // read again, and no board is open to read
    expect(w.toasts).toEqual(["ZCC-8 moved to Done"]);
    const page = (await looked($)).screen;
    expect(page).toContain(" · Done · ");
    expect(page).toContain("[m] move");
    const env = envOf(w, "move");
    expect(env["ZINN_CLIENT"]).toBe(`rex/0.9 zinn-claude-code:pane/${VERSION}`);
    for (const name of ["AI_AGENT", "CLAUDECODE", "CODEX_THREAD_ID", "ZINN_AGENT", "ZINN_MODEL"]) {
      expect(env[name]).toBe("");
    }
    expect(
      Object.keys(env).filter(
        (name) => name.includes("SESSION") && name !== "COPILOT_AGENT_SESSION_ID",
      ),
    ).toEqual([]);
    expect(Object.keys(envOf(w, "view"))).toEqual(["ZINN_CLIENT"]); // a read keeps the agent
    // The key map reads the task again too, from the clock and not inside the press.
    const before = w.runs.length;
    await w.clock.advance(10);
    expect(w.runs.slice(before)).toEqual([VIEW_TASK]);
    expect(w.envs.at(-1)?.["ZINN_CLIENT"]).toContain("zinn-claude-code:mentions/");
  },
);

test(
  "ZCC-40 move with the task's board behind: the board is read again and shows the new column",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "ZCC");
    await pressed($, "1"); // ZCC-8, the first task in flight
    await pressed($, "m", "2");
    expect(w.toasts).toEqual(["ZCC-8 moved to TODO"]);
    expect(names(w)).toEqual(["board:ZCC:ready", "task:ZCC-8:ready"]);
    const reads = w.runs.length;
    await pressed($, "b");
    expect(w.runs).toHaveLength(reads); // back reads nothing
    expect((await looked($)).screen).toMatch(/TODO 1\n/);
  },
);

test(
  "ZCC-40 a refused move: the CLI's reason, no success, the task read again and its new column shown",
  opts({}),
  async ($, on) => {
    const message = "ZCC-8 is in Done, not In Progress";
    const w = world(on, {
      write: {
        exitCode: 1,
        stdout: "",
        stderr: JSON.stringify({ error: { code: "conflict", message } }),
      },
    });
    await opened($, "ZCC-8");
    await pressed($, "m");
    w.changed = { column: "Done" }; // moved elsewhere while the list was open
    await pressed($, "1");
    expect(writes(w)).toHaveLength(1);
    expect(w.toasts).toHaveLength(1);
    expect(w.toasts[0]).toContain(message);
    expect(w.runs.at(-1)).toEqual(VIEW_TASK);
    expect((await looked($)).screen).toContain(" · Done · ");
    const reads = w.runs.length;
    await w.clock.advance(10);
    expect(w.runs).toHaveLength(reads); // nothing was written, so the key map stays
  },
);

test(
  "ZCC-40 a move and then a failed read: both are said, and the page takes keys again",
  opts({}),
  async ($, on) => {
    const w = world(on, { locksAfterWrite: true });
    await opened($, "ZCC-8");
    await pressed($, "m");
    await pressed($, "3");
    expect(w.toasts).toHaveLength(2);
    expect(w.toasts[0]).toBe("ZCC-8 moved to Done");
    expect(w.toasts[1]).toContain("not re-read");
    expect((await looked($)).keys).toContain("m");
  },
);

test(
  "ZCC-40 a digit pressed twice at once writes once and opens no relation; while the write runs only q is a key",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "ZCC-8");
    await pressed($, "m");
    let release = (): void => undefined;
    w.hold = new Promise((resolve) => {
      release = resolve;
    });
    const ui = await mount($);
    await ui.drawn();
    const both = Promise.all([ui.press({ key: "hotkey:3" }), ui.press({ key: "hotkey:3" })]);
    while (writes(w).length === 0) {
      await Promise.resolve();
    }
    const during = await looked($, "desktop"); // the terminal's drawing is the one being pressed
    expect(during.screen).toContain("Moving to Done…");
    expect(during.keys).toEqual(["q"]);
    release();
    await both;
    await ui.unmount();
    expect(writes(w)).toEqual([MOVE_TO_DONE]);
    expect(names(w)).toEqual(["task:ZCC-8:ready"]);
    expect(w.toasts).toEqual(["ZCC-8 moved to Done"]);
  },
);

test(
  "ZCC-40 columns that cannot be read: a toast, and the task's page stays",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "ZCC-8");
    w.locked = true;
    await pressed($, "m");
    expect(w.toasts).toHaveLength(1);
    expect(w.toasts[0]).toContain("database is locked");
    expect((await looked($)).screen).toContain("[m] move");
  },
);

test(
  "ZCC-40 a column past the ninth has no key and still moves by a click",
  opts({}),
  async ($, on) => {
    const columns = Array.from({ length: 11 }, (_, i) => ({ name: `Step ${i + 1}` }));
    const w = world(on, { project: { ...PROJECT, columns } });
    await opened($, "ZCC-8");
    await pressed($, "m");
    const list = await looked($);
    expect([...list.keys].sort().join("")).toBe("123456789b");
    expect(list.screen).toContain("Step 11");
    const ui = await mount($);
    await ui.drawn();
    await ui.press({ key: "move:Step 11" });
    await ui.unmount();
    expect(writes(w)[0]?.[4]).toBe("Step 11");
  },
);

test(
  "ZCC-40 archive: asked first; n and b leave without a write; y archives as the person, and the page stays, marked Archived",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "ZCC-8");
    for (const cancel of ["n", "b"]) {
      await pressed($, "a");
      expect((await looked($)).screen).toContain("Archive ZCC-8 from In Progress?");
      await pressed($, cancel);
      expect((await looked($)).screen).toContain("[a] archive");
    }
    expect(w.runs).toEqual([VIEW_TASK]);
    expect(w.closes).toEqual([]);
    await pressed($, "a", "y");
    expect(writes(w)).toEqual([["zinn", "task", "archive", "ZCC-8", "--json"]]);
    expect(envOf(w, "archive")["AI_AGENT"]).toBe("");
    expect(w.toasts).toEqual(["ZCC-8 archived"]);
    expect(names(w)).toEqual(["task:ZCC-8:ready"]);
    const page = await looked($);
    expect(page.screen).toContain("Archived");
    expect(page.keys).not.toContain("m"); // an archived task offers neither
    expect(page.keys).not.toContain("a");
    const reads = w.runs.length;
    await w.clock.advance(10);
    expect(w.runs.slice(reads)).toEqual([VIEW_TASK]); // the key map
  },
);

test(
  "ZCC-43 q empties the history once the pane is gone, so the next /zinn-show starts with one entry",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "ZCC-8");
    await pressed($, "p");
    await pressed($, "q");
    expect(w.heldAtClose).toEqual([2]); // still drawn while it closes
    expect(w.view()?.stack).toEqual([]);
    await $.command.run(RUN("ZCC-1"));
    expect(names(w)).toEqual(["task:ZCC-1:ready"]);
    expect((await looked($)).screen).not.toContain("back to");
  },
);

// A test has no close mark to press. A second plugin's close runs the pane's `ui.close` hook as the mark does,
// which the pane's own call from `q` does not.
test(
  "ZCC-43 a close the pane did not call empties the history",
  {
    plugins: [
      {
        name: "closer",
        register(on) {
          on("command.run", { command: "closer" }, async ($) => {
            await $.ui.close({ id: "zinn-show" });
            return {};
          });
        },
      },
    ],
  },
  async ($, on) => {
    const w = world(on);
    await opened($, "ZCC-8");
    await pressed($, "p");
    await $.command.run({ ...RUN(""), command: "closer" });
    expect(w.closes).toEqual(["zinn-show"]);
    expect(w.view()?.stack).toEqual([]);
  },
);

test(
  "ZCC-43 a write and its read that finish after q bring no entry back",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "ZCC-8");
    await pressed($, "m");
    let release = (): void => undefined;
    w.hold = new Promise((resolve) => {
      release = resolve;
    });
    const ui = await mount($);
    await ui.drawn();
    const moving = ui.press({ key: "hotkey:3" });
    while (writes(w).length === 0) {
      await Promise.resolve();
    }
    const during = await mount($, "desktop"); // the terminal's drawing is the one being pressed
    await during.drawn();
    await during.press({ key: "hotkey:q" });
    expect(w.view()?.stack).toEqual([]);
    await during.unmount();
    release();
    await moving;
    await ui.unmount();
    expect(w.runs.at(-1)).toEqual(VIEW_TASK);
    expect(w.view()?.stack).toEqual([]);
  },
);

/** Long enough for the poll to check, however far apart idle has spread its checks. */
const POLL_WAIT_MS = 60 * 60_000;
const FIRST_POLL_MS = 31_000;
const SLOW_WRITE_MS = 40_000;
/** The store changes outside the pane, and the poll finds it. */
async function polled(w: World): Promise<void> {
  w.activity += "+";
  await w.clock.advance(POLL_WAIT_MS);
}
const KEY_MAP_TOAST = (changes: string): string => `zinn: ${changes}`;

test(
  "ZCC-44 a move in the pane shows only the pane's toast, and the key map still reads the task",
  opts({}),
  async ($, on) => {
    const w = world(on, { mapped: true });
    await opened($, "ZCC-8");
    await pressed($, "m", "3");
    const before = w.runs.length;
    await w.clock.advance(10);
    expect(w.runs.slice(before)).toEqual([VIEW_TASK]);
    await polled(w);
    expect(w.toasts).toEqual(["ZCC-8 moved to Done"]);
  },
);

test("ZCC-44 a move made elsewhere still toasts", opts({}), async ($, on) => {
  const w = world(on, { mapped: true });
  await opened($, "ZCC-8");
  w.changed = { column: "Done" };
  await polled(w);
  expect(w.toasts).toEqual([KEY_MAP_TOAST("ZCC-8 -> Done")]);
});

test(
  "ZCC-44 later moves made elsewhere toast for a task the pane moved, back to where it was too",
  opts({}),
  async ($, on) => {
    const w = world(on, { mapped: true });
    await opened($, "ZCC-8");
    await pressed($, "m", "3");
    await w.clock.advance(10);
    w.changed = { column: "In Progress" };
    await polled(w);
    w.changed = { column: "Done" };
    await polled(w);
    expect(w.toasts).toEqual([
      "ZCC-8 moved to Done",
      KEY_MAP_TOAST("ZCC-8 -> In Progress"),
      KEY_MAP_TOAST("ZCC-8 -> Done"),
    ]);
  },
);

test(
  "ZCC-44 a move undone elsewhere before the key map reads it leaves nothing remembered",
  opts({}),
  async ($, on) => {
    const w = world(on, { mapped: true });
    await opened($, "ZCC-8");
    await pressed($, "m", "3");
    w.changed = { column: "In Progress" };
    await w.clock.advance(10);
    w.changed = { column: "Done" };
    await polled(w);
    expect(w.toasts).toEqual(["ZCC-8 moved to Done", KEY_MAP_TOAST("ZCC-8 -> Done")]);
  },
);

test(
  "ZCC-44 the poll finds the pane's move before the write returns: only the other task in that round toasts",
  opts({}),
  async ($, on) => {
    const w = world(on, { mapped: true });
    await opened($, "ZCC-8");
    await pressed($, "m");
    // The write answers after the poll's first check.
    w.hold = w.clock.sleep(SLOW_WRITE_MS);
    const ui = await mount($);
    await ui.drawn();
    const press = ui.press({ key: "hotkey:3" });
    while (writes(w).length === 0) {
      await Promise.resolve();
    }
    w.changed = { column: "Done" };
    w.other = { column: "TODO" };
    w.activity += "+";
    await w.clock.advance(FIRST_POLL_MS);
    expect(w.toasts).toEqual([KEY_MAP_TOAST("ZCC-6 -> TODO")]);
    await w.clock.advance(SLOW_WRITE_MS);
    await press;
    await ui.unmount();
    await w.clock.advance(10);
    expect(w.toasts).toEqual([KEY_MAP_TOAST("ZCC-6 -> TODO"), "ZCC-8 moved to Done"]);
  },
);

test("ZCC-44 a refused move leaves nothing remembered", opts({}), async ($, on) => {
  const w = world(on, {
    mapped: true,
    write: {
      exitCode: 1,
      stdout: "",
      stderr: JSON.stringify({ error: { code: "conflict", message: "moved" } }),
    },
  });
  await opened($, "ZCC-8");
  await pressed($, "m", "3");
  w.changed = { column: "Done" };
  await polled(w);
  expect(w.toasts).toHaveLength(2);
  expect(w.toasts[1]).toBe(KEY_MAP_TOAST("ZCC-8 -> Done"));
});

test(
  "ZCC-45 move list: each column name in its column's colour, by category, then name, then position",
  opts({}),
  async ($, on) => {
    const columns = [
      { name: "Later", category: "backlog" },
      { name: "Next", category: "todo" },
      { name: "In Progress", category: "in_progress" },
      { name: "Check", category: "review" },
      { name: "Shipped", category: "done" },
      { name: "Dropped", category: "cancelled" },
      { name: "Review" },
      { name: "Somewhere" },
      { name: "Last", is_last: true },
    ];
    world(on, { project: { ...PROJECT, columns } });
    await opened($, "ZCC-8");
    await pressed($, "m");
    const ui = await mount($);
    const colours = new Map<string, unknown>();
    const walk = (n: Node): void => {
      const [first] = n.children ?? [];
      if (n.type === "Text" && typeof first === "string") {
        colours.set(first, n.props?.["color"]);
      }
      for (const c of n.children ?? []) {
        if (typeof c !== "string") {
          walk(c);
        }
      }
    };
    walk((await ui.drawn()) as Node);
    await ui.unmount();
    const names = ["In Progress", ...columns.map((c) => c.name).filter((n) => n !== "In Progress")];
    expect(names.map((n) => [n, colours.get(n)])).toEqual([
      ["In Progress", "suggestion"], // the first line
      ["Later", "inactive"],
      ["Next", undefined],
      ["Check", "warning"],
      ["Shipped", "success"],
      ["Dropped", "inactive"],
      ["Review", "warning"],
      ["Somewhere", "suggestion"], // neither first nor last: in flight
      ["Last", "success"],
    ]);
  },
);

/**
 * The kit raises no key at the prompt, so the hook is taken from the pane's registration and run over a stubbed `$`
 * that reads the state the loaded plugin wrote.
 */
function promptKey(w: World, o: { draft?: string; panes?: Array<string> | "throw" } = {}) {
  type Run = ($: unknown, e: unknown, next: () => Promise<unknown>) => Promise<unknown>;
  let matcher: unknown;
  let hook: Run | undefined;
  let caught: Run | undefined;
  registerPane(
    ((event: string, narrowedTo: unknown, run: Run) => {
      if (event === "ui.key") {
        matcher = narrowedTo;
        hook = run;
      }
      return {
        catch: (recover: Run) => {
          if (event === "ui.key") {
            caught = recover;
          }
        },
      };
    }) as never,
    {},
  );
  const seen = {
    opens: [] as Array<unknown>,
    toasts: [] as Array<string>,
    scrolls: 0,
    passed: 0,
  };
  const panes = o.panes ?? ["zinn-show"];
  const $ = {
    ui: {
      panes: async () => {
        if (panes === "throw") {
          throw new Error("no panes");
        }
        return panes.map((id) => ({ id }));
      },
      open: async (args: unknown) => {
        seen.opens.push(args);
        return { isPlaced: true };
      },
      toast: (message: string) => {
        seen.toasts.push(message);
      },
      scroll: async () => {
        seen.scrolls += 1;
      },
    },
    prompt: { read: async () => ({ text: o.draft ?? "", cursor: 0 }) },
    state: { get: async () => ({ value: w.raw(), version: 1 }) },
  };
  const next = async () => {
    seen.passed += 1;
    return {};
  };
  const press = async (): Promise<unknown> => {
    const e = { component: "Prompt", requestId: "site:prompt", key: "q", ctrl: true };
    return hook!($, e, next).catch(() => caught!($, e, next));
  };
  return { matcher, seen, press };
}

test(
  "ZCC-47 Ctrl+Q at an empty prompt focuses the open pane, titled and sized for its page, which stays as it was",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "");
    const pages = [
      { args: "", title: "boards", rows: 20, columns: 80 },
      { args: "ZCC", title: "ZCC board", rows: 24, columns: 100 },
      { args: "ZCC-8", title: "ZCC-8", rows: 24, columns: 80 },
    ];
    for (const { args, title, rows, columns } of pages) {
      await $.command.run(RUN(args));
      const before = w.raw();
      const runs = w.runs.length;
      const key = promptKey(w);
      expect(key.matcher).toEqual({ component: "Prompt", key: "q", ctrl: true }); // a plain q never waits
      expect(await key.press()).toEqual({});
      expect(key.seen).toEqual({
        opens: [{ id: "zinn-show", title, focus: true, rows, columns }],
        toasts: [],
        scrolls: 0,
        passed: 0,
      });
      expect(w.raw()).toBe(before);
      expect(w.runs).toHaveLength(runs);
    }
  },
);

test(
  "ZCC-47 Ctrl+Q with text in the prompt opens nothing and names the keys that work",
  opts({}),
  async ($, on) => {
    const w = world(on);
    await opened($, "ZCC-8");
    const key = promptKey(w, { draft: "half a sentence" });
    expect(await key.press()).toEqual({});
    expect(key.seen.opens).toEqual([]);
    expect(key.seen.passed).toBe(0);
    expect(key.seen.toasts).toHaveLength(1);
    expect(key.seen.toasts[0]).toContain("ctrl+x");
    expect(key.seen.toasts[0]).toContain("tab");
  },
);

test("ZCC-47 Ctrl+Q goes on with no pane open, and after a failure", opts({}), async ($, on) => {
  const w = world(on);
  await opened($, "ZCC-8");
  for (const panes of [[], "throw"] as const) {
    const key = promptKey(w, { panes: panes === "throw" ? panes : [...panes] });
    await key.press();
    expect(key.seen).toEqual({ opens: [], toasts: [], scrolls: 0, passed: 1 });
  }
});
