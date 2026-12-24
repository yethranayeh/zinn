import type { installConsumer } from "./package-fixture.ts";

import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { sidecarFileName } from "../pkg/sidecar.ts";
import { hostVersion, packInspector, run } from "./package-fixture.ts";

const START_TIMEOUT_MS = 30_000;
const POLL_MS = 50;
/** How long the screen must stay unchanged for the pointer to count as handled. */
const POINTER_SETTLE_MS = 150;
/** The host draws each frame between synchronized-output markers. */
const FRAME_END = "\x1b[?2026l";
const FRAME_START = "\x1b[?2026h";
async function until(predicate: () => boolean, failure: () => string) {
  const started = Date.now();
  while (!predicate()) {
    assert.ok(Date.now() - started < START_TIMEOUT_MS, failure());
    await Bun.sleep(POLL_MS);
  }
}

/** The visible cells of a host PTY stream, applying cursor moves and line erases. */
function screenGrid(raw: string, rows = 45, columns = 140): Array<Array<string>> {
  const screen = Array.from({ length: rows }, () => Array.from({ length: columns }, () => " "));
  let row = 0;
  let column = 0;
  for (let index = 0; index < raw.length;) {
    const char = raw[index]!;
    if (char === "\x1b") {
      // oxlint-disable-next-line eslint/no-control-regex -- Parse ANSI cursor commands from the host.
      const csi = /^\x1b\[([0-9;?]*)([A-Za-z])/.exec(raw.slice(index));
      if (csi !== null) {
        const params = csi[1]!
          .replace("?", "")
          .split(";")
          .map((value) => (value === "" ? 0 : Number(value)));
        const command = csi[2]!;
        const first = params[0] ?? 0;
        if (command === "H" || command === "f") {
          row = Math.max(0, (params[0] || 1) - 1);
          column = Math.max(0, (params[1] || 1) - 1);
        } else if (command === "G") {
          column = Math.max(0, (first || 1) - 1);
        } else if (command === "A") {
          row = Math.max(0, row - (first || 1));
        } else if (command === "B") {
          row = Math.min(rows - 1, row + (first || 1));
        } else if (command === "C") {
          column = Math.min(columns - 1, column + (first || 1));
        } else if (command === "D") {
          column = Math.max(0, column - (first || 1));
        } else if (command === "J" && (first === 2 || first === 3)) {
          for (const line of screen) {
            line.fill(" ");
          }
        } else if (command === "K") {
          screen[row]!.fill(" ", column);
        }
        index += csi[0].length;
        continue;
      }
      // oxlint-disable-next-line eslint/no-control-regex -- Skip terminal operating-system commands.
      const osc = /^\x1b\][^\x07]*\x07/.exec(raw.slice(index));
      if (osc !== null) {
        index += osc[0].length;
        continue;
      }
      index += 1;
      continue;
    }
    if (char === "\r") {
      column = 0;
    } else if (char === "\n") {
      row = Math.min(rows - 1, row + 1);
    } else if (char >= " ") {
      if (row >= 0 && row < rows && column >= 0 && column < columns) {
        screen[row]![column] = char;
      }
      column += 1;
    }
    index += 1;
  }
  return screen;
}

function screenText(raw: string, rows = 45, columns = 140): Array<string> {
  return screenGrid(raw, rows, columns).map((line) => line.join("").trimEnd());
}

/** The 1-based terminal cell where text last appears on the visible screen. */
function textPosition(raw: string, text: string): { row: number; column: number } {
  const screen = screenGrid(raw);
  let found: { row: number; column: number } | undefined;
  for (const [row, line] of screen.entries()) {
    const rowText = line.join("");
    for (
      let at = rowText.indexOf(text);
      at !== -1;
      at = rowText.indexOf(text, at + 1)
    ) {
      found = { row: row + 1, column: at + 1 };
    }
  }
  assert.ok(found !== undefined, `${text} is not on the visible screen`);
  return found;
}

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const currentCLI = resolve(import.meta.dir, "../../../../packages/cli/index.ts");

