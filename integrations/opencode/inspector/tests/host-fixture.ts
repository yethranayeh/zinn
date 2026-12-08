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
        if (found) return found;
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
    // The released CLI predates the task detail description. Later launches use this source's CLI.
    let cli = consumer.releasedCLI;
    const calls = join(fixture.directory, "zinn-calls.log");
    const config = join(configDirectory, "cli.json");
    const serverConfig = join(configDirectory, "opencode.json");
    const frames: string[] = [];
    const launch = async (
      plugins: unknown[],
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
      writeFileSync(log, "");
      recordCalls(fixture.directory, cli);
      let output = "";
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
            () => output.includes("Inspector fixture conversation"),
            () => `Hidden-sidebar TUI did not open: ${output.slice(-1000)}`,
          );
          assert.ok(!output.includes("ZINN"), "The hidden sidebar rendered the inspector");
          const pickers = () =>
            readFileSync(log, "utf8")
              .split("\n")
              .filter((line) => line.includes("picker opened"));
          tui.terminal!.write("/zinn");
          await Bun.sleep(250);
          tui.terminal!.write("\r");
          await until(
            () => pickers().length === 1,
            () => `Board picker did not open without the sidebar: ${output.slice(-1000)}`,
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
          tui.terminal!.write("\x1b");
          await Bun.sleep(250);
          tui.terminal!.write("\x10");
          await Bun.sleep(250);
          tui.terminal!.write("zinn.chat");
          await Bun.sleep(250);
          tui.terminal!.write("\r");
          await until(
            () => pickers().length === 2,
            () => `Chat picker did not open without the sidebar: ${output.slice(-1000)}`,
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
          await Bun.sleep(250);
          tui.terminal!.write("zinn.settings");
          await Bun.sleep(250);
          tui.terminal!.write("\r");
          await until(
            () => readFileSync(log, "utf8").includes("settings opened"),
            () => `Settings menu did not open: ${output.slice(-1000)}`,
          );
          await Bun.sleep(250);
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
          tui.terminal!.write("\x1b");
          await Bun.sleep(250);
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
            .matches as string[];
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
          await Bun.sleep(250);
          tui.terminal!.write("\r");
          await until(
            () => readFileSync(log, "utf8").includes("picker opened"),
            () => `Task picker did not open: ${output.slice(-1000)}`,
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
          assert.equal(
            capabilityCalls(),
            0,
            "The inspector read the CLI's description before a task was opened",
          );
          tui.terminal!.write("\r");
          const expectedKind = cli === consumer.releasedCLI ? "incompatible" : "ready";
          await until(
            () => readFileSync(log, "utf8").includes(`"kind":"${expectedKind}"`),
            () => `Task detail did not settle as ${expectedKind}: ${readFileSync(log, "utf8")}`,
          );
          assert.equal(
            capabilityCalls(),
            1,
            "Opening a task did not read the CLI's description once",
          );
          if (expectedKind === "ready") {
            await until(
              () => readFileSync(log, "utf8").includes('"excerpt":true'),
              () => `Task detail did not show the mention excerpt: ${readFileSync(log, "utf8")}`,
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
              await rendered(
                from,
                () => `The command palette did not render: ${output.slice(-1000)}`,
              );
              tui.terminal!.write("\r");
              await until(
                () => logCount("picker opened") > pickers,
                () => `The board picker did not open for ${key}: ${output.slice(-1000)}`,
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
              const position = () => {
                const drawn = output.slice(0, output.lastIndexOf(sessionID));
                const moves = [...drawn.matchAll(/\x1b\[(\d+);(\d+)H/g)];
                const [, row, column] = moves.at(-1)!;
                return { row, column };
              };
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
    // The released CLI has no claims, so they are recorded once the source's CLI takes over.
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
    assert.deepEqual(listed.features, { server: true, tui: true, rpc: true, gui: true });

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

    const guiResponse = await request(
      `/api/plugin/gui?id=zinn&directory=${encodeURIComponent(app)}`,
    );
    const bundle = guiResponse.data ?? guiResponse;
    assert.ok(bundle.code.includes("zinn.snapshot"), "GUI bundle did not contain the board RPC");
    assert.deepEqual(bundle.options, { rows: 2, current: "glyph" });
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
