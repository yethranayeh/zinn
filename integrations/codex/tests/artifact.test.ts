import type { StoredActivity } from "../../../packages/core/src/db/activity-insert.ts";
import type { RecentRead } from "../src/inspector/references";
import type { InspectorRead } from "../src/inspector/selection";
import type { Observation } from "../src/shared/feed";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import { basename, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { latestVersion, MIGRATIONS } from "../../../packages/core/src/migrations/registry.ts";
import { openDatabase } from "../../../packages/core/src/sqlite/bun.ts";
import { packageIntegration } from "../package";
import { EVENTS } from "../src/hooks/observe";
import { INSPECTOR_VERSION } from "../src/runtime";
import { CODEX_CLIENT, MINIMUM_CLI_VERSION } from "../src/shared/cli";
import { persist, sessionDirectory } from "../src/shared/feed";
import {
  actorEnvironmentNames,
  cliPath,
  fixture,
  inspectStore,
  repository,
  seedOlderStore,
  waitFor,
} from "./helpers";
const context = fixture();
const buildDirectory = join(context.directory, "build");
const packaged = await packageIntegration(buildDirectory, join(context.directory, "release"));
const extracted = join(context.directory, "relocated marketplace with spaces");
await new Bun.Archive(await Bun.file(packaged.archive).arrayBuffer()).extract(extracted);
rmSync(buildDirectory, { recursive: true });
const artifact = { plugin: join(extracted, "zinn-codex/plugins/zinn") };
afterAll(context.cleanup);
context.cli(["project", "create", "APP"]);
context.cli([
  "task",
  "create",
  "APP",
  "--title",
  "Literal <script>fixture</script>",
  "--description",
  "First line\n<script>literal text</script>",
]);
context.cli(["task", "create", "APP", "--title", "Archived fixture"]);
context.cli(["task", "archive", "APP-2"]);
context.cli(["task", "create", "APP", "--title", "Related fixture"]);
context.cli(["task", "relation", "create", "APP-1", "APP-3", "--type", "related"]);
context.cli(["task", "comment", "create", "APP-1", "--text", "Literal <img src=x> comment"]);
for (const [session, key] of [
  ["chat-one", "APP-1"],
  ["chat-two", "APP-2"],
]) {
  persist(context.settings.dataDirectory, {
    version: 1,
    session,
    ts: new Date().toISOString(),
    references: [{ key, source: "argv", store: context.settings.store }],
    replyFailedStore: null,
  } as Observation);
}
const resource = `ui://zinn/inspector-${INSPECTOR_VERSION}.html`;
const revealResource = `ui://zinn/reveal-${INSPECTOR_VERSION}.html`;
function fingerprint(directory = join(context.settings.store, "data")) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .sort()
    .map((file) => [
      file,
      createHash("sha256")
        .update(readFileSync(join(directory, file)))
        .digest("hex"),
    ]);
}
function createTransport(
  config = context.config,
  overrides: NodeJS.ProcessEnv = {},
  plugin = artifact.plugin,
) {
  const manifest = JSON.parse(readFileSync(join(plugin, ".mcp.json"), "utf8"));
  const launch = manifest.mcpServers.zinn;
  const env = Object.fromEntries(
    Object.entries({ ...context.env, ZINN_CODEX_CONFIG: config, ...overrides }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  return new StdioClientTransport({
    command: launch.command,
    args: launch.args,
    cwd: resolve(plugin, launch.cwd),
    env,
  });
}
async function connect(
  config = context.config,
  overrides: NodeJS.ProcessEnv = {},
  plugin = artifact.plugin,
) {
  const client = new Client({ name: "zinn-artifact-check", version: "1.0.0" });
  const transport = createTransport(config, overrides, plugin);
  try {
    await client.connect(transport);
  } catch (error) {
    await client.close();
    throw error;
  }
  return client;
}

test("packaged inspector scopes claims by the CLI holder and the selected store", async () => {
  const firstStore = join(context.directory, "claim-store-one");
  const secondStore = join(context.directory, "claim-store-two");
  const chatOne = { thread_id: "claim-chat-one" };
  const chatTwo = { threadId: "claim-chat-two" };
  const delegatedThread = "claim-child";
  const chatOneSession = { CODEX_SESSION_ID: chatOne.thread_id };
  const chatTwoThread = { CODEX_THREAD_ID: chatTwo.threadId };
  const delegated = { ...chatOneSession, CODEX_THREAD_ID: delegatedThread };
  const cliAs = (store: string, identity: NodeJS.ProcessEnv, args: Array<string>) => {
    const result = Bun.spawnSync(["node", cliPath, ...args, "--json"], {
      env: { ...context.env, ZINN_DIR: store, ...identity },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return JSON.parse(result.stdout.toString());
  };
  expect(cliAs(firstStore, delegated, ["whoami"])).toMatchObject({
    actor_kind: "agent",
    actor_session_id: chatOne.thread_id,
    actor_thread_id: delegatedThread,
  });

  for (const store of [firstStore, secondStore]) {
    mkdirSync(store);
    context.cli(["project", "create", "OWN"], store);
    context.cli(["task", "create", "OWN", "--title", "Matching key"], store);
  }
  for (const title of [
    "Session-only claim",
    "Human claim",
    "Thread does not override session",
    "Unclaimed",
  ]) {
    context.cli(["task", "create", "OWN", "--title", title], firstStore);
  }
  context.cli(["project", "create", "SIDE"], firstStore);
  context.cli(
    ["task", "create", "SIDE", "--title", "Unmentioned outside the default project"],
    firstStore,
  );
  writeFileSync(join(firstStore, "settings.json"), JSON.stringify({ defaultProject: "OWN" }));
  for (const [key, env] of [
    ["OWN-1", delegated],
    ["OWN-2", { ...chatOneSession, CODEX_SANDBOX: "seatbelt" }],
    ["OWN-3", {}],
    ["OWN-4", { CODEX_SESSION_ID: chatTwo.threadId, CODEX_THREAD_ID: chatOne.thread_id }],
    ["SIDE-1", { CODEX_THREAD_ID: chatOne.thread_id }],
  ] as const) {
    cliAs(firstStore, env, ["task", "claim", key, "--lease", "1h"]);
  }
  cliAs(secondStore, chatTwoThread, ["task", "claim", "OWN-1", "--lease", "1h"]);
  persist(context.settings.dataDirectory, {
    version: 1,
    session: chatOne.thread_id,
    ts: new Date().toISOString(),
    replyFailedStore: null,
    references: ["OWN-1", "OWN-2", "OWN-3", "OWN-4", "OWN-5"].map((key) => ({
      key,
      source: "argv",
      store: firstStore,
    })),
  });

  const read = async (
    client: Client,
    name: string,
    args: Record<string, unknown>,
    metadata?: Record<string, string>,
  ) => (await client.callTool({ name, arguments: args, _meta: metadata })).structuredContent;
  const recent = async (
    client: Client,
    metadata?: Record<string, string>,
    watchedTaskIds?: Array<string>,
  ) => (await read(client, "recent_tasks", { watchedTaskIds }, metadata)) as RecentRead;
  const inspect = async (client: Client, metadata?: Record<string, string>) =>
    (await read(client, "inspect_task", { key: "OWN-1" }, metadata)) as InspectorRead;
  const options = join(context.directory, "claim-options.json");
  const cliLog = join(context.directory, "claim-list-argv.jsonl");
  const cliWrapper = join(context.directory, "claim-cli.mjs");
  writeFileSync(
    cliWrapper,
    `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(cliLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');
await import(${JSON.stringify(pathToFileURL(cliPath).href)});`,
  );
  writeFileSync(
    options,
    JSON.stringify({ ...context.settings, store: firstStore, cli: ["node", cliWrapper] }),
  );
  const first = await connect(options);
  try {
    writeFileSync(cliLog, "");
    const firstRead = await recent(first, chatOne);
    expect(firstRead.store).toBe(firstStore);
    expect(firstRead.held.map(({ key }) => key).sort()).toEqual(["OWN-1", "OWN-2", "SIDE-1"]);
    expect(firstRead.references.map(({ task }) => [task?.key, task?.claim?.ownership])).toEqual([
      ["OWN-1", "chat"],
      ["OWN-2", "chat"],
      ["OWN-3", "other"],
      ["OWN-4", "other"],
      ["OWN-5", undefined],
    ]);
    expect(
      readFileSync(cliLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([["--version"], ["task", "list", "--all", "--all-projects", "--json"]]);
    const secondRead = await recent(first, chatTwo);
    expect(secondRead).toMatchObject({ kind: "no_feed", references: [], held: [{ key: "OWN-4" }] });
    expect((await recent(first, { thread_id: delegatedThread })).held).toEqual([]);
    const detail = await inspect(first, chatOne);
    expect(detail.claim).toMatchObject({
      ownership: "chat",
      sessionId: chatOne.thread_id,
      threadId: delegatedThread,
      claimedAt: detail.task?.claim?.claimed_at,
      expiresAt: detail.task?.claim?.expires_at,
    });
    const checkedOwnClaim = (await read(
      first,
      "inspect_task",
      { key: "OWN-1", checkRex: true },
      chatOne,
    )) as InspectorRead;
    expect(checkedOwnClaim.rexSessions).toBeUndefined();
    expect(
      await read(
        first,
        "open_claim_session",
        {
          key: "OWN-1",
          session: chatOne.thread_id,
          destination: "session:fixture",
        },
        chatOne,
      ),
    ).toMatchObject({ opened: false });
    for (const metadata of [undefined, { ...chatOne, ...chatTwo }]) {
      const unbound = await recent(
        first,
        metadata,
        firstRead.held.map(({ id }) => id),
      );
      expect(unbound.held).toEqual([]);
      expect(unbound.claimSnapshot).toBeUndefined();
      expect(await inspect(first, metadata)).toMatchObject({
        kind: "ready",
        claim: { ownership: "unknown", holder: "codex (agent)" },
      });
    }

    cliAs(firstStore, chatTwoThread, ["task", "claim", "SIDE-1", "--lease", "1h", "--force"]);
    cliAs(firstStore, delegated, ["task", "release", "OWN-1"]);
    cliAs(firstStore, { ...chatOneSession, CODEX_SANDBOX: "seatbelt" }, [
      "task",
      "move",
      "OWN-2",
      "Done",
    ]);
    writeFileSync(cliLog, "");
    const changed = await recent(
      first,
      chatOne,
      firstRead.held.map(({ id }) => id),
    );
    expect(changed.held).toEqual([]);
    expect(changed.claimSnapshot?.scope).toBe(detail.selection.scope!);
    expect(changed.claimSnapshot?.watched).toMatchObject([
      {
        key: "SIDE-1",
        claim: { ownership: "other", threadId: chatTwo.threadId },
      },
    ]);
    expect(
      readFileSync(cliLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([["--version"], ["task", "list", "--all", "--all-projects", "--json"]]);
  } finally {
    await first.close();
  }

  writeFileSync(options, JSON.stringify({ ...context.settings, store: secondStore }));
  const second = await connect(options);
  try {
    expect(await recent(second, chatOne)).toMatchObject({ store: secondStore, held: [] });
    const detail = await inspect(second, chatOne);
    expect(detail).toMatchObject({ claim: { ownership: "other" } });
    expect(detail.rexSessions).toBeUndefined();
    expect((await recent(second, chatTwo)).held.map(({ key }) => key)).toEqual(["OWN-1"]);
  } finally {
    await second.close();
  }
}, 30_000);

test("the packaged PostToolUse hook records a tool turn for renewal", () => {
  const renewal = fixture();
  const { renewClaims: _renewClaims, ...options } = renewal.settings;
  const session = "packaged-renewal";
  const turn = "tool-turn";
  try {
    writeFileSync(renewal.config, JSON.stringify({ ...options, observe: false }));
    const hook = Bun.spawnSync(["node", join(artifact.plugin, "hook.mjs")], {
      env: renewal.env,
      stdin: Buffer.from(
        JSON.stringify({
          hook_event_name: "PostToolUse",
          session_id: session,
          turn_id: turn,
          cwd: options.store,
          model: "fixture-model",
          permission_mode: "default",
          transcript_path: null,
          tool_name: "Bash",
          tool_use_id: "fixture-tool",
          tool_input: { command: "echo fixture" },
          tool_response: {},
        }),
      ),
    });
    expect(hook.exitCode, hook.stderr.toString()).toBe(0);
    const directory = sessionDirectory(join(options.dataDirectory, "renewals"), session);
    const marker = `${sessionDirectory(directory, JSON.stringify([session, turn]))}.tool`;
    expect(existsSync(marker)).toBe(true);
  } finally {
    renewal.cleanup();
  }
});

test("relocated panel loads fixed-home options and preserves an explicit inspector store", async () => {
  const home = join(context.directory, "canonical-options-home");
  const unrelatedStore = join(context.directory, "canonical-options-unselected-store");
  mkdirSync(join(home, ".zinn/integrations"), { recursive: true });
  mkdirSync(join(home, ".config/zinn"), { recursive: true });
  writeFileSync(join(home, ".zinn/integrations/codex.json"), JSON.stringify(context.settings));
  const legacy = join(home, ".config/zinn/codex.json");
  writeFileSync(legacy, "invalid json");
  const client = await connect(context.config, {
    HOME: home,
    USERPROFILE: home,
    ZINN_CODEX_CONFIG: undefined,
    ZINN_DIR: unrelatedStore,
  });
  try {
    const response = await client.callTool({ name: "inspect_task", arguments: { key: "APP-1" } });
    expect(response.structuredContent).toMatchObject({
      kind: "ready",
      store: context.settings.store,
      task: { key: "APP-1" },
    });
    expect(existsSync(unrelatedStore)).toBe(false);
    expect(existsSync(join(home, ".zinn/data"))).toBe(false);
    expect(readFileSync(legacy, "utf8")).toBe("invalid json");
  } finally {
    await client.close();
  }
});
test.skipIf(process.platform === "win32")(
  "configuration-free panel uses the Unix PATH and resolves stores independently of plugin cwd",
  async () => {
    const bin = join(context.directory, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "zinn"),
      `#!/usr/bin/env node\nimport(${JSON.stringify(pathToFileURL(cliPath).href)});\n`,
      { mode: 0o755 },
    );
    const localSettings = join(artifact.plugin, "zinn.local.json");
    const unrelatedStore = join(context.directory, "plugin-context-store");
    writeFileSync(localSettings, JSON.stringify({ storage: { directory: unrelatedStore } }));
    try {
      for (const selection of [
        "default",
        "global",
        "environment",
        "relative-environment",
        "older",
        "absent",
      ]) {
        const home = join(context.directory, `home-${selection}`);
        mkdirSync(join(home, ".zinn"), { recursive: true });
        let store: string;
        if (selection === "relative-environment") {
          store = join(home, "relative-store");
        } else if (selection === "global" || selection === "environment") {
          store = join(context.directory, `${selection}-selected-store`);
        } else {
          store = join(home, ".zinn");
        }
        mkdirSync(store, { recursive: true });
        if (selection === "older") {
          seedOlderStore(store);
        } else if (selection !== "absent") {
          context.cli(["project", "create", "APP"], store);
          context.cli(["task", "create", "APP", "--title", `${selection} task`], store);
        }
        if (selection === "global" || selection === "environment") {
          writeFileSync(
            join(home, ".zinn/settings.json"),
            JSON.stringify({
              storage: { directory: selection === "environment" ? unrelatedStore : store },
            }),
          );
        }
        let environmentStore: string | undefined;
        if (selection === "relative-environment") {
          environmentStore = "./relative-store";
        } else if (selection === "environment") {
          environmentStore = store;
        }
        const env = {
          HOME: home,
          USERPROFILE: home,
          ZINN_CODEX_CONFIG: undefined,
          ZINN_DIR: environmentStore,
          PATH: `${bin}:${process.env.PATH}`,
        };
        let ordinaryState;
        let ordinaryTask;
        if (selection === "older") {
          const control = Bun.spawnSync(["node", cliPath, "task", "view", "APP-1", "--json"], {
            env: { ...context.env, ...env, ZINN_DIR: store },
          });
          expect(control.exitCode).toBe(0);
          ordinaryTask = JSON.parse(control.stdout.toString());
          ordinaryState = inspectStore(store);
        }
        const client = await connect(context.config, env);
        try {
          const result = (
            await client.callTool({ name: "inspect_task", arguments: { key: "APP-1" } })
          ).structuredContent as any;
          expect(result.store).toBe(store);
          expect(result.kind).toBe(selection === "absent" ? "error" : "ready");
          expect(existsSync(join(home, ".config/zinn/codex.json"))).toBe(false);
          if (selection === "older") {
            expect(result.task).toEqual(ordinaryTask);
            expect(inspectStore(store)).toEqual(ordinaryState!);
            expect(existsSync(join(store, "backups"))).toBe(false);
          }
          if (selection === "absent") {
            expect(existsSync(join(store, "data/zinn.sqlite"))).toBe(false);
          }
        } finally {
          await client.close();
        }
      }
      expect(existsSync(unrelatedStore)).toBe(false);
      const badHome = join(context.directory, "invalid-home");
      mkdirSync(join(badHome, ".zinn"), { recursive: true });
      writeFileSync(join(badHome, ".zinn/settings.json"), "broken json");
      await expect(
        connect(context.config, {
          HOME: badHome,
          USERPROFILE: badHome,
          ZINN_DIR: undefined,
          ZINN_CODEX_CONFIG: undefined,
          PATH: `${bin}:${process.env.PATH}`,
        }),
      ).rejects.toThrow();
      expect(existsSync(join(badHome, ".zinn/data"))).toBe(false);
    } finally {
      rmSync(localSettings);
    }
  },
  30000,
);

test("an options file can omit store and explicit store selection retains precedence", async () => {
  const config = join(context.directory, "options-without-store.json");
  const { store: _store, ...options } = context.settings;
  writeFileSync(config, JSON.stringify(options));
  const discovered = await connect(config);
  try {
    expect(
      (await discovered.callTool({ name: "inspect_task", arguments: { key: "APP-1" } }))
        .structuredContent,
    ).toMatchObject({ kind: "ready", store: context.settings.store });
  } finally {
    await discovered.close();
  }
  const pinned = await connect(context.config, {
    ZINN_DIR: join(context.directory, "wrong-inherited-store"),
  });
  try {
    expect(
      (await pinned.callTool({ name: "inspect_task", arguments: { key: "APP-1" } }))
        .structuredContent,
    ).toMatchObject({ kind: "ready", store: context.settings.store });
  } finally {
    await pinned.close();
  }
});

test("closing during store discovery reaps its owned child", async () => {
  const marker = join(context.directory, "discovery-child.json");
  const script = join(context.directory, "pending-discovery.mjs");
  writeFileSync(
    script,
    `import { renameSync, writeFileSync } from 'node:fs';
if (process.argv[2] === '--version') {
    console.log(${JSON.stringify(MINIMUM_CLI_VERSION)});
} else {
    const marker = ${JSON.stringify(marker)};
    const temporaryMarker = marker + '.tmp';
    process.on('SIGTERM', () => {});
    writeFileSync(temporaryMarker, JSON.stringify({ pid: process.pid }));
    renameSync(temporaryMarker, marker);
    setInterval(() => {}, 1000);
}`,
  );
  const config = join(context.directory, "pending-discovery.json");
  writeFileSync(config, JSON.stringify({ cli: ["node", script] }));
  const client = new Client({ name: "zinn-startup-check", version: "1.0.0" });
  const transport = createTransport(config);
  const connecting = client.connect(transport).catch(() => undefined);
  try {
    await waitFor(() => existsSync(marker));
    const pid = JSON.parse(readFileSync(marker, "utf8")).pid;
    await client.close();
    await connecting;
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    });
  } finally {
    await client.close();
  }
});

test("artifact contains only portable bundled assets and dependency notices", () => {
  expect(createHash("sha256").update(readFileSync(packaged.archive)).digest("hex")).toBe(
    packaged.sha256,
  );
  expect(basename(packaged.archive)).toBe(`zinn-codex-${INSPECTOR_VERSION}.tar.gz`);
  expect(readFileSync(`${packaged.archive}.sha256`, "utf8").trim().split(/\s+/)).toEqual([
    packaged.sha256,
    basename(packaged.archive),
  ]);
  const files = readdirSync(extracted, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(extracted, join(entry.parentPath, entry.name)).replaceAll("\\", "/"));
  expect(files.sort()).toEqual(
    [
      "zinn-codex/.agents/plugins/marketplace.json",
      ...[
        ".codex-plugin/plugin.json",
        ".mcp.json",
        "LICENSE",
        "README.md",
        "THIRD_PARTY_NOTICES.txt",
        "hook.mjs",
        "hooks/hooks.json",
        "launcher.mjs",
        "server.mjs",
        "widget.html",
      ].map((file) => `zinn-codex/plugins/zinn/${file}`),
    ].sort(),
  );
  expect(existsSync(buildDirectory)).toBe(false);
  const marketplace = JSON.parse(
    readFileSync(join(extracted, "zinn-codex/.agents/plugins/marketplace.json"), "utf8"),
  );
  expect(marketplace).toMatchObject({
    name: "zinn",
    plugins: [{ name: "zinn", source: { source: "local", path: "./plugins/zinn" } }],
  });
  expect(readFileSync(join(artifact.plugin, "LICENSE"), "utf8")).toBe(
    readFileSync(join(repository, "integrations/codex/LICENSE"), "utf8"),
  );
  expect(existsSync(join(extracted, "zinn-codex/tests"))).toBe(false);
  expect(existsSync(join(artifact.plugin, "plugin.json"))).toBe(false);
  expect(existsSync(join(artifact.plugin, "mcp.json"))).toBe(false);
  const manifest = JSON.parse(
    readFileSync(join(artifact.plugin, ".codex-plugin/plugin.json"), "utf8"),
  );
  expect(manifest.name).toBe("zinn");
  expect(manifest.version).toBe(INSPECTOR_VERSION);
  expect(manifest.hooks).toBe("./hooks/hooks.json");
  const hooks = JSON.parse(readFileSync(join(artifact.plugin, manifest.hooks), "utf8"));
  expect(Object.keys(hooks.hooks).sort()).toEqual([...EVENTS].sort());
  for (const event of EVENTS) {
    expect(hooks.hooks[event][0].hooks[0].command).toBe('node "${PLUGIN_ROOT}/hook.mjs"');
  }
  const mcp = JSON.parse(readFileSync(join(artifact.plugin, ".mcp.json"), "utf8"));
  expect(mcp.mcpServers.zinn).toMatchObject({
    type: "stdio",
    command: "node",
    args: ["./launcher.mjs"],
    cwd: ".",
  });
  const html = readFileSync(join(artifact.plugin, "widget.html"), "utf8");
  expect(html).not.toMatch(/(?:src|href)=["'](?:https?:|\/_astro|\/fonts)/);
  const script = html.match(/<script type="module">([\s\S]*)<\/script>/)?.[1];
  expect(script).toBeDefined();
  const browser = new Bun.Transpiler({ loader: "js", target: "browser" });
  browser.transformSync(script!);
  expect(browser.scanImports(script!)).toEqual([]);
  expect(html).not.toMatch(/<(?:link|script|img|source|iframe)\b[^>]*(?:src|href|srcset)=/);
  const cssUrls = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].flatMap(([, css]) =>
    [...css!.matchAll(/url\(\s*["']?([^)'"\s]+)/g)].map(([, url]) => url!),
  );
  expect(cssUrls.filter((url) => !url.startsWith("data:") && !url.startsWith("#"))).toEqual([]);
  for (const file of ["server.mjs", "launcher.mjs", "hook.mjs"]) {
    const imports = new Bun.Transpiler({ loader: "js", target: "node" }).scanImports(
      readFileSync(join(artifact.plugin, file), "utf8"),
    );
    expect(imports.filter((entry) => !isBuiltin(entry.path))).toEqual([]);
  }
  const notices = readFileSync(join(artifact.plugin, "THIRD_PARTY_NOTICES.txt"), "utf8");
  expect(notices).toContain("@modelcontextprotocol/sdk");
  expect(notices).toContain("@modelcontextprotocol/ext-apps");
  expect(notices).toContain("zod");
  expect(notices).toContain("tailwindcss");
  for (const file of [
    "server.mjs",
    "launcher.mjs",
    "hook.mjs",
    "widget.html",
    ".codex-plugin/plugin.json",
    ".mcp.json",
    "hooks/hooks.json",
  ]) {
    const text = readFileSync(join(artifact.plugin, file), "utf8");
    expect(text).not.toContain("/Users/");
    expect(text).not.toContain("research/");
    expect(text).not.toContain("Bun.");
    expect(text).not.toContain("bun:");
    expect(text).not.toContain(repository);
    expect(text).not.toMatch(/\/(?:_astro|fonts|icons)\//);
  }
});
test("relocated Node artifact reads selected tasks and isolates each chat", async () => {
  const initial = fingerprint();
  const client = await connect();
  const before = fingerprint();
  expect(before.find(([file]) => file === "zinn.sqlite")).toEqual(
    initial.find(([file]) => file === "zinn.sqlite"),
  );
  try {
    const tools = await client.listTools();
    expect(client.getServerVersion()).toEqual({ name: "zinn", version: INSPECTOR_VERSION });
    const resources = await client.listResources();
    expect(resources.resources.map((entry) => entry.uri).sort()).toEqual([
      resource,
      revealResource,
    ]);
    expect(tools.tools.find((tool) => tool.name === "inspect_task")?._meta?.ui).toMatchObject({
      resourceUri: resource,
    });
    expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
      "edit_task",
      "inspect_task",
      "move_task",
      "open_claim_session",
      "recent_tasks",
      "remember_selection",
      "reveal_task",
      "task_columns",
      "task_edit_options",
    ]);
    for (const tool of tools.tools) {
      expect((tool._meta?.ui as { visibility?: Array<string> } | undefined)?.visibility).toEqual([
        tool.name === "reveal_task" ? "model" : "app",
      ]);
    }
    const reveal = tools.tools.find((tool) => tool.name === "reveal_task")!;
    expect(reveal._meta?.ui).toMatchObject({ resourceUri: revealResource });
    expect(reveal._meta?.["openai/ui"]).toBeUndefined();
    expect(reveal.inputSchema.required).toContain("key");
    expect(reveal.annotations?.readOnlyHint).toBe(true);
    expect(
      tools.tools.find((tool) => tool.name === "inspect_task")?.annotations?.readOnlyHint,
    ).toBe(true);
    expect(
      tools.tools.find((tool) => tool.name === "task_columns")?.annotations?.readOnlyHint,
    ).toBe(true);
    expect(
      tools.tools.find((tool) => tool.name === "task_edit_options")?.annotations?.readOnlyHint,
    ).toBe(true);
    const editOptions = await client.callTool({ name: "task_edit_options", arguments: {} });
    const manifest = context.cli(["capabilities"]);
    const priorityChoices = manifest.commands.find(
      (command: any) => command.path.join(" ") === "task edit",
    ).input.options.priority.value.choices;
    expect(editOptions.structuredContent).toEqual({
      kind: "ready",
      priorities: priorityChoices.filter((value: string) => value !== "none"),
    });
    expect(
      tools.tools.find((tool) => tool.name === "remember_selection")?.annotations,
    ).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(tools.tools.find((tool) => tool.name === "move_task")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(tools.tools.find((tool) => tool.name === "edit_task")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    const read = async (key: string) =>
      (await client.callTool({ name: "inspect_task", arguments: { key } }))
        .structuredContent as any;
    expect(await read("app-1")).toMatchObject({
      kind: "ready",
      task: { key: "APP-1", description: "First line\n<script>literal text</script>" },
    });
    expect((await read("APP-1")).task.comments[0].text).toBe("Literal <img src=x> comment");
    expect((await read("APP-1")).task.relations).toContainEqual(
      expect.objectContaining({
        type: "related",
        direction: null,
        task: expect.objectContaining({ key: "APP-3", title: "Related fixture" }),
      }),
    );
    expect(await read("APP-2")).toMatchObject({ kind: "ready", task: { status: "Archived" } });
    expect((await read("APP-999")).kind).toBe("missing");
    expect((await read("invalid")).kind).toBe("invalid");
    const recent = async (metadata?: Record<string, unknown>) =>
      (await client.callTool({ name: "recent_tasks", arguments: {}, _meta: metadata }))
        .structuredContent as any;
    expect(
      (await recent({ thread_id: "chat-one" })).references.map((item: any) => item.key),
    ).toEqual(["APP-1"]);
    expect(
      (await recent({ threadId: "chat-two" })).references.map((item: any) => item.key),
    ).toEqual(["APP-2"]);
    expect((await recent()).kind).toBe("absent_metadata");
    expect((await recent({ thread_id: "chat-one", threadId: "chat-two" })).kind).toBe(
      "conflicting_metadata",
    );
    const page = await client.readResource({ uri: resource });
    expect(page.contents[0]!.mimeType).toBe("text/html;profile=mcp-app");
    expect(page.contents[0]!.uri).toBe(resource);
    expect(page.contents[0]!._meta).toEqual({
      ui: { csp: { connectDomains: [], resourceDomains: [] } },
    });
    expect((page.contents[0] as any).text).toBe(
      readFileSync(join(artifact.plugin, "widget.html"), "utf8"),
    );
    const revealPage = (await client.readResource({ uri: revealResource })).contents[0]!;
    expect(revealPage.uri).toBe(revealResource);
    expect(revealPage.mimeType).toBe("text/html;profile=mcp-app");
    expect(revealPage._meta).toEqual({
      ui: { csp: { connectDomains: [], resourceDomains: [] } },
      "openai/ui": {
        availableDisplayModes: ["inline", "fullscreen"],
        preferredDisplayMode: "fullscreen",
      },
    });
    const widgetPage = (page.contents[0] as any).text as string;
    expect(widgetPage).toContain('data-view="inspector"');
    expect((revealPage as any).text).toBe(
      widgetPage.replace('data-view="inspector"', 'data-view="reveal"'),
    );
    expect(fingerprint()).toEqual(before);
    context.cli(["task", "edit", "APP-1", "--title", "Fresh title"]);
    expect((await read("APP-1")).task.title).toBe("Fresh title");
  } finally {
    await client.close();
  }
  const restarted = await connect();
  try {
    expect(
      (await restarted.callTool({ name: "inspect_task", arguments: { key: "APP-1" } }))
        .structuredContent,
    ).toMatchObject({ kind: "ready", task: { title: "Fresh title" } });
  } finally {
    await restarted.close();
  }
}, 30000);

test("packaged reveal keeps model results small and scopes detail reads without changing manual selection", async () => {
  const log = join(context.directory, "reveal-calls.jsonl");
  const script = join(context.directory, "reveal-cli.mjs");
  writeFileSync(log, "");
  writeFileSync(
    script,
    `import {appendFileSync} from 'node:fs';
const args = process.argv.slice(2); appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
await import(${JSON.stringify(pathToFileURL(cliPath).href)});`,
  );
  const settings = {
    ...context.settings,
    cli: ["node", script],
    dataDirectory: join(context.directory, "reveal-inspector"),
  };
  const config = join(context.directory, "reveal-config.json");
  writeFileSync(config, JSON.stringify(settings));
  const chat = { thread_id: "reveal-chat", threadId: "reveal-chat" };
  const otherChat = { threadId: "another-reveal-chat" };
  const conflicting = { thread_id: "reveal-chat", threadId: "another-reveal-chat" };
  const calls = (): Array<Array<string>> =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const client = await connect(config);
  try {
    const reveal = (key: string, metadata?: Record<string, unknown>, target = client) =>
      target.callTool({ name: "reveal_task", arguments: { key }, _meta: metadata });
    const read = (
      key: string | undefined,
      expectedScope: string | undefined,
      metadata?: Record<string, unknown>,
      target = client,
    ) =>
      target.callTool({
        name: "inspect_task",
        arguments: { key, expectedScope },
        _meta: metadata,
      });
    const requested = await reveal("app-1", chat);
    expect(requested.isError).not.toBe(true);
    expect(requested.structuredContent).toEqual({ key: "APP-1", status: "requested" });
    expect(requested._meta).toEqual({ revealScope: expect.any(String) });
    const scope = requested._meta!.revealScope as string;
    expect(scope.length).toBeGreaterThan(0);
    expect(requested.content).toEqual([
      expect.objectContaining({ type: "text", text: expect.any(String) }),
    ]);
    const publicResult = JSON.stringify({
      content: requested.content,
      structuredContent: requested.structuredContent,
    });
    for (const privateValue of [
      "Literal <script>fixture</script>",
      "Fresh title",
      "First line",
      "Literal <img src=x> comment",
      context.settings.store,
      "reveal-chat",
      scope,
    ]) {
      expect(publicResult).not.toContain(privateValue);
    }
    const secondChat = await reveal("APP-1", otherChat);
    expect(secondChat.structuredContent).toEqual(requested.structuredContent);
    const otherScope = secondChat._meta!.revealScope as string;
    expect(otherScope).not.toBe(scope);
    expect(typeof otherScope).toBe("string");
    expect((await reveal("APP-999", chat)).structuredContent).toEqual({
      key: "APP-999",
      status: "requested",
    });
    expect((await reveal("APP-2", chat)).structuredContent).toEqual({
      key: "APP-2",
      status: "requested",
    });
    for (const result of [
      await reveal("invalid", chat),
      await reveal("APP-1"),
      await reveal("APP-1", conflicting),
    ]) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(result._meta?.revealScope).toBeUndefined();
      expect(JSON.stringify(result.content)).not.toContain(context.settings.store);
    }
    expect(calls()).toEqual([]);

    for (const result of [
      await read("APP-1", scope),
      await read("APP-1", scope, otherChat),
      await read("APP-1", scope, conflicting),
      await read(undefined, scope, chat),
    ]) {
      expect(result.structuredContent).toMatchObject({ kind: "error", selection: { scope: null } });
      expect((result.structuredContent as InspectorRead).task).toBeUndefined();
    }
    expect(calls()).toEqual([]);

    const manual = (await read("APP-3", undefined, chat)).structuredContent as InspectorRead;
    expect(manual).toMatchObject({ kind: "ready", selection: { scope }, task: { key: "APP-3" } });
    const remembered = await client.callTool({
      name: "remember_selection",
      arguments: { key: "APP-3", expectedScope: scope },
      _meta: chat,
    });
    expect(remembered.structuredContent).toMatchObject({ saved: true });
    const rememberedFile = join(settings.dataDirectory, "selections", `v1-${scope}.json`);
    const rememberedSelection = readFileSync(rememberedFile, "utf8");
    expect(JSON.parse(rememberedSelection)).toEqual({ version: 1, key: "APP-3" });

    const before = inspectStore(settings.store);
    const view = await read("APP-1", scope, chat);
    expect(view.structuredContent).toMatchObject({
      kind: "ready",
      selection: { scope },
      task: { key: "APP-1", description: "First line\n<script>literal text</script>" },
    });
    expect((await read("APP-2", scope, chat)).structuredContent).toMatchObject({
      kind: "ready",
      task: { key: "APP-2", status: "Archived" },
    });
    expect((await read("APP-999", scope, chat)).structuredContent).toMatchObject({
      kind: "missing",
      key: "APP-999",
    });
    expect(inspectStore(settings.store)).toEqual(before);
    expect(readFileSync(rememberedFile, "utf8")).toBe(rememberedSelection);
    expect((await read(undefined, undefined, chat)).structuredContent).toMatchObject({
      kind: "ready",
      task: { key: "APP-3" },
    });

    const otherStore = join(context.directory, "reveal-other-store");
    mkdirSync(otherStore);
    context.cli(["project", "create", "APP"], otherStore);
    context.cli(["task", "create", "APP", "--title", "Same key in another database"], otherStore);
    const otherConfig = join(context.directory, "reveal-other-config.json");
    writeFileSync(otherConfig, JSON.stringify({ ...settings, store: otherStore }));
    const other = await connect(otherConfig);
    try {
      const beforeOther = calls();
      const otherReveal = await reveal("APP-1", chat, other);
      expect(otherReveal.structuredContent).toEqual(requested.structuredContent);
      const otherStoreScope = otherReveal._meta!.revealScope as string;
      expect(otherStoreScope).not.toBe(scope);
      expect(typeof otherStoreScope).toBe("string");
      expect((await read("APP-1", scope, chat, other)).structuredContent).toMatchObject({
        kind: "error",
        selection: { scope: null },
      });
      expect((await read("APP-1", otherStoreScope, chat)).structuredContent).toMatchObject({
        kind: "error",
        selection: { scope: null },
      });
      expect(calls()).toEqual(beforeOther);
      expect((await read("APP-1", otherStoreScope, chat, other)).structuredContent).toMatchObject({
        kind: "ready",
        selection: { scope: otherStoreScope },
        task: { key: "APP-1", title: "Same key in another database" },
      });
      expect((await read(undefined, undefined, chat, other)).structuredContent).toMatchObject({
        kind: "idle",
      });
      expect(readFileSync(rememberedFile, "utf8")).toBe(rememberedSelection);
    } finally {
      await other.close();
    }
  } finally {
    await client.close();
  }
}, 30000);

test("packaged reveal actions guard chat, store and displayed task values", async () => {
  const stores = ["scoped-action-one", "scoped-action-two"].map((name) =>
    join(context.directory, name),
  );
  for (const store of stores) {
    mkdirSync(store);
    context.cli(["project", "create", "APP"], store);
    context.cli(["task", "create", "APP", "--title", "Original", "--priority", "high"], store);
    context.cli(["task", "create", "APP", "--title", "Manual selection"], store);
  }
  const log = join(context.directory, "scoped-action-calls.jsonl");
  const script = join(context.directory, "scoped-action-cli.mjs");
  writeFileSync(log, "");
  writeFileSync(
    script,
    `import {appendFileSync} from 'node:fs';
appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');
await import(${JSON.stringify(pathToFileURL(cliPath).href)});`,
  );
  const configs = stores.map((store, index) => {
    const config = join(context.directory, `scoped-action-${index}.json`);
    writeFileSync(
      config,
      JSON.stringify({
        ...context.settings,
        store,
        cli: ["node", script],
        dataDirectory: join(context.directory, "scoped-action-state"),
      }),
    );
    return config;
  });
  const clients = await Promise.all(configs.map((config) => connect(config)));
  const chat = { thread_id: "scoped-chat", threadId: "scoped-chat" };
  const calls = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  const call = (
    index: number,
    name: string,
    args: Record<string, unknown>,
    meta?: Record<string, unknown>,
  ) => clients[index]!.callTool({ name, arguments: args, _meta: meta });
  try {
    const scopes: Array<string> = [];
    for (const index of [0, 1]) {
      const reveal = await call(index, "reveal_task", { key: "APP-1" }, chat);
      scopes.push(reveal._meta!.revealScope as string);
    }
    expect(scopes[0]).not.toBe(scopes[1]);
    const scope = scopes[0]!;
    expect(
      (await call(0, "remember_selection", { key: "APP-2", expectedScope: scope }, chat))
        .structuredContent,
    ).toMatchObject({ saved: true });
    const selectionFile = join(
      context.directory,
      "scoped-action-state",
      "selections",
      `v1-${scope}.json`,
    );
    const selection = readFileSync(selectionFile, "utf8");
    const snapshots = stores.map(inspectStore);
    const beforeCalls = calls();
    for (const [index, metadata] of [
      [0, undefined],
      [0, { thread_id: "different-chat" }],
      [0, { thread_id: "scoped-chat", threadId: "different-chat" }],
      [1, chat],
    ] as const) {
      for (const [name, args] of [
        ["task_columns", { key: "APP-1" }],
        ["task_edit_options", {}],
        ["move_task", { key: "APP-1", column: "Done", expectedColumn: "Backlog" }],
        ["edit_task", { key: "APP-1", title: "Wrong", expected: { title: "Original" } }],
      ] as const) {
        expect(
          (await call(index, name, { ...args, expectedScope: scope }, metadata)).structuredContent,
        ).toMatchObject({ kind: "error" });
      }
    }
    expect(calls()).toEqual(beforeCalls);
    expect(stores.map(inspectStore)).toEqual(snapshots);
    const scoped = { key: "APP-1", expectedScope: scope };
    const read = async () => (await call(0, "inspect_task", scoped, chat)).structuredContent as any;
    const initial = await read();
    const column = initial.task.column;
    expect((await call(0, "task_columns", scoped, chat)).structuredContent).toMatchObject({
      kind: "ready",
    });
    expect(
      (await call(0, "task_edit_options", { expectedScope: scope }, chat)).structuredContent,
    ).toMatchObject({ kind: "ready" });
    const columns = (await call(0, "task_columns", scoped, chat)).structuredContent as any;
    const destination = columns.columns.find((entry: any) => entry.name !== column).name;
    const beforeMissing = calls();
    expect(
      (await call(0, "move_task", { ...scoped, column: destination }, chat)).structuredContent,
    ).toMatchObject({ kind: "error" });
    expect(
      (
        await call(
          0,
          "edit_task",
          { ...scoped, title: "New", priority: null, expected: { title: "Original" } },
          chat,
        )
      ).structuredContent,
    ).toMatchObject({ kind: "error" });
    expect(calls()).toEqual(beforeMissing);
    expect(
      (await call(0, "move_task", { ...scoped, column: destination, expectedColumn: column }, chat))
        .structuredContent,
    ).toMatchObject({ kind: "ready", changed: true });
    expect(
      (
        await call(
          0,
          "edit_task",
          {
            ...scoped,
            title: "New",
            priority: null,
            expected: { title: "Original", priority: "high" },
          },
          chat,
        )
      ).structuredContent,
    ).toMatchObject({ kind: "ready", changed: true });
    expect((await read()).task).toMatchObject({
      title: "New",
      priority: null,
      column: destination,
    });
    const afterSuccess = stores.map(inspectStore);
    expect(afterSuccess[1]).toEqual(snapshots[1]);
    expect(
      (await call(0, "move_task", { ...scoped, column, expectedColumn: column }, chat))
        .structuredContent,
    ).toMatchObject({ kind: "error" });
    expect(
      (
        await call(
          0,
          "edit_task",
          {
            ...scoped,
            title: "Stale",
            description: "Draft",
            expected: { title: "Original", description: "" },
          },
          chat,
        )
      ).structuredContent,
    ).toMatchObject({ kind: "error", changedFields: ["title"] });
    expect(stores.map(inspectStore)).toEqual(afterSuccess);
    expect((await read()).task).toMatchObject({
      title: "New",
      priority: null,
      column: destination,
    });
    const events = context.cli(["activity", "list", "--task", "APP-1"], stores[0]!);
    for (const action of ["move", "edit"]) {
      const event = events.find((entry: any) => entry.action === action);
      expect(event).toMatchObject({
        actor_kind: "human",
        actor_session_id: null,
        actor_thread_id: null,
      });
      expect(event.actor_client).toEndWith(` ${CODEX_CLIENT}`);
    }
    context.cli(["task", "archive", "APP-1"], stores[0]!);
    expect(
      (await call(0, "move_task", { ...scoped, column, expectedColumn: destination }, chat))
        .structuredContent,
    ).toMatchObject({ kind: "error" });
    expect(
      (
        await call(
          0,
          "edit_task",
          { ...scoped, title: "Archived edit", expected: { title: "New" } },
          chat,
        )
      ).structuredContent,
    ).toMatchObject({ kind: "ready", changed: true });
    expect((await read()).task).toMatchObject({ title: "Archived edit", status: "Archived" });
    expect(readFileSync(selectionFile, "utf8")).toBe(selection);
    expect((await call(0, "inspect_task", {}, chat)).structuredContent).toMatchObject({
      kind: "ready",
      task: { key: "APP-2" },
    });
  } finally {
    await Promise.all(clients.map((client) => client.close()));
  }
}, 60000);

test("relocated Node selection state survives restart and isolates chats and stores", async () => {
  context.cli(["project", "create", "SEL"]);
  context.cli(["task", "create", "SEL", "--title", "Selected task"]);
  context.cli(["task", "create", "SEL", "--title", "Other task"]);
  const metadata = { thread_id: "selection-chat", threadId: "selection-chat" };
  let client = await connect();
  const read = async (key?: string, binding: Record<string, unknown> | undefined = metadata) =>
    (
      await client.callTool({
        name: "inspect_task",
        arguments: key === undefined ? {} : { key },
        _meta: binding,
      })
    ).structuredContent as any;
  const save = async (
    key: string,
    scope: string,
    binding: Record<string, unknown> | undefined = metadata,
  ) =>
    (
      await client.callTool({
        name: "remember_selection",
        arguments: { key, expectedScope: scope },
        _meta: binding,
      })
    ).structuredContent as any;
  try {
    const first = await read("SEL-1");
    const scope = first.selection.scope;
    const before = fingerprint();
    expect((await save("SEL-1", scope)).saved).toBe(true);
    expect(fingerprint()).toEqual(before);
    const savedFile = join(context.settings.dataDirectory, "selections", `v1-${scope}.json`);
    expect(JSON.parse(readFileSync(savedFile, "utf8"))).toEqual({ version: 1, key: "SEL-1" });
    context.cli(["task", "edit", "SEL-1", "--title", "Current authoritative title"]);
    await client.close();
    client = await connect();
    expect(await read()).toMatchObject({
      kind: "ready",
      key: "SEL-1",
      task: { title: "Current authoritative title" },
    });
    expect((await read(undefined, { threadId: "another-chat" })).kind).toBe("idle");
    expect((await save("SEL-2", scope, { thread_id: "another-chat" })).saved).toBe(false);
    expect((await save("SEL-2", scope, { thread_id: "one", threadId: "two" })).saved).toBe(false);
    expect(
      (
        await client.callTool({
          name: "remember_selection",
          arguments: { key: "SEL-2", expectedScope: scope },
        })
      ).structuredContent,
    ).toMatchObject({ saved: false });
    expect(
      (await client.callTool({ name: "inspect_task", arguments: {} })).structuredContent,
    ).toMatchObject({ kind: "idle", selection: { scope: null } });
    expect((await read("SEL-2")).key).toBe("SEL-2");
    expect((await read()).key).toBe("SEL-1");

    const otherStore = join(context.directory, "selection-other-store");
    mkdirSync(otherStore);
    context.cli(["project", "create", "SEL"], otherStore);
    context.cli(["task", "create", "SEL", "--title", "Different store task"], otherStore);
    const config = join(context.directory, "selection-other.json");
    writeFileSync(config, JSON.stringify({ ...context.settings, store: otherStore }));
    const other = await connect(config);
    try {
      expect(
        (await other.callTool({ name: "inspect_task", arguments: {}, _meta: metadata }))
          .structuredContent,
      ).toMatchObject({ kind: "idle" });
      expect(
        (
          await other.callTool({
            name: "remember_selection",
            arguments: { key: "SEL-1", expectedScope: scope },
            _meta: metadata,
          })
        ).structuredContent,
      ).toMatchObject({ saved: false });
    } finally {
      await other.close();
    }
    const concurrent = await connect();
    try {
      const saves = await Promise.all([
        save("SEL-1", scope),
        concurrent.callTool({
          name: "remember_selection",
          arguments: { key: "SEL-2", expectedScope: scope },
          _meta: metadata,
        }),
      ]);
      expect(saves[0].saved).toBe(true);
      expect((saves[1] as any).structuredContent.saved).toBe(true);
      expect(["SEL-1", "SEL-2"]).toContain((await read()).key);
    } finally {
      await concurrent.close();
    }
    expect((await save("SEL-1", scope)).saved).toBe(true);
    context.cli(["task", "delete", "SEL-1", "--yes"]);
    expect(await read()).toMatchObject({ kind: "missing", key: "SEL-1" });
    expect(JSON.parse(readFileSync(savedFile, "utf8")).key).toBe("SEL-1");
  } finally {
    await client.close();
  }
}, 30000);

test("re-extracting the archive preserves external settings, references and selection", async () => {
  const lifecycle = fixture();
  const metadata = { thread_id: "archive-lifecycle-chat" };
  const settings = { ...lifecycle.settings, observe: false, identity: false, captureEffort: true };
  writeFileSync(lifecycle.config, JSON.stringify(settings));
  writeFileSync(
    join(settings.store, "settings.json"),
    JSON.stringify({ telemetry: { mode: "off" } }),
  );
  lifecycle.cli(["project", "create", "LIF"]);
  lifecycle.cli([
    "task",
    "create",
    "LIF",
    "--title",
    "Retained task",
    "--description",
    "Retained description",
  ]);
  persist(settings.dataDirectory, {
    version: 1,
    session: metadata.thread_id,
    ts: new Date().toISOString(),
    references: [{ key: "LIF-1", source: "argv", store: settings.store }],
    replyFailedStore: null,
  });
  writeFileSync(
    join(settings.dataDirectory, "user-retained.json"),
    JSON.stringify({ retained: true }),
  );
  const configBefore = readFileSync(lifecycle.config, "utf8");
  const databaseBefore = fingerprint(settings.store);
  let referencesBefore: ReturnType<typeof fingerprint> | undefined;
  try {
    for (const stage of ["initial", "restart", "re-extracted"]) {
      let plugin = artifact.plugin;
      if (stage === "re-extracted") {
        const replacement = join(lifecycle.directory, "replacement marketplace with spaces");
        await new Bun.Archive(await Bun.file(packaged.archive).arrayBuffer()).extract(replacement);
        plugin = join(replacement, "zinn-codex/plugins/zinn");
      }
      const client = await connect(lifecycle.config, {}, plugin);
      try {
        if (stage === "initial") {
          const initial = (
            await client.callTool({
              name: "inspect_task",
              arguments: { key: "LIF-1" },
              _meta: metadata,
            })
          ).structuredContent as any;
          const saved = await client.callTool({
            name: "remember_selection",
            arguments: { key: "LIF-1", expectedScope: initial.selection.scope },
            _meta: metadata,
          });
          expect(saved.structuredContent).toMatchObject({ saved: true });
          referencesBefore = fingerprint(settings.dataDirectory);
        }
        expect(
          (await client.callTool({ name: "inspect_task", arguments: {}, _meta: metadata }))
            .structuredContent,
        ).toMatchObject({
          kind: "ready",
          task: { key: "LIF-1", title: "Retained task", description: "Retained description" },
        });
        expect(
          (await client.callTool({ name: "recent_tasks", arguments: {}, _meta: metadata }))
            .structuredContent,
        ).toMatchObject({
          references: [{ key: "LIF-1" }],
        });
        expect((await client.readResource({ uri: resource })).contents[0]).toMatchObject({
          uri: resource,
          text: readFileSync(join(artifact.plugin, "widget.html"), "utf8"),
        });
        const disabled = Bun.spawnSync(["node", join(plugin, "hook.mjs")], {
          env: { ...lifecycle.env, ZINN_CODEX_CONFIG: lifecycle.config },
          stdin: Buffer.from(
            JSON.stringify({
              hook_event_name: "PreToolUse",
              session_id: metadata.thread_id,
              cwd: lifecycle.directory,
              model: "fixture-model",
              tool_name: "Bash",
              tool_input: { command: "zinn task view LIF-1" },
            }),
          ),
        });
        expect(disabled.exitCode).toBe(0);
        expect(disabled.stdout.byteLength).toBe(0);
        expect(disabled.stderr.byteLength).toBe(0);
      } finally {
        await client.close();
      }
      expect(readFileSync(lifecycle.config, "utf8")).toBe(configBefore);
      expect(fingerprint(settings.store)).toEqual(databaseBefore);
      expect(fingerprint(settings.dataDirectory)).toEqual(referencesBefore!);
    }
  } finally {
    lifecycle.cleanup();
  }
}, 30000);

test("panel lists the selected task's columns and moves through the configured CLI as a human", async () => {
  context.cli(["project", "column", "create", "--category", "todo", "APP", "--", "-Needs review"]);
  context.cli(["project", "create", "ALT"]);
  context.cli(["project", "column", "create", "--category", "todo", "ALT", "--", "-Alpha"]);
  context.cli(["task", "create", "ALT", "--title", "Other project task"]);
  context.cli([
    "task",
    "create",
    "APP",
    "--title",
    "Move fixture",
    "--description",
    "Keep this description",
  ]);
  context.cli(["task", "create", "APP", "--title", "Earlier destination task"]);
  context.cli(["task", "move", "--", "APP-5", "-Needs review"]);

  const wrongStore = join(context.directory, "inherited-wrong-store");
  const log = join(context.directory, "human-action-env.jsonl");
  const wrapper = join(context.directory, "logging-cli.mjs");
  writeFileSync(
    wrapper,
    `import {appendFileSync} from 'node:fs';
const cliPath = ${JSON.stringify(cliPath)};
const args = process.argv.slice(2);
if (!(args.length === 1 && args[0] === '--version')) {
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({args, actor: ${JSON.stringify(actorEnvironmentNames())}.map(name => [name, process.env[name] ?? null]), custom: process.env.ZINN_TEST_CUSTOM}) + '\\n');
}
process.argv.splice(1, 1, cliPath);
await import(${JSON.stringify(pathToFileURL(cliPath).href)});
`,
  );
  const config = join(context.directory, "human-actions-config.json");
  writeFileSync(config, JSON.stringify({ ...context.settings, cli: ["node", wrapper] }));
  const inheritedActorEnvironment = Object.fromEntries(
    actorEnvironmentNames().map((name) => [name, `synthetic-${name.toLowerCase()}`]),
  );
  const client = await connect(config, {
    ...inheritedActorEnvironment,
    ZINN_DIR: wrongStore,
    ZINN_TEST_CUSTOM: "preserved-custom-value",
  });
  try {
    const columns = (await client.callTool({ name: "task_columns", arguments: { key: "ALT-1" } }))
      .structuredContent as any;
    expect(columns.kind).toBe("ready");
    expect(columns.store).toBe(context.settings.store);
    expect(columns.key).toBe("ALT-1");
    expect(columns.columns.map((column: any) => column.name)).toContain("-Alpha");
    expect(columns.columns.map((column: any) => column.name)).not.toContain("-Needs review");
    expect(
      (await client.callTool({ name: "task_columns", arguments: { key: "ALT-999" } }))
        .structuredContent,
    ).toMatchObject({ kind: "error", key: "ALT-999" });
    expect(
      (await client.callTool({ name: "task_columns", arguments: { key: "invalid" } }))
        .structuredContent,
    ).toMatchObject({ kind: "error", key: "INVALID" });

    const moved = (
      await client.callTool({
        name: "move_task",
        arguments: { key: "APP-4", column: "-Needs review" },
      })
    ).structuredContent as any;
    expect(moved).toMatchObject({
      kind: "ready",
      store: context.settings.store,
      key: "APP-4",
      changed: true,
      task: { key: "APP-4", column: "-Needs review", changed: true },
    });
    const afterMove = context.cli(["activity", "list", "--task", "APP-4"]);
    const moveEvents = afterMove.filter((event: any) => event.action === "move");
    expect(moveEvents).toHaveLength(1);
    expect(moveEvents[0]).toMatchObject({
      actor_kind: "human",
      actor_session_id: null,
      actor_thread_id: null,
      actor_agent: null,
      actor_model: null,
      actor_effort: null,
      changes: { column: [{ name: expect.any(String) }, { name: "-Needs review" }] },
    });
    expect(moveEvents[0].actor_client).toEndWith(` ${CODEX_CLIENT}`);
    expect(moveEvents[0].actor_client).not.toContain("synthetic-zinn_client");
    expect(
      (await client.callTool({ name: "inspect_task", arguments: { key: "APP-4" } }))
        .structuredContent,
    ).toMatchObject({
      kind: "ready",
      task: {
        key: "APP-4",
        title: "Move fixture",
        description: "Keep this description",
        column: "-Needs review",
      },
    });
    expect(
      context.cli(["task", "list", "APP", "--column=-Needs review"]).map((task: any) => task.key),
    ).toEqual(["APP-5", "APP-4"]);
    const unchanged = (
      await client.callTool({
        name: "move_task",
        arguments: { key: "APP-4", column: "-Needs review" },
      })
    ).structuredContent as any;
    expect(unchanged).toMatchObject({ kind: "ready", changed: false, task: { changed: false } });
    expect(
      context
        .cli(["activity", "list", "--task", "APP-4"])
        .filter((event: any) => event.action === "move"),
    ).toHaveLength(1);
    expect(
      (
        await client.callTool({
          name: "move_task",
          arguments: { key: "APP-4", column: "Unavailable" },
        })
      ).structuredContent,
    ).toMatchObject({ kind: "error", key: "APP-4" });
    expect(
      context
        .cli(["activity", "list", "--task", "APP-4"])
        .filter((event: any) => event.action === "move"),
    ).toHaveLength(1);
    expect(
      (await client.callTool({ name: "move_task", arguments: { key: "APP-2", column: "Done" } }))
        .structuredContent,
    ).toMatchObject({ kind: "error", key: "APP-2" });
    expect(
      (await client.callTool({ name: "move_task", arguments: { key: "APP-999", column: "Done" } }))
        .structuredContent,
    ).toMatchObject({ kind: "error", key: "APP-999" });
    expect(
      (await client.callTool({ name: "move_task", arguments: { key: "invalid", column: "Done" } }))
        .structuredContent,
    ).toMatchObject({ kind: "error", key: "INVALID" });

    const childCalls = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const moveCall = childCalls.find(
      (call: any) => call.args[0] === "task" && call.args[1] === "move",
    );
    expect(moveCall.args).toEqual(["task", "move", "--json", "--", "APP-4", "-Needs review"]);
    expect(moveCall.custom).toBe("preserved-custom-value");
    expect(moveCall.actor).toEqual(
      actorEnvironmentNames().map((name) => [name, name === "ZINN_CLIENT" ? CODEX_CLIENT : null]),
    );
    expect(existsSync(wrongStore)).toBe(false);
  } finally {
    await client.close();
  }
});
test("relocated Node field edits preserve literal and omitted values and record the actual predecessor as a human", async () => {
  context.cli(["project", "create", "EDT"]);
  context.cli([
    "task",
    "create",
    "EDT",
    "--title",
    "A",
    "--description",
    "Keep this description",
    "--priority",
    "high",
  ]);
  const wrongStore = join(context.directory, "edit-unselected-store");
  const actorEnv = Object.fromEntries(
    actorEnvironmentNames().map((name) => [name, `synthetic-${name}`]),
  );
  const client = await connect(context.config, { ...actorEnv, ZINN_DIR: wrongStore });
  try {
    const edit = async (fields: Record<string, unknown>, key = "EDT-1") =>
      (await client.callTool({ name: "edit_task", arguments: { key, ...fields } }))
        .structuredContent as any;
    const read = async () =>
      (await client.callTool({ name: "inspect_task", arguments: { key: "EDT-1" } }))
        .structuredContent as any;
    const events = () =>
      context
        .cli(["activity", "list", "--task", "EDT-1"])
        .filter((event: any) => event.action === "edit");
    expect((await read()).task.title).toBe("A");
    context.cli(["task", "edit", "EDT-1", "--title", "C"]);
    const title = "-B <script>literal</script> `$(echo text)`";
    expect(await edit({ title })).toMatchObject({
      kind: "ready",
      changed: true,
      store: context.settings.store,
    });
    expect((await read()).task).toMatchObject({
      title,
      description: "Keep this description",
      priority: "high",
    });
    const panelEvent = events().find((event: any) => event.changes.title?.[1] === title);
    expect(panelEvent).toMatchObject({
      actor_kind: "human",
      actor_session_id: null,
      actor_thread_id: null,
      actor_agent: null,
      actor_model: null,
      actor_effort: null,
      changes: { title: ["C", title] },
    });
    expect(panelEvent.actor_client).toEndWith(` ${CODEX_CLIENT}`);
    expect(panelEvent.actor_client).not.toContain("synthetic-");
    const eventCount = events().length;
    expect(await edit({ title })).toMatchObject({ kind: "ready", changed: false });
    expect(events()).toHaveLength(eventCount);
    for (const fields of [
      { title: "", description: "Should not write" },
      { priority: "invalid" },
      {},
    ]) {
      expect(await edit(fields)).toMatchObject({ kind: "error", uncertain: false });
    }
    expect(events()).toHaveLength(eventCount);
    expect((await read()).task.description).toBe("Keep this description");
    expect(await edit({ description: "", priority: null })).toMatchObject({
      kind: "ready",
      changed: true,
    });
    expect((await read()).task).toMatchObject({ title, description: null, priority: null });
    const description = "- first line\n<script>literal</script>\n最後の行";
    expect(await edit({ description, priority: "urgent" })).toMatchObject({
      kind: "ready",
      changed: true,
    });
    expect((await read()).task).toMatchObject({ title, description, priority: "urgent" });
    context.cli(["task", "archive", "EDT-1"]);
    expect(await edit({ title: "Archived edit" })).toMatchObject({ kind: "ready", changed: true });
    expect((await read()).task).toMatchObject({ title: "Archived edit", status: "Archived" });
    expect(await edit({ title: "Missing" }, "EDT-999")).toMatchObject({
      kind: "error",
      uncertain: false,
    });
    expect(await edit({ title: "Invalid" }, "invalid")).toMatchObject({
      kind: "error",
      key: "INVALID",
    });
    expect(existsSync(wrongStore)).toBe(false);
  } finally {
    await client.close();
  }
}, 30000);

test("guarded Node field saves refuse stale bases atomically and preserve unrelated changes", async () => {
  context.cli(["project", "create", "STALE"]);
  context.cli([
    "task",
    "create",
    "STALE",
    "--title",
    "A",
    "--description",
    "Original text",
    "--priority",
    "high",
  ]);
  const wrongStore = join(context.directory, "guarded-edit-unselected-store");
  const actorEnv = Object.fromEntries(
    actorEnvironmentNames().map((name) => [name, `synthetic-${name}`]),
  );
  const client = await connect(context.config, { ...actorEnv, ZINN_DIR: wrongStore });
  try {
    const edit = async (fields: Record<string, unknown>, expected: Record<string, unknown>) =>
      (
        await client.callTool({
          name: "edit_task",
          arguments: { key: "STALE-1", ...fields, expected },
        })
      ).structuredContent as any;
    const read = () => context.cli(["task", "view", "STALE-1"]);
    const events = () =>
      context
        .cli(["activity", "list", "--task", "STALE-1"])
        .filter((event: any) => event.action === "edit");
    context.cli(["task", "edit", "STALE-1", "--title", "C"]);
    const beforeConflict = events().length;
    expect(
      await edit(
        { title: "B", description: "Draft text" },
        { title: "A", description: "Original text" },
      ),
    ).toMatchObject({
      kind: "error",
      uncertain: false,
      changedFields: ["title"],
      store: context.settings.store,
    });
    expect(read()).toMatchObject({ title: "C", description: "Original text", priority: "high" });
    expect(events()).toHaveLength(beforeConflict);
    expect(await edit({ title: "C" }, { title: "A" })).toMatchObject({
      kind: "error",
      changedFields: ["title"],
    });
    expect(events()).toHaveLength(beforeConflict);
    expect(await edit({ title: "B" }, { title: "C" })).toMatchObject({
      kind: "ready",
      changed: true,
    });
    context.cli(["task", "edit", "STALE-1", "--priority", "low"]);
    expect(
      await edit({ description: "Draft text" }, { description: "Original text" }),
    ).toMatchObject({ kind: "ready", changed: true });
    expect(read()).toMatchObject({ title: "B", description: "Draft text", priority: "low" });
    expect(
      await edit(
        { description: "", priority: null },
        { description: "Draft text", priority: "low" },
      ),
    ).toMatchObject({ kind: "ready", changed: true });
    expect(read()).toMatchObject({ description: null, priority: null });
    expect(
      await edit(
        { description: "Restored", priority: "urgent" },
        { description: "", priority: null },
      ),
    ).toMatchObject({ kind: "ready", changed: true });
    const finalEvent = events()[0];
    expect(finalEvent).toMatchObject({
      actor_kind: "human",
      actor_session_id: null,
      actor_thread_id: null,
      actor_agent: null,
      actor_model: null,
      actor_effort: null,
    });
    expect(finalEvent.actor_client).toEndWith(` ${CODEX_CLIENT}`);
    expect(existsSync(wrongStore)).toBe(false);
  } finally {
    await client.close();
  }
}, 30000);

test("relocated Node artifact reports an absent store without creating it", async () => {
  const absent = join(context.directory, "absent-store");
  const config = join(context.directory, "absent-config.json");
  writeFileSync(config, JSON.stringify({ ...context.settings, store: absent }));
  const client = await connect(config);
  try {
    const metadata = { thread_id: "absent-reveal-chat" };
    const reveal = await client.callTool({
      name: "reveal_task",
      arguments: { key: "APP-1" },
      _meta: metadata,
    });
    expect(reveal.structuredContent).toEqual({ key: "APP-1", status: "requested" });
    expect(existsSync(absent)).toBe(false);
    expect(
      (
        await client.callTool({
          name: "inspect_task",
          arguments: { key: "APP-1", expectedScope: reveal._meta!.revealScope },
          _meta: metadata,
        })
      ).structuredContent,
    ).toMatchObject({ kind: "error" });
    expect(
      (await client.callTool({ name: "inspect_task", arguments: { key: "APP-1" } }))
        .structuredContent,
    ).toMatchObject({ kind: "error" });
    expect(existsSync(absent)).toBe(false);
  } finally {
    await client.close();
  }
}, 30000);

test("relocated panel permits an ordinary upgrade and stays responsive during a slow read", async () => {
  const control = join(context.directory, "control older store");
  const store = join(context.directory, "panel older store");
  seedOlderStore(control);
  seedOlderStore(store);
  const before = inspectStore(store);
  expect(before.snapshot.version).toBe(1);
  const standalone = context.cli(["task", "view", "APP-1"], control);
  const started = join(context.directory, "slow-read-started");
  const script = join(context.directory, "slow-cli.mjs");
  const delayMs = 1800;
  writeFileSync(
    script,
    `import {writeFileSync} from 'node:fs';
if (process.argv[2] === '--version') { console.log(${JSON.stringify(MINIMUM_CLI_VERSION)}); }
else { writeFileSync(${JSON.stringify(started)}, 'started'); setTimeout(() => import(${JSON.stringify(pathToFileURL(cliPath).href)}), ${delayMs}); }`,
  );
  const config = join(context.directory, "slow-config.json");
  writeFileSync(config, JSON.stringify({ ...context.settings, store, cli: ["node", script] }));
  const client = await connect(config);
  try {
    const began = performance.now();
    const pending = client.callTool({ name: "inspect_task", arguments: { key: "APP-1" } });
    await waitFor(() => existsSync(started));
    const responsive = await Promise.race([
      client.listTools().then(() => true),
      Bun.sleep(500).then(() => false),
    ]);
    expect(responsive).toBe(true);
    const result = (await pending).structuredContent as any;
    expect(result).toMatchObject({ kind: "ready", task: standalone });
    expect(performance.now() - began).toBeGreaterThan(delayMs);
    const panelState = inspectStore(store);
    const controlState = inspectStore(control);
    for (const { snapshot } of [panelState, controlState]) {
      const activity = snapshot.rows.activity as Array<StoredActivity>;
      const upgrades = activity.filter((row) => row.action === "upgrade");
      expect(upgrades).toHaveLength(1);
      const upgrade = upgrades[0]!;
      const {
        id: _id,
        created_at: _createdAt,
        actor_client: _client,
        actor_directory: _directory,
        changes,
        ...event
      } = upgrade;
      const { backup: _backup, ...stableChanges } = JSON.parse(changes!);
      expect(stableChanges).toMatchObject({
        previous_version: before.snapshot.version,
        version: latestVersion(MIGRATIONS),
      });
      snapshot.rows.activity = activity.map((row) =>
        row === upgrade ? { ...event, changes: stableChanges } : row,
      );
    }
    expect(panelState).toEqual(controlState);
    expect(readdirSync(join(store, "backups"))).toHaveLength(1);
    expect(readdirSync(join(control, "backups"))).toHaveLength(1);
  } finally {
    await client.close();
  }
}, 30000);

test("relocated Node artifact reads a compatible newer schema like the ordinary CLI", async () => {
  const store = join(context.directory, "newer-schema-store");
  mkdirSync(store);
  context.cli(["project", "create", "APP"], store);
  context.cli(["task", "create", "APP", "--title", "Compatible newer fixture"], store);
  const supportedVersion = latestVersion(MIGRATIONS);
  const databasePath = join(store, "data/zinn.sqlite");
  const db = openDatabase(databasePath);
  try {
    db.exec(`PRAGMA user_version = ${supportedVersion + 1}`);
  } finally {
    db.close();
  }
  const before = inspectStore(store);
  const ordinary = context.cli(["task", "view", "APP-1"], store);
  const config = join(context.directory, "newer-schema-config.json");
  writeFileSync(config, JSON.stringify({ ...context.settings, store }));
  const client = await connect(config);
  try {
    const result = (await client.callTool({ name: "inspect_task", arguments: { key: "APP-1" } }))
      .structuredContent as any;
    expect(result).toMatchObject({ kind: "ready", task: ordinary });
    expect(inspectStore(store)).toEqual(before);
    expect(existsSync(join(store, "backups"))).toBe(false);
  } finally {
    await client.close();
  }
}, 30000);

test("relocated Node artifact reports an incompatible newer schema without fallback or writes", async () => {
  const store = join(context.directory, "incompatible-newer-schema-store");
  mkdirSync(store);
  context.cli(["project", "create", "APP"], store);
  context.cli(["task", "create", "APP", "--title", "Incompatible newer fixture"], store);
  const supportedVersion = latestVersion(MIGRATIONS);
  const databasePath = join(store, "data/zinn.sqlite");
  const db = openDatabase(databasePath);
  try {
    db.exec(`PRAGMA user_version = ${supportedVersion + 1}`);
    db.exec("DROP TABLE task");
  } finally {
    db.close();
  }
  const before = inspectStore(store);
  const calls = join(context.directory, "incompatible-newer-schema-calls.jsonl");
  const cli = join(context.directory, "incompatible-newer-schema-cli.mjs");
  writeFileSync(
    cli,
    `import {appendFileSync} from 'node:fs';
const args = process.argv.slice(2); appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
await import(${JSON.stringify(pathToFileURL(cliPath).href)});`,
  );
  const config = join(context.directory, "incompatible-newer-schema-config.json");
  writeFileSync(
    config,
    JSON.stringify({
      ...context.settings,
      store,
      cli: ["node", cli],
      dataDirectory: join(context.directory, "incompatible-newer-schema-inspector"),
    }),
  );
  const client = await connect(config);
  try {
    const result = (await client.callTool({ name: "inspect_task", arguments: { key: "APP-1" } }))
      .structuredContent as any;
    expect(result.kind).toBe("error");
    expect(
      readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([["--version"], ["capabilities", "--json"], ["task", "view", "APP-1", "--json"]]);
    expect(inspectStore(store)).toEqual(before);
    expect(existsSync(join(store, "backups"))).toBe(false);
  } finally {
    await client.close();
  }
}, 30000);

test("relocated Node artifact and ordinary CLI both refuse an unmarked store", async () => {
  const store = join(context.directory, "unmarked-store");
  seedOlderStore(store);
  const db = openDatabase(join(store, "data/zinn.sqlite"));
  try {
    db.exec("PRAGMA user_version = 0");
  } finally {
    db.close();
  }
  const before = inspectStore(store);
  const ordinaryRefusal = Bun.spawnSync(["node", cliPath, "task", "view", "APP-1", "--json"], {
    env: { ...context.env, ZINN_DIR: store },
  });
  expect(ordinaryRefusal.exitCode).not.toBe(0);
  expect(inspectStore(store)).toEqual(before);

  const refusalConfig = join(context.directory, "unmarked-refusal-config.json");
  writeFileSync(refusalConfig, JSON.stringify({ ...context.settings, store }));
  const refusedClient = await connect(refusalConfig);
  try {
    const result = (
      await refusedClient.callTool({ name: "inspect_task", arguments: { key: "APP-1" } })
    ).structuredContent as any;
    expect(result.kind).toBe("error");
  } finally {
    await refusedClient.close();
  }
  expect(inspectStore(store)).toEqual(before);
  expect(existsSync(join(store, "backups"))).toBe(false);
}, 30000);

test("relocated panel reads the last commit while a writer lock is held and sees the next WAL commit", async () => {
  const store = join(context.directory, "wal-store");
  mkdirSync(store);
  context.cli(["project", "create", "WAL"], store);
  context.cli(["task", "create", "WAL", "--title", "Before concurrent edit"], store);
  const databasePath = join(store, "data/zinn.sqlite");
  const normalSidecarNames = readdirSync(join(store, "data"));
  expect(normalSidecarNames).not.toContain("zinn.sqlite-wal");
  expect(inspectStore(store).snapshot.version).toBe(latestVersion(MIGRATIONS));

  const config = join(context.directory, "wal-panel-config.json");
  writeFileSync(config, JSON.stringify({ ...context.settings, store }));
  const holder = openDatabase(databasePath);
  try {
    holder.exec("PRAGMA journal_mode = WAL");
    holder.exec("PRAGMA wal_autocheckpoint = 0");
    const taskId = holder.query<{ id: string }>("SELECT id FROM task WHERE number = 1").get()!.id;
    holder.exec("BEGIN IMMEDIATE");
    holder.query("UPDATE task SET title = ? WHERE id = ?").run("Uncommitted title", taskId);
    const client = await connect(config);
    try {
      const read = (await client.callTool({ name: "inspect_task", arguments: { key: "WAL-1" } }))
        .structuredContent as any;
      expect(read).toMatchObject({
        kind: "ready",
        task: { key: "WAL-1", title: "Before concurrent edit" },
      });
      expect(existsSync(`${databasePath}-wal`)).toBe(true);
    } finally {
      await client.close();
    }
    holder.exec("ROLLBACK");

    const edit = context.cli(
      ["task", "edit", "WAL-1", "--title", "Committed after panel read"],
      store,
    );
    expect(edit.title).toBe("Committed after panel read");
    expect(existsSync(`${databasePath}-wal`)).toBe(true);

    const walPanel = await connect(config);
    try {
      expect(
        (await walPanel.callTool({ name: "inspect_task", arguments: { key: "WAL-1" } }))
          .structuredContent,
      ).toMatchObject({
        kind: "ready",
        task: { title: "Committed after panel read" },
      });
    } finally {
      await walPanel.close();
    }
    expect(context.cli(["task", "view", "WAL-1"], store).title).toBe("Committed after panel read");

    const mainFileCopy = join(context.directory, "wal-store-main-only.sqlite");
    copyFileSync(databasePath, mainFileCopy);
    const mainOnly = openDatabase(mainFileCopy);
    try {
      expect(
        mainOnly.query<{ title: string }>("SELECT title FROM task WHERE id = ?").get(taskId),
      ).toEqual({ title: "Before concurrent edit" });
    } finally {
      mainOnly.close();
    }
    expect(
      holder.query<{ title: string }>("SELECT title FROM task WHERE id = ?").get(taskId),
    ).toEqual({ title: "Committed after panel read" });
    expect(inspectStore(store).snapshot.version).toBe(latestVersion(MIGRATIONS));
    const events = context.cli(["activity", "list", "--task", "WAL-1"], store);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      action: "edit",
      changes: { title: ["Before concurrent edit", "Committed after panel read"] },
    });
  } finally {
    if (holder.inTransaction) {
      holder.exec("ROLLBACK");
    }
    holder.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    holder.close();
  }

  const restarted = await connect(config);
  try {
    expect(
      (await restarted.callTool({ name: "inspect_task", arguments: { key: "WAL-1" } }))
        .structuredContent,
    ).toMatchObject({ kind: "ready", task: { title: "Committed after panel read" } });
  } finally {
    await restarted.close();
  }
}, 30000);

test("packaged inspector shares CLI views with the editor and caches by release across starts", async () => {
  const manifest = context.cli(["capabilities"]);
  const directory = join(context.directory, "views-cache");
  const log = join(context.directory, "views-calls.jsonl");
  const config = join(context.directory, "views-cache.json");
  const executable = join(context.directory, "views-cli.mjs");
  const source = ["0.47.0", "0.49.0", "0.47.0-dev", "0.48.0-dev", "0.49.0-dev"];
  for (const [index, version] of source.entries()) {
    const views =
      index === 3
        ? undefined
        : {
            ...manifest.views,
            version: index === 4 ? "2.0" : "1.7",
            future: true,
          };
    const fixtureManifest = { ...manifest, cli: { ...manifest.cli, version }, views };
    writeFileSync(
      executable,
      `import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === '--version') { console.log(${JSON.stringify(version)}); }
else if (args[0] === 'capabilities') { console.log(${JSON.stringify(JSON.stringify(fixtureManifest))}); }
else { await import(${JSON.stringify(pathToFileURL(cliPath).href)}); }`,
    );
    writeFileSync(
      config,
      JSON.stringify({ ...context.settings, cli: ["node", executable], dataDirectory: directory }),
    );
    writeFileSync(log, "");
    const incompatible = index >= 3;
    const starts = incompatible ? 1 : 2;
    for (let start = 0; start < starts; start++) {
      const client = await connect(config);
      try {
        const read = async (args: Record<string, unknown>) =>
          (await client.callTool({ name: "inspect_task", arguments: args }))
            .structuredContent as InspectorRead;
        const regular = await read({ key: "APP-1" });
        if (incompatible) {
          expect(regular.kind).toBe("error");
          expect(regular.task).toBeUndefined();
          expect(regular.error).toContain(index === 3 ? "Zinn CLI" : "Codex plugin");
        } else {
          const history = await read({ key: "APP-1", history: true });
          const editor = await client.callTool({ name: "task_edit_options", arguments: {} });
          expect(regular.views).toMatchObject({
            version: "1.7",
            taskDetail: manifest.views.taskDetail,
          });
          expect(regular.task?.activity).toBeUndefined();
          expect(history.task?.activity).toEqual(
            context.cli(["task", "view", "APP-1", "--history"]).activity,
          );
          expect(editor.structuredContent).toMatchObject({ kind: "ready" });
        }
      } finally {
        await client.close();
      }
    }
    const calls: Array<Array<string>> = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(calls.filter(([command]) => command === "capabilities")).toHaveLength(
      index === 2 ? 2 : 1,
    );
    expect(calls.filter(([command]) => command === "task")).toHaveLength(incompatible ? 0 : 4);
  }
}, 30000);

test("structured task and project misses avoid a second CLI read", async () => {
  const cases = [
    { code: "not_found", entity: "task", kind: "missing" },
    { code: "not_found", entity: "project", kind: "missing" },
    { code: "not_found", entity: "database", kind: "error" },
    { code: "storage", entity: "database", kind: "error" },
    { code: "conflict", entity: "database", kind: "error" },
    { code: "malformed", entity: "database", kind: "error" },
  ];
  for (const [index, value] of cases.entries()) {
    const log = join(context.directory, `failure-${index}.jsonl`);
    const script = join(context.directory, `failure-${index}.mjs`);
    const error = JSON.stringify({
      error: { code: value.code, details: { entity: value.entity }, message: "Fixture failure" },
    });
    writeFileSync(
      script,
      `import {appendFileSync} from 'node:fs';
const args = process.argv.slice(2); appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === '--version') { console.log(${JSON.stringify(`${MINIMUM_CLI_VERSION}-dev`)}); }
else if (args[0] === 'capabilities') { await import(${JSON.stringify(pathToFileURL(cliPath).href)}); }
else { process.stderr.write(${JSON.stringify(value.code === "malformed" ? "invalid json" : error)}); process.exitCode = 1; }`,
    );
    const config = join(context.directory, `failure-${index}.json`);
    writeFileSync(config, JSON.stringify({ ...context.settings, cli: ["node", script] }));
    const client = await connect(config);
    try {
      expect(
        (await client.callTool({ name: "inspect_task", arguments: { key: "APP-1" } }))
          .structuredContent,
      ).toMatchObject({ kind: value.kind });
      expect(
        readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
      ).toEqual([["--version"], ["capabilities", "--json"], ["task", "view", "APP-1", "--json"]]);
    } finally {
      await client.close();
    }
  }
});

test("panel cancellation and shutdown stop the owned CLI even when SIGTERM is ignored", async () => {
  const marker = join(context.directory, "owned-child.json");
  const script = join(context.directory, "pending-cli.mjs");
  writeFileSync(
    script,
    `import { renameSync, writeFileSync } from 'node:fs';
if (process.argv[2] === '--version') {
    console.log(${JSON.stringify(`${MINIMUM_CLI_VERSION}-dev`)});
} else if (process.argv[2] === 'capabilities') {
    await import(${JSON.stringify(pathToFileURL(cliPath).href)});
} else {
    const marker = ${JSON.stringify(marker)};
    const temporaryMarker = marker + '.tmp';
    process.on('SIGTERM', () => {});
    writeFileSync(temporaryMarker, JSON.stringify({ pid: process.pid }));
    renameSync(temporaryMarker, marker);
    setInterval(() => {}, 1000);
}`,
  );
  const config = join(context.directory, "pending-config.json");
  writeFileSync(config, JSON.stringify({ ...context.settings, cli: ["node", script] }));
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const client = await connect(config);
  try {
    const advertisedTools = (await client.listTools()).tools.map((tool) => tool.name);
    const cancellation = new AbortController();
    const pending = client
      .callTool({ name: "inspect_task", arguments: { key: "APP-1" } }, undefined, {
        signal: cancellation.signal,
      })
      .catch(() => undefined);
    await waitFor(() => existsSync(marker));
    const first = JSON.parse(readFileSync(marker, "utf8")).pid;
    cancellation.abort();
    await pending;
    await waitFor(() => !alive(first));
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(advertisedTools);
    rmSync(marker);
    const closingRead = client
      .callTool({ name: "inspect_task", arguments: { key: "APP-2" } })
      .catch(() => undefined);
    await waitFor(() => existsSync(marker));
    const second = JSON.parse(readFileSync(marker, "utf8")).pid;
    await client.close();
    await closingRead;
    await waitFor(() => !alive(second));
  } finally {
    await client.close();
  }
});

test("supported CLI owns missing and empty database failures without initializing them", async () => {
  for (const empty of [false, true]) {
    const store = join(context.directory, empty ? "empty-database" : "missing-database");
    mkdirSync(join(store, "data"), { recursive: true });
    if (empty) {
      writeFileSync(join(store, "data/zinn.sqlite"), "");
    }
    const config = join(context.directory, empty ? "empty-config.json" : "missing-config.json");
    writeFileSync(config, JSON.stringify({ ...context.settings, store }));
    const client = await connect(config);
    try {
      expect(
        (await client.callTool({ name: "inspect_task", arguments: { key: "APP-1" } }))
          .structuredContent,
      ).toMatchObject({ kind: "error" });
      expect(existsSync(join(store, "data/zinn.sqlite"))).toBe(empty);
      if (empty) {
        expect(readFileSync(join(store, "data/zinn.sqlite")).byteLength).toBe(0);
      }
      expect(existsSync(join(store, "backups"))).toBe(false);
    } finally {
      await client.close();
    }
  }
});

test("panel enforces CLI output bounds and reaps the child", async () => {
  const marker = join(context.directory, "oversized-child.json");
  const script = join(context.directory, "oversized-cli.mjs");
  writeFileSync(
    script,
    `import {writeFileSync} from 'node:fs';
if (process.argv[2] === '--version') { console.log(${JSON.stringify(MINIMUM_CLI_VERSION)}); }
else { writeFileSync(${JSON.stringify(marker)}, JSON.stringify({pid:process.pid})); process.stdout.write('x'.repeat(8 * 1024 * 1024 + 1)); setInterval(() => {}, 1000); }`,
  );
  const config = join(context.directory, "oversized-config.json");
  writeFileSync(config, JSON.stringify({ ...context.settings, cli: ["node", script] }));
  const client = await connect(config);
  try {
    expect(
      (await client.callTool({ name: "inspect_task", arguments: { key: "APP-1" } }))
        .structuredContent,
    ).toMatchObject({ kind: "error" });
    const pid = JSON.parse(readFileSync(marker, "utf8")).pid;
    expect(() => process.kill(pid, 0)).toThrow();
  } finally {
    await client.close();
  }
});