/** Puts a `zinn` wrapper first on PATH that records each CLI call before running `cli`. */
function recordCalls(directory: string, cli: string): string {
  const calls = join(directory, "zinn-calls.log");
  writeFileSync(calls, "");
  const wrapper = join(directory, "bin", "zinn");
  mkdirSync(join(directory, "bin"), { recursive: true });
  writeFileSync(
    wrapper,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> ${shellQuote(calls)}\nexec ${shellQuote(process.execPath)} ${shellQuote(cli)} "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  return calls;
}

/** Loads an extracted package through the host's own TUI loader in an isolated PTY. */
export async function verifyHost(
  fixture: ReturnType<typeof packInspector>,
  consumer: ReturnType<typeof installConsumer>,
) {
  const updated = packInspector(true);
  const app = join(fixture.directory, "app");
  mkdirSync(app);
  const configDirectory = join(fixture.env.XDG_CONFIG_HOME!, "opencode");
  mkdirSync(configDirectory, { recursive: true });
  writeFileSync(
    join(configDirectory, "opencode.json"),
    JSON.stringify({
      enabled_providers: [],
      share: "disabled",
      plugins: [{ package: fixture.extracted, options: { rows: 2, current: "glyph" } }],
    }),
  );
  const env = {
    ...consumer.env,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
  };
  let serverOutput = "";
  const server = Bun.spawn([consumer.host, "serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: app,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const drain = async (stream: ReadableStream<Uint8Array>, receive: (text: string) => void) => {
    const decoder = new TextDecoder();
    for await (const bytes of stream) {
      receive(decoder.decode(bytes, { stream: true }));
    }
  };
  const drains = [
    drain(server.stdout, (text) => {
      serverOutput += text;
    }),
    drain(server.stderr, (text) => {
      serverOutput += text;
    }),
  ];
  try {
    await until(
      () =>
        /server listening on (http:\/\/[^\s]+)/.test(serverOutput) &&
        /server password (\S+)/.test(serverOutput),
      () => "Isolated OpenCode server did not start",
    );
    const base = /server listening on (http:\/\/[^\s]+)/.exec(serverOutput)![1]!;
    const password = /server password (\S+)/.exec(serverOutput)![1]!;
    const request = async (path: string, body?: unknown) => {
      const response = await fetch(new URL(path, base), {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: `Basic ${btoa(`opencode:${password}`)}`,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      assert.ok(response.ok, `${path}: ${response.status} ${text}`);
      return text === "" ? undefined : JSON.parse(text);
    };
    const waitForPlugin = async (id: string) => {
      const started = Date.now();
      while (true) {
        const response = await request("/api/plugin");
        const list = Array.isArray(response) ? response : response.data;
        const found = list.find((plugin: { id?: string }) => plugin.id === id);
        if (found) {
          return found;
        }
        assert.ok(Date.now() - started < START_TIMEOUT_MS, `Server did not list plugin ${id}`);
        await Bun.sleep(POLL_MS);
      }
    };
    const original = (
      await request("/api/session", {
        title: "Inspector fixture template",
        location: { directory: app },
      })
    ).data;
    const root = {
      ...original,
      id: `${original.id}_root`,
      title: "Inspector fixture conversation",
    };
    const child = {
      ...original,
      id: `${original.id}_child`,
      parentID: root.id,
      title: "Inspector fixture child",
    };
    const message = {
      id: "msg_inspector_fixture",
      type: "user",
      time: { created: Date.now() },
      text: "Inspect PKG-1, PKG-2, PKG-3, PKG-4 and PKG-999",
    };
    await request("/api/experimental/session/import", {
      info: root,
      messages: [message],
      location: { directory: app },
    });
    await request("/api/experimental/session/import", {
      info: child,
      messages: [],
      location: { directory: app },
    });
    // A conversation in another directory, which a claim on PKG-2 points to.
    const elsewhere = join(fixture.directory, "elsewhere");
    mkdirSync(elsewhere);
    const otherTemplate = (
      await request("/api/session", {
        title: "Inspector fixture template",
        location: { directory: elsewhere },
      })
    ).data;
    const other = {
      ...otherTemplate,
      id: `${otherTemplate.id}_other`,
      title: "Inspector fixture other directory",
    };
    const otherMarker = "Other directory conversation marker";
    await request("/api/experimental/session/import", {
      info: other,
      messages: [
        {
          id: "msg_inspector_fixture_other",
          type: "user",
          time: { created: Date.now() },
          text: otherMarker,
        },
      ],
      location: { directory: elsewhere },
    });
    const unknownSession = "ses_inspector_fixture_unknown";
    run(
      [
        process.execPath,
        consumer.releasedCLI,
        "task",
        "create",
        "PKG",
        "--title",
        "Archived reference",
        "--json",
      ],
      app,
      env,
    );
    run([process.execPath, consumer.releasedCLI, "task", "archive", "PKG-4"], app, env);
    run(
      [
        process.execPath,
        consumer.releasedCLI,
        "task",
        "comment",
        "create",
        "PKG-1",
        "--text",
        "Child activity",
      ],
      app,
      { ...env, OPENCODE_SESSION_ID: child.id },
    );
    run(
      [
        process.execPath,
        consumer.releasedCLI,
        "task",
        "comment",
        "create",
        "PKG-3",
        "--text",
        "Root activity",
      ],
      app,
      { ...env, ZINN_SESSION_ID: root.id },
    );
    run([process.execPath, consumer.releasedCLI, "task", "move", "PKG-3", "Done"], app, env);
    run(
      [
        process.execPath,
        consumer.releasedCLI,
        "task",
        "comment",
        "create",
        "PKG-4",
        "--text",
        "Archived child activity",
      ],
      app,
      { ...env, OPENCODE_SESSION_ID: child.id },
    );
    const log = join(fixture.directory, "inspector.log");
    // The first launch uses the released CLI. Later launches use this source's CLI.
    let cli = consumer.releasedCLI;
    const calls = join(fixture.directory, "zinn-calls.log");
    const config = join(configDirectory, "cli.json");
    const serverConfig = join(configDirectory, "opencode.json");
    const frames: Array<string> = [];
    const launch = async (
      plugins: Array<unknown>,
      mode: "install" | "update" | "remove" | "hidden" | "settings",
    ) => {
      writeFileSync(
        config,
        JSON.stringify(mode === "hidden" ? { plugins, session: { sidebar: "hide" } } : { plugins }),
      );
      writeFileSync(
        serverConfig,
        JSON.stringify({ enabled_providers: [], share: "disabled", plugins }),
      );
      const expectedPackage = (plugins[0] as { package?: string } | undefined)?.package;
      const reconcileStarted = Date.now();
      while (true) {
        const response = await request("/api/plugin");
        const list = Array.isArray(response) ? response : response.data;
        const current = list.find((plugin: { id?: string }) => plugin.id === "zinn");
        const currentPath =
          current?.source?.type === "local" ? current.source.path : undefined;
        if (
          expectedPackage === undefined ? current === undefined : currentPath === expectedPackage
        ) {
          break;
        }
        assert.ok(
          Date.now() - reconcileStarted < START_TIMEOUT_MS,
          `The server did not reconcile ${expectedPackage ?? "removed"} plugin: ${JSON.stringify(current)}`,
        );
        await Bun.sleep(POLL_MS);
      }
      writeFileSync(log, "");
      recordCalls(fixture.directory, cli);
      let output = "";
      const shownScreen = () => screenText(output).join("\n");
      const tui = Bun.spawn([consumer.host, "--server", base, "--session", root.id, app], {
        cwd: app,
        env: {
          ...env,
          OPENCODE_SERVER_PASSWORD: password,
          ZINN_INSPECTOR_LOG: log,
          TERM: "xterm-256color",
        },
        terminal: {
          cols: 140,
          rows: 45,
          data(terminal, bytes) {
            const text = new TextDecoder().decode(bytes);
            output += text;
            if (text.includes("\x1b[c")) {
              terminal.write("\x1b[?1;2c");
            }
            if (text.includes("\x1b[>c")) {
              terminal.write("\x1b[>0;0;0c");
            }
            if (text.includes("\x1b[?u")) {
              terminal.write("\x1b[?0u");
            }
          },
        },
      });
      try {
        if (mode === "remove") {
          await until(
            () => output.includes("Inspector fixture conversation"),
            () => `Removed-plugin TUI did not open: ${output.slice(-1000)}`,
          );
          assert.equal(readFileSync(log, "utf8"), "", "Removed inspector still loaded");
        } else if (mode === "hidden") {
          await until(
            () => shownScreen().includes("Inspect PKG-1, PKG-2, PKG-3, PKG-4 and PKG-999"),
            () => `Hidden-sidebar TUI did not open: ${shownScreen()}`,
          );
          // The prompt must render before it takes the slash command.
          await until(
            () => shownScreen().includes("Build · No provider selected"),
            () => `Hidden-sidebar TUI prompt did not render: ${shownScreen()}`,
          );
          assert.ok(!output.includes("ZINN"), "The hidden sidebar rendered the inspector");
          const pickers = () =>
            readFileSync(log, "utf8")
              .split("\n")
              .filter((line) => line.includes("picker opened"));
          tui.terminal!.write("/zinn");
          await until(
            () => shownScreen().includes("Search every task in the store"),
            () => `The slash command did not appear: ${shownScreen()}`,
          );
          tui.terminal!.write("\r");
          await until(
            () => pickers().length === 1,
            () => `Board picker did not open without the sidebar: ${shownScreen()}`,
          );
          const boardPicker = pickers()[0]!;
          assert.equal(
            JSON.parse(boardPicker.slice(boardPicker.indexOf("{"))).options,
            3,
            "Board picker included archived tasks",
          );
          // The board picker may be served from the plugin server's fresh cache, so it makes no read or one read.
          const taskListCalls = readFileSync(calls, "utf8")
            .split("\n")
            .filter((line) => line.startsWith("task list"));
          assert.ok(
            taskListCalls.length <= 1,
            `Board picker read the board more than once: ${taskListCalls.join(" | ")}`,
          );
          for (const call of taskListCalls) {
            assert.equal(
              call,
              "task list --all --json",
              "The board picker read the board outside the plugin server",
            );
          }
          await until(
            () => shownScreen().includes("Zinn | all tasks"),
            () => `The board picker did not render: ${shownScreen()}`,
          );
          tui.terminal!.write("\x1b");
          await until(
            () => !shownScreen().includes("Zinn | all tasks"),
            () => `The board picker did not close: ${shownScreen()}`,
          );
          tui.terminal!.write("\x10");
          await until(
            () => shownScreen().includes("Zinn: task keys in this chat"),
            () => `The command palette did not open: ${shownScreen()}`,
          );
          tui.terminal!.write("zinn.chat");
          await until(
            () => shownScreen().includes("zinn.chat"),
            () => `The command palette did not take the query: ${shownScreen()}`,
          );
          tui.terminal!.write("\r");
          await until(
            () => pickers().length === 2,
            () => `Chat picker did not open without the sidebar: ${shownScreen()}`,
          );
          const chatPicker = pickers()[1]!;
          assert.equal(
            JSON.parse(chatPicker.slice(chatPicker.indexOf("{"))).options,
            4,
            "Chat picker did not include every known key",
          );
        } else if (mode === "settings") {
          await until(
            () =>
              readFileSync(log, "utf8").includes("board keys loaded") && output.includes("ZINN"),
            () => `Settings TUI did not render: ${output.slice(-1000)}`,
          );
          const diagnostics = readFileSync(log, "utf8");
          assert.ok(
            diagnostics.includes('"rows":2'),
            "Settings TUI did not start from the configured rows",
          );
          tui.terminal!.write("\x10");
          await until(
            () => shownScreen().includes("Zinn: settings"),
            () => `The command palette did not open: ${shownScreen()}`,
          );
          tui.terminal!.write("zinn.settings");
          await until(
            () => shownScreen().includes("zinn.settings"),
            () => `The command palette did not take the query: ${shownScreen()}`,
          );
          tui.terminal!.write("\r");
          await until(
            () => readFileSync(log, "utf8").includes("settings opened"),
            () => `Settings menu did not open: ${shownScreen()}`,
          );
          await until(
            () =>
              shownScreen().includes("Zinn | settings") && shownScreen().includes("Sidepanel rows"),
            () => `Settings menu did not render: ${shownScreen()}`,
          );
          tui.terminal!.write("\r");
          await until(
            () => readFileSync(log, "utf8").includes('"choice":"rows:1"'),
            () =>
              `Settings menu did not apply a choice: ${readFileSync(log, "utf8")} ${output.slice(-1000)}`,
          );
          const changed = readFileSync(log, "utf8")
            .split("\n")
            .find((line) => line.includes("setting changed"))!;
          assert.equal(
            JSON.parse(changed.slice(changed.indexOf("{"))).rows,
            1,
            "The changed option did not take effect",
          );
          await until(
            () => {
              const screen = shownScreen();
              return screen.includes("Zinn | settings") && screen.includes("Sidepanel rows 1 row");
            },
            () => `Settings menu did not show the changed option: ${shownScreen()}`,
          );
          tui.terminal!.write("\x1b");
          await until(
            () => !shownScreen().includes("Zinn | settings"),
            () => `Settings menu did not close: ${shownScreen()}`,
          );
        } else {
          await until(
            () =>
              readFileSync(log, "utf8").includes("board keys loaded") && output.includes("ZINN"),
            () => `Inspector did not render: ${readFileSync(log, "utf8")} ${output.slice(-2000)}`,
          );
          const taskListCount = () =>
            readFileSync(calls, "utf8")
              .split("\n")
              .filter((line) => line.startsWith("task list")).length;
          if (mode === "install") {
            // The first launch reads the board once at mount, then leaves it to the plugin server's cache.
            await until(
              () => taskListCount() === 1,
              () =>
                `The sidebar did not read the board once at mount: ${readFileSync(calls, "utf8")}`,
            );
            await Bun.sleep(1_500);
            assert.equal(taskListCount(), 1, "The sidebar re-read the board while idle");
          }
          const diagnostics = readFileSync(log, "utf8");
          const expectedArtifact =
            mode === "update" ? "updated inspector artifact" : "plugin options";
          assert.ok(
            diagnostics.includes(expectedArtifact),
            "Expected package content did not load",
          );
          assert.ok(diagnostics.includes('"rows":2'), "Package update lost configured options");
          assert.ok(
            diagnostics.includes('"zinn.chat"') &&
              diagnostics.includes('"zinn.board"') &&
              diagnostics.includes('"zinn.settings"'),
            "Inspector commands were not registered",
          );
          assert.ok(
            diagnostics.includes(root.id) && diagnostics.includes(child.id),
            "Host family did not include root and child",
          );
          await until(
            () => ["3 tasks", "PKG-1", "PKG-2", "PKG-3"].every((text) => output.includes(text)),
            () => `Sidebar rows did not render: ${output.slice(-2000)}`,
          );
          await until(
            () =>
              output.includes("⧗") && readFileSync(log, "utf8").includes("activity probes settled"),
            () => "Family activity glyph did not render",
          );
          const settledLine = readFileSync(log, "utf8")
            .split("\n")
            .find((line) => line.includes("activity probes settled"))!;
          const matches = JSON.parse(settledLine.slice(settledLine.indexOf("{")))
            .matches as Array<string>;
          assert.ok(
            matches.includes("PKG-1") && matches.includes("PKG-3") && matches.includes("PKG-4"),
            "Root and child task activity was not recognized",
          );
          assert.ok(!matches.includes("PKG-2"), "Unrelated task received a conversation mark");
          await until(
            () => readFileSync(log, "utf8").includes(" scan "),
            () => "The scan was not logged",
          );
          const scanLine = readFileSync(log, "utf8")
            .split("\n")
            .filter((line) => line.includes(" scan "))
            .at(-1)!;
          const scan = JSON.parse(scanLine.slice(scanLine.indexOf("{")));
          assert.equal(scan.known, 4, "The archived reference was not loaded as a known task");
          assert.deepEqual(
            scan.unknownKeys,
            ["PKG-999"],
            "A genuinely missing key was not kept unknown",
          );
          await until(
            () => output.includes("Archived reference"),
            () => `The archived row did not render: ${output.slice(-2000)}`,
          );
          const activityCalls = readFileSync(calls, "utf8")
            .split("\n")
            .filter((line) => line.startsWith("activity list"));
          assert.ok(activityCalls.length > 0, "The mount made no activity read");
          assert.equal(
            new Set(activityCalls).size,
            activityCalls.length,
            `The mount repeated an activity read: ${activityCalls.join(" | ")}`,
          );
          const taskListsBeforePicker = taskListCount();
          tui.terminal!.write("/zinn");
          await until(
            () => shownScreen().includes("Search every task in the store"),
            () => `The slash command did not appear: ${shownScreen()}`,
          );
          tui.terminal!.write("\r");
          await until(
            () => readFileSync(log, "utf8").includes("picker opened"),
            () => `Task picker did not open: ${shownScreen()}`,
          );
          const boardPicker = readFileSync(log, "utf8")
            .split("\n")
            .find((line) => line.includes("picker opened"))!;
          assert.equal(
            JSON.parse(boardPicker.slice(boardPicker.indexOf("{"))).options,
            3,
            "Board picker included archived tasks",
          );
          assert.equal(
            taskListCount(),
            taskListsBeforePicker,
            "The board picker re-read the board with the sidebar loaded",
          );
          const capabilityCalls = () =>
            readFileSync(calls, "utf8")
              .split("\n")
              .filter((line) => line === "capabilities --json").length;
          // With the glyph option the sidebar reads the description once at mount, and the
          // task detail shares that read.
          await until(
            () => capabilityCalls() === 1,
            () =>
              `The sidebar did not read the CLI's description once at mount: ${readFileSync(calls, "utf8")}`,
          );
          tui.terminal!.write("\r");
          await until(
            () => readFileSync(log, "utf8").includes('"kind":"ready"'),
            () => `Task detail did not settle as ready: ${readFileSync(log, "utf8")}`,
          );
          assert.equal(capabilityCalls(), 1, "Opening a task read the CLI's description again");
          await until(
            () => readFileSync(log, "utf8").includes('"excerpt":true'),
            () => `Task detail did not show the mention excerpt: ${readFileSync(log, "utf8")}`,
          );
          if (mode === "install") {
            // The detail actions: cancel a move, refuse a stale move, then move for real.
            const logText = () => readFileSync(log, "utf8");
            const callsText = () => readFileSync(calls, "utf8");
            const logCount = (needle: string) =>
              logText()
                .split("\n")
                .filter((line) => line.includes(needle)).length;
            const settledLine = () =>
              logText()
                .split("\n")
                .filter((line) => line.includes("detail write settled"))
                .at(-1);
            const readyCount = () =>
              logText()
                .split("\n")
                .filter(
                  (line) =>
                    line.includes("detail settled") &&
                    line.includes('"key":"PKG-1"') &&
                    line.includes('"kind":"ready"'),
                ).length;
            assert.ok(
              logText().includes('"key":"PKG-1"'),
              "The opened detail was not PKG-1, so the move flow cannot run",
            );
            assert.ok(
              !callsText().includes("project column list"),
              "The inspector read the columns before a move was asked for",
            );
            const pluginMoves = () =>
              callsText()
                .split("\n")
                .filter((line) => line.startsWith("task move PKG-1"));
            // Cancelling the column picker writes nothing and reopens the detail.
            // The first opening clicks the Move… row instead of pressing its key.
            await until(
              () => output.includes("Move…"),
              () => `The detail did not offer the move action: ${output.slice(-2000)}`,
            );
            const { row: moveRowAt, column: moveColumnAt } = textPosition(output, "Move…");
            tui.terminal!.write(`\x1b[<35;${moveColumnAt};${moveRowAt}M`);
            await Bun.sleep(300);
            tui.terminal!.write(`\x1b[<0;${moveColumnAt};${moveRowAt}M`);
            tui.terminal!.write(`\x1b[<0;${moveColumnAt};${moveRowAt}m`);
            await until(
              () => logText().includes("detail move picker opened"),
              () => `The move picker did not open: ${output.slice(-2000)}`,
            );
            await until(
              () => shownScreen().includes("Move PKG-1 to"),
              () => `The move picker did not render: ${shownScreen()}`,
            );
            assert.ok(
              callsText().includes("project column list PKG --json"),
              "The move picker did not read the project's columns",
            );
            const reopenedAfterCancel = logCount("detail reopened");
            tui.terminal!.write("\x1b");
            await until(
              () => logCount("detail reopened") > reopenedAfterCancel,
              () => `Cancelling the move did not reopen the detail: ${logText()}`,
            );
            assert.deepEqual(pluginMoves(), [], "Cancelling the move picker wrote to the store");
            await until(
              () => readyCount() >= 2,
              () => `The detail did not reload after the cancelled move: ${logText()}`,
            );
            const taskListsBeforeConflict = taskListCount();
            // Another client moves the task while its picker is open, so the
            // write's --from guard refuses and the alert says so before reopening.
            // Picking the destination writes at once, with no confirmation step.
            tui.terminal!.write("m");
            await until(
              () => shownScreen().includes("Move PKG-1 to"),
              () => `The move picker did not render again: ${shownScreen()}`,
            );
            run([process.execPath, cli, "task", "move", "PKG-1", "Doing", "--json"], app, env);
            tui.terminal!.write("Review");
            await Bun.sleep(400);
            tui.terminal!.write("\r");
            await until(
              () => settledLine()?.includes('"result":"failed"') === true,
              () => `The stale move did not settle as refused: ${logText()}`,
            );
            assert.deepEqual(pluginMoves(), ["task move PKG-1 Review --from Backlog --json"]);
            await until(
              () => shownScreen().includes("Could not move PKG-1"),
              () => `The refused move did not say so: ${shownScreen()}`,
            );
            const reopenedAfterRefusal = logCount("detail reopened");
            tui.terminal!.write("\r");
            await until(
              () => logCount("detail reopened") > reopenedAfterRefusal,
              () => `The refused move did not reopen the detail: ${logText()}`,
            );
            assert.ok(
              taskListCount() > taskListsBeforeConflict,
              "The refused move did not refresh the board snapshot",
            );
            // The reopened detail shows the column the other client chose, and moving
            // from there succeeds and puts the fixture store back where it started.
            await until(
              () => shownScreen().includes("Doing"),
              () => `The reopened detail did not show the new column: ${shownScreen()}`,
            );
            await until(
              () => readyCount() >= 3,
              () => `The reopened detail did not settle after the refused move: ${logText()}`,
            );
            tui.terminal!.write("m");
            await until(
              () => shownScreen().includes("Move PKG-1 to"),
              () => `The move picker did not render a third time: ${shownScreen()}`,
            );
            const reopenedAfterRestore = logCount("detail reopened");
            tui.terminal!.write("Backlog");
            await Bun.sleep(400);
            tui.terminal!.write("\r");
            await until(
              () => settledLine()?.includes('"result":"done"') === true,
              () => `The restoring move did not settle as done: ${logText()}`,
            );
            assert.deepEqual(pluginMoves(), [
              "task move PKG-1 Review --from Backlog --json",
              "task move PKG-1 Backlog --from Doing --json",
            ]);
            await until(
              () => logCount("detail reopened") > reopenedAfterRestore,
              () => `The restoring move did not reopen the detail: ${logText()}`,
            );
          }
          if (mode === "update") {
            const logLines = () => readFileSync(log, "utf8").split("\n");
            const logCount = (needle: string) =>
              logLines().filter((line) => line.includes(needle)).length;
            const lastLogLine = (needle: string) =>
              logLines()
                .filter((line) => line.includes(needle))
                .at(-1);
            /** Waits for a frame that starts after `from`, so input written at `from` has rendered. */
            const rendered = async (from: number, failure: () => string) =>
              until(() => {
                const end = output.indexOf(FRAME_END, from);
                return end !== -1 && output.lastIndexOf(FRAME_START, end) >= from;
              }, failure);
            const capabilities = JSON.parse(
              run([process.execPath, currentCLI, "capabilities", "--json"], app, env),
            );
            const taskSection = capabilities.views.taskDetail.sections.find(
              (section: { id: string }) => section.id === "task",
            );
            const holderItem = taskSection?.items.find(
              (item: { role: string }) => item.role === "claimSession",
            );
            assert.ok(holderItem?.label, "The CLI views block has no claim session label");
            const holderLabel = holderItem.label;
            // Opens a task's detail through the board picker and clicks its claim holder's session.
            const openHolder = async (key: string, sessionID: string) => {
              // A detail owns the keyboard until it closes, which the log records.
              if (logCount("row clicked, opening dialog") > logCount("dialog closed")) {
                const closed = logCount("dialog closed");
                tui.terminal!.write("\x1b");
                await until(
                  () => logCount("dialog closed") > closed,
                  () => `The task detail did not close: ${output.slice(-1000)}`,
                );
              }
              const pickers = logCount("picker opened");
              let from = output.length;
              tui.terminal!.write("/zinn");
              await until(
                () => shownScreen().includes("Search every task in the store"),
                () => `The slash command did not appear: ${shownScreen()}`,
              );
              tui.terminal!.write("\r");
              await until(
                () => logCount("picker opened") > pickers,
                () => `The board picker did not open for ${key}: ${shownScreen()}`,
              );
              await until(
                () => output.slice(from).includes("Zinn | all tasks"),
                () => `The board picker did not render its title: ${output.slice(-1000)}`,
              );
              const opened = logCount("row clicked, opening dialog");
              from = output.length;
              tui.terminal!.write(key);
              await rendered(
                from,
                () => `The board picker did not filter to ${key}: ${output.slice(-1000)}`,
              );
              tui.terminal!.write("\r");
              await until(
                () =>
                  logCount("row clicked, opening dialog") > opened &&
                  lastLogLine("row clicked, opening dialog")!.includes(`"key":"${key}"`),
                () => `The board picker did not open ${key}'s detail: ${output.slice(-2000)}`,
              );
              await until(
                () =>
                  output.slice(from).includes(holderLabel) &&
                  output.slice(from).includes(sessionID),
                () =>
                  `Task detail of ${key} did not offer the holder's session: ${output.slice(-2000)}`,
              );
              const position = () => textPosition(output, sessionID);
              const sessionRenders = () => {
                let count = 0;
                for (
                  let at = output.indexOf(sessionID);
                  at !== -1;
                  at = output.indexOf(sessionID, at + 1)
                ) {
                  count += 1;
                }
                return count;
              };
              const initial = position();
              const rendersBeforeHover = sessionRenders();
              // A click is hit-tested against the host's scene, which can trail the screen. Move
              // the pointer onto the row and wait for it to render or for the screen to settle. The
              // row can already be hovered from the previous holder, so a new render is not required.
              let pointerWritten = false;
              let settledLength = 0;
              let settledAt = 0;
              await until(
                () => {
                  if (sessionRenders() > rendersBeforeHover) {
                    return true;
                  }
                  if (!pointerWritten) {
                    tui.terminal!.write("\x1b[<35;1;1M");
                    tui.terminal!.write(`\x1b[<35;${initial.column};${initial.row}M`);
                    pointerWritten = true;
                    settledLength = output.length;
                    settledAt = Date.now();
                    return false;
                  }
                  if (output.length !== settledLength) {
                    settledLength = output.length;
                    settledAt = Date.now();
                    return false;
                  }
                  return Date.now() - settledAt >= POINTER_SETTLE_MS;
                },
                () => `The holder's row did not take the pointer: ${output.slice(-2000)}`,
              );
              const { row, column } = position();
              const clicked = output.length;
              tui.terminal!.write(`\x1b[<0;${column};${row}M`);
              tui.terminal!.write(`\x1b[<0;${column};${row}m`);
              await until(
                () =>
                  logLines().some(
                    (line) => line.includes("claim session opened") && line.includes(sessionID),
                  ),
                () =>
                  `Clicking the holder's session at ${row};${column} did not open it: ${readFileSync(log, "utf8")}`,
              );
              await until(
                () =>
                  logLines().some((line) => line.includes("dialog closed") && line.includes(key)),
                () => "Opening the holder's session did not close the detail",
              );
              return clicked;
            };
            const afterUnknown = await openHolder("PKG-1", unknownSession);
            await Bun.sleep(1000);
            assert.ok(
              !logLines().some(
                (line) => line.includes("sidebar mounted") && line.includes(unknownSession),
              ),
              "An unknown session ID changed the route",
            );
            const afterOther = await openHolder("PKG-2", other.id);
            assert.ok(
              !output.slice(afterUnknown, afterOther).includes(otherMarker),
              "The other conversation showed before its claim was clicked",
            );
            await until(
              () => output.slice(afterOther).includes(otherMarker),
              () => `The other directory's conversation did not open: ${output.slice(-2000)}`,
            );
            // The other session's prompt takes keyboard input once its inspector has
            // mounted and finished its first board read, so wait for both before typing.
            const otherSessionReady = () => {
              const lines = logLines();
              const mounted = lines.findIndex(
                (line) => line.includes("sidebar mounted") && line.includes(other.id),
              );
              return (
                mounted !== -1 &&
                lines.slice(mounted + 1).some((line) => line.includes("board keys loaded"))
              );
            };
            await until(
              otherSessionReady,
              () =>
                `The other conversation's inspector did not finish mounting: ${logLines().slice(-8).join("\n")}`,
            );
            await Bun.sleep(250);
            // Archive from the detail: cancel the confirmation once, then confirm it.
            // This runs last in the update launch, whose later launches read no counts.
            const archiveCalls = () =>
              readFileSync(calls, "utf8")
                .split("\n")
                .filter((line) => line.startsWith("task archive PKG-2"));
            const readyPKG2 = () =>
              logLines().filter(
                (line) =>
                  line.includes("detail settled") &&
                  line.includes('"key":"PKG-2"') &&
                  line.includes('"kind":"ready"'),
              ).length;
            const pickersBeforeArchive = logCount("picker opened");
            tui.terminal!.write("/zinn");
            await until(
              () => shownScreen().includes("Search every task in the store"),
              () => `The slash command did not appear: ${shownScreen()}`,
            );
            tui.terminal!.write("\r");
            await until(
              () => logCount("picker opened") > pickersBeforeArchive,
              () => `The archive flow's picker did not open: ${shownScreen()}`,
            );
            tui.terminal!.write("PKG-2");
            await until(
              () => {
                const screen = shownScreen();
                return (
                  screen.includes("Other conversation") &&
                  !screen.includes("Package inspector detail")
                );
              },
              () => `The archive flow's picker did not filter: ${shownScreen().slice(-1500)}`,
            );
            const readyAtArchiveOpen = readyPKG2();
            tui.terminal!.write("\r");
            await until(
              () => readyPKG2() > readyAtArchiveOpen,
              () => `The archive flow's detail did not settle: ${readFileSync(log, "utf8")}`,
            );
            tui.terminal!.write("a");
            await until(
              () => {
                const screen = shownScreen();
                return (
                  screen.includes("Archive PKG-2 · Backlog") &&
                  screen.includes('Archive PKG-2 "Other conversation" from Backlog?')
                );
              },
              () =>
                `The archive confirmation did not render: ${readFileSync(log, "utf8").split("\n").slice(-8).join("\n")} ${shownScreen().slice(-1500)}`,
            );
            const reopenedAfterArchiveCancel = logCount("detail reopened");
            tui.terminal!.write("\x1b");
            await until(
              () => logCount("detail reopened") > reopenedAfterArchiveCancel,
              () =>
                `Cancelling the archive did not reopen the detail: ${readFileSync(log, "utf8")}`,
            );
            assert.deepEqual(archiveCalls(), [], "Cancelling the archive wrote to the store");
            await until(
              () => readyPKG2() > readyAtArchiveOpen + 1,
              () =>
                `The detail did not settle after the cancelled archive: ${readFileSync(log, "utf8")}`,
            );
            tui.terminal!.write("a");
            await until(
              () => shownScreen().includes("Archive PKG-2 · Backlog"),
              () => `The archive confirmation did not render again: ${shownScreen().slice(-1500)}`,
            );
            const reopenedAfterArchive = logCount("detail reopened");
            tui.terminal!.write("\r");
            await until(
              () => archiveCalls().length === 1,
              () => `The archive did not reach the CLI: ${readFileSync(calls, "utf8")}`,
            );
            assert.equal(archiveCalls()[0], "task archive PKG-2 --json");
            await until(
              () => logCount("detail reopened") > reopenedAfterArchive,
              () => `The archive did not reopen the detail: ${readFileSync(log, "utf8")}`,
            );
            const settledArchive = lastLogLine("detail write settled");
            assert.ok(
              settledArchive?.includes('"kind":"archive"') &&
                settledArchive.includes('"result":"done"'),
              "The archive did not settle as done",
            );
            await until(
              () => readyPKG2() > readyAtArchiveOpen + 2,
              () => `The reopened archived detail did not settle: ${readFileSync(log, "utf8")}`,
            );
            assert.ok(
              shownScreen().includes("Archived"),
              "The reopened detail did not show the task as archived",
            );
            // An archived task offers no archive action, so the key now does nothing.
            tui.terminal!.write("a");
            await Bun.sleep(600);
            assert.deepEqual(archiveCalls(), ["task archive PKG-2 --json"]);
            assert.ok(
              !shownScreen().includes("Archive PKG-2 ·"),
              "The archived detail offered the archive action again",
            );
            const closedBeforeArchive = logCount("dialog closed");
            tui.terminal!.write("\x1b");
            await until(
              () => logCount("dialog closed") > closedBeforeArchive,
              () => `The archived detail did not close: ${output.slice(-1000)}`,
            );
          }
        }
        frames.push(output);
      } finally {
        tui.kill("SIGTERM");
        await tui.exited;
        tui.terminal?.close();
      }
    };
    await launch(
      [{ package: fixture.extracted, options: { rows: 2, current: "glyph" } }],
      "install",
    );
    cli = currentCLI;
    // Claims are recorded once the source's CLI takes over.
    run([process.execPath, currentCLI, "task", "claim", "PKG-1", "--lease", "1h"], app, {
      ...env,
      ZINN_SESSION_ID: unknownSession,
    });
    run([process.execPath, currentCLI, "task", "claim", "PKG-2", "--lease", "1h"], app, {
      ...env,
      ZINN_SESSION_ID: other.id,
    });
    const listed = await waitForPlugin("zinn");
    assert.equal(listed.state.status, "active");
    assert.deepEqual(listed.features, { server: true, tui: true, rpc: true });

    // The sidecar writer runs in this server. A session no TUI opens proves the prompt hook
    // writes the file and a second prompt proves it is updated.
    const template = (
      await request("/api/session", { title: "Sidecar fixture", location: { directory: app } })
    ).data;
    const sidecarID = String(template.id);
    const sidecarPath = join(fixture.env.ZINN_DIR!, "sessions", sidecarFileName(sidecarID));
    const sidecar = () => {
      try {
        return JSON.parse(readFileSync(sidecarPath, "utf8"));
      } catch {
        return null;
      }
    };
    const promptSidecar = async (text: string) => {
      await request(`/api/session/${encodeURIComponent(sidecarID)}/prompt`, { text });
    };
    await promptSidecar("::PKG-1");
    await until(
      () => sidecar()?.current?.key === "PKG-1" && sidecar()?.current?.source === "explicit",
      () =>
        `The sidecar did not record PKG-1: ${JSON.stringify(sidecar())} ${serverOutput.slice(-1000)}`,
    );
    await promptSidecar("::PKG-2");
    await until(
      () => {
        const current = sidecar();
        const keys = Array.isArray(current?.touched)
          ? current.touched.map((entry: { key?: string }) => entry.key)
          : [];
        return (
          current?.current?.key === "PKG-2" && keys.includes("PKG-1") && keys.includes("PKG-2")
        );
      },
      () =>
        `The sidecar did not update to PKG-2: ${JSON.stringify(sidecar())} ${serverOutput.slice(-1000)}`,
    );
    const updatedSidecar = sidecar();
    const retained = updatedSidecar.touched.find(
      (entry: { key?: string }) => entry.key === "PKG-1",
    );
    assert.equal(retained?.source, "explicit", "The earlier key lost its explicit source");
    const taskLists = () =>
      readFileSync(calls, "utf8")
        .split("\n")
        .filter((line) => line.startsWith("task list")).length;
    const taskListsBeforeIdle = taskLists();
    await Bun.sleep(1_500);
    assert.equal(taskLists(), taskListsBeforeIdle, "The sidecar writer read the board while idle");

    await launch(
      [{ package: fixture.extracted, options: { rows: 2, current: "glyph" } }],
      "hidden",
    );
    await launch(
      [{ package: updated.extracted, options: { rows: 2, current: "glyph" } }],
      "update",
    );
    await launch(
      [{ package: updated.extracted, options: { rows: 2, current: "glyph" } }],
      "settings",
    );
    await launch([], "remove");
    return { version: hostVersion, frames };
  } finally {
    server.kill("SIGTERM");
    await server.exited;
    await Promise.all(drains);
    rmSync(updated.directory, { recursive: true, force: true });
  }
}
