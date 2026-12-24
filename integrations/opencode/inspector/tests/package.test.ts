import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import { installConsumer, packInspector, run } from "./package-fixture.ts";

type Schema = {
  title: string;
  required: Array<string>;
  additionalProperties: boolean;
  properties: Record<
    string,
    {
      pattern?: string;
      type?: string;
      items?: { enum?: Array<string> };
    }
  >;
};

/** Parses the flat string, string array and bare value entries of the shipped manifest. */
function parseManifest(text: string): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(trimmed);
    if (match === null) {
      throw new Error(`Unexpected manifest line: ${trimmed}`);
    }
    const raw = match[2]!.trim();
    values[match[1]!] = raw.startsWith('"') || raw.startsWith("[") ? JSON.parse(raw) : raw;
  }
  return values;
}

function filesUnder(directory: string, prefix = ""): Array<string> {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    return entry.isDirectory() ? filesUnder(join(directory, entry.name), path) : [path];
  });
}

let fixture: ReturnType<typeof packInspector>;
let consumer: ReturnType<typeof installConsumer>;
beforeAll(() => {
  fixture = packInspector();
  consumer = installConsumer(fixture);
}, 120_000);
afterAll(() => {
  if (fixture !== undefined) {
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});

test("the packed inspector ships a schema-valid contract 1.23 Psychoscript plugin folder", () => {
  const schema: Schema = JSON.parse(
    readFileSync(
      join(import.meta.dir, "../node_modules/@opencode/plugin/gui-experimental/plugin.schema.json"),
      "utf8",
    ),
  );
  const folder = join(consumer.installed, "dist/psychoscript");
  expect(existsSync(join(folder, "plugin.toml"))).toBe(true);
  const manifest = parseManifest(readFileSync(join(folder, "plugin.toml"), "utf8"));
  for (const key of schema.required) {
    expect(manifest[key]).toBeDefined();
  }
  for (const key of Object.keys(manifest)) {
    expect(schema.properties[key], `manifest field ${key} is not allowed`).toBeDefined();
  }
  for (const [key, value] of Object.entries(manifest)) {
    const pattern = schema.properties[key]?.pattern;
    if (pattern !== undefined) {
      expect(typeof value).toBe("string");
      expect(new RegExp(pattern).test(value as string), `${key} = ${String(value)}`).toBe(true);
    }
  }
  const hostContract = /\(contract (\d+\.\d+)\)/.exec(schema.title)?.[1];
  expect(hostContract).toBe("1.23");
  expect(manifest.contract).toBe(hostContract);
  expect(manifest.id).toBe("zinn");
  expect(manifest.version).toBe(fixture.manifest.version);
  expect(manifest.capabilities).toEqual(["server-rpc"]);
  const allowed = schema.properties.capabilities?.items?.enum ?? [];
  for (const capability of manifest.capabilities as Array<string>) {
    expect(allowed).toContain(capability);
  }
  const entry = manifest.entry as string;
  expect(entry).toMatch(/\.tsx?$/);
  expect(existsSync(join(folder, entry))).toBe(true);
  const members = filesUnder(folder);
  expect(members).toContain("plugin.toml");
  expect(members).toContain(entry);
  expect(
    members.some((path) =>
      /(^|\/)(package\.json|tsconfig[^/]*\.json|node_modules)(\/|$)|NOTES|AGENTS|\.test\.|research/i.test(
        path,
      ),
    ),
  ).toBe(false);
  expect(existsSync(join(consumer.consumer, "node_modules/@opencode/plugin"))).toBe(false);
});

test("the packed inspector ships without OpenTUI peers and installs independently", () => {
  const manifest = JSON.parse(readFileSync(join(consumer.installed, "package.json"), "utf8"));
  expect(manifest.name).toBe(fixture.manifest.name);
  expect(manifest.version).toBe(fixture.manifest.version);
  expect(manifest.exports).toEqual(fixture.manifest.exports);
  expect(manifest.exports["."]).toBe("./dist/index.js");
  expect(manifest.exports["./tui"]).toBe("./dist/tui.js");
  expect(manifest.exports["./rpc"]).toBe("./dist/rpc.js");
  expect(manifest.exports["./gui-experimental"]).toBe("./dist/gui-experimental.cjs");
  expect(existsSync(join(consumer.installed, "dist/index.js"))).toBe(true);
  expect(existsSync(join(consumer.installed, "dist/tui.js"))).toBe(true);
  expect(existsSync(join(consumer.installed, "dist/rpc.js"))).toBe(true);
  expect(existsSync(join(consumer.installed, "dist/gui-experimental.cjs"))).toBe(true);
  const gui = readFileSync(join(consumer.installed, "dist/gui-experimental.cjs"), "utf8");
  expect(gui.length).toBeGreaterThan(0);
  expect(gui).toContain("zinn.snapshot");
  // A dynamic expression beside inlined text inside <style> compiles to a marker
  // in raw CSS text, which throws on mount.
  expect(gui).not.toMatch(/<style>[^<]*<!>/);
  expect(existsSync(join(consumer.installed, "pkg/tui.tsx"))).toBe(false);
  expect(manifest.devDependencies["@opencode/plugin"]).toBe("2.6.7");
  expect(manifest.devDependencies["@opencode/theme"]).toBe("2.6.7");
  expect(manifest.devDependencies["@opentui/core"]).toBe("0.9.18");
  expect(manifest.devDependencies["@opentui/solid"]).toBe("0.9.18");
  expect(manifest.devDependencies["@zinn-dev/opencode-plugin-legacy-gui"]).toBe(
    "npm:@opencode/plugin@2.3.2",
  );
  expect(manifest.dependencies).toBeUndefined();
  expect(manifest.peerDependencies["@opencode/plugin"]).toBe(">=2.3.2 <3");
  expect(manifest.peerDependenciesMeta["@opencode/plugin"]).toEqual({ optional: true });
  expect(manifest.peerDependencies["@opentui/core"]).toBeUndefined();
  expect(manifest.peerDependenciesMeta["@opentui/core"]).toBeUndefined();
  expect(manifest.peerDependencies["@opentui/solid"]).toBeUndefined();
  expect(manifest.peerDependenciesMeta["@opentui/solid"]).toBeUndefined();
  expect(manifest.peerDependencies["effect"]).toBe(">=4.1.0 <5");
  expect(manifest.peerDependenciesMeta["effect"]).toEqual({ optional: true });
  expect(manifest.peerDependencies["solid-js"]).toBe("^1.9.12");
  expect(existsSync(join(consumer.consumer, "node_modules/@opencode/plugin"))).toBe(false);
  expect(existsSync(join(consumer.consumer, "node_modules/@opentui"))).toBe(false);
  expect(
    fixture.members.some((path) => /test|NOTES|AGENTS|install\.sh|tsconfig|bun\.lock/.test(path)),
  ).toBe(false);
});

for (const version of ["0.47.0", "current"]) {
  test(`the installed inspector reads session and native thread contracts from CLI ${version}`, () => {
    const cli =
      version === "current"
        ? resolve(import.meta.dir, "../../../../packages/cli/index.ts")
        : consumer.releasedCLI;
    consumer.useCLI(cli);
    const env = { ...consumer.env, ZINN_DIR: join(fixture.directory, `store-${version}`) };
    mkdirSync(env.ZINN_DIR);
    const command = (args: Array<string>, identity: Record<string, string> = {}) =>
      JSON.parse(
        run([process.execPath, cli, ...args, "--json"], consumer.consumer, { ...env, ...identity }),
      );
    command(["project", "create", "PKG"]);
    const explicit = command(["task", "create", "PKG", "--title", "Explicit session"], {
      ZINN_SESSION_ID: "ses_root",
    });
    const native = command(["task", "create", "PKG", "--title", "Native child"], {
      OPENCODE_SESSION_ID: "ses_child",
    });
    const unrelated = command(["task", "create", "PKG", "--title", "Other conversation"], {
      OPENCODE_SESSION_ID: "ses_other",
    });
    const probe = join(consumer.consumer, "contracts.ts");
    writeFileSync(
      probe,
      `import {readActivityMarks} from ${JSON.stringify(join(consumer.installed, "dist/session.js"))};\nconst read = await readActivityMarks(["ses_root", "ses_child"], ${JSON.stringify([explicit.key, native.key, unrelated.key])});\nconsole.log(JSON.stringify(read.ok ? Object.fromEntries(read.value) : read));\n`,
    );
    expect(JSON.parse(run([process.execPath, probe], consumer.consumer, env))).toEqual({
      [explicit.key]: expect.any(Number),
      [native.key]: expect.any(Number),
    });
  });
}

test("OpenCode 2.6.7 loads the extracted artifact, opens picker and detail, changes settings, and applies update and removal", async () => {
  const { verifyHost } = await import("./host-fixture.ts");
  consumer.useCLI(consumer.releasedCLI);
  run(
    [process.execPath, consumer.releasedCLI, "project", "create", "PKG", "--json"],
    consumer.consumer,
    consumer.env,
  );
  for (const title of ["Package inspector detail", "Other conversation", "Completed task"]) {
    run(
      [process.execPath, consumer.releasedCLI, "task", "create", "PKG", "--title", title, "--json"],
      consumer.consumer,
      consumer.env,
    );
  }
  const result = await verifyHost(fixture, consumer);
  expect(result.version).toBe("2.6.7");
  expect(result.frames).toHaveLength(5);
}, 120_000);

test("OpenCode 2.6.7 serves the Psychoscript GUI descriptor when the package copy exports its manifest", async () => {
  const probeRoot = join(fixture.directory, "psychoscript-probe");
  const app = join(probeRoot, "app");
  for (const name of ["app", "cache", "config", "data", "home", "state", "store"]) {
    mkdirSync(join(probeRoot, name), { recursive: true });
  }
  const pluginCopy = join(probeRoot, "package");
  cpSync(fixture.extracted, pluginCopy, { recursive: true });
  const copyManifest = JSON.parse(readFileSync(join(pluginCopy, "package.json"), "utf8"));
  expect(copyManifest.exports["./gui-experimental"]).toBe("./dist/gui-experimental.cjs");
  copyManifest.exports["./gui-experimental"] = "./dist/psychoscript/plugin.toml";
  writeFileSync(join(pluginCopy, "package.json"), JSON.stringify(copyManifest));
  const configDirectory = join(probeRoot, "config", "opencode");
  mkdirSync(configDirectory, { recursive: true });
  writeFileSync(
    join(configDirectory, "opencode.json"),
    JSON.stringify({
      enabled_providers: [],
      share: "disabled",
      plugins: [{ package: pluginCopy, options: { rows: 2, current: "glyph" } }],
    }),
  );
  const env = {
    ...consumer.env,
    HOME: join(probeRoot, "home"),
    XDG_CONFIG_HOME: join(probeRoot, "config"),
    XDG_DATA_HOME: join(probeRoot, "data"),
    XDG_CACHE_HOME: join(probeRoot, "cache"),
    XDG_STATE_HOME: join(probeRoot, "state"),
    ZINN_DIR: join(probeRoot, "store"),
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
  const drain = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const bytes of stream) {
      serverOutput += decoder.decode(bytes, { stream: true });
    }
  };
  const drains = [drain(server.stdout), drain(server.stderr)];
  try {
    const START_TIMEOUT_MS = 30_000;
    const started = Date.now();
    while (!(
      /server listening on (http:\/\/[^\s]+)/.test(serverOutput) &&
      /server password (\S+)/.test(serverOutput)
    )) {
      if (Date.now() - started > START_TIMEOUT_MS) {
        throw new Error(`Isolated OpenCode server did not start: ${serverOutput.slice(-1000)}`);
      }
      await Bun.sleep(50);
    }
    const base = /server listening on (http:\/\/[^\s]+)/.exec(serverOutput)![1]!;
    const password = /server password (\S+)/.exec(serverOutput)![1]!;
    const request = async (path: string) => {
      const response = await fetch(new URL(path, base), {
        headers: { Authorization: `Basic ${btoa(`opencode:${password}`)}` },
      });
      const text = await response.text();
      return { status: response.status, ok: response.ok, text };
    };
    type ListedPlugin = {
      id?: string;
      features?: Record<string, boolean>;
      state?: { status: string };
    };
    let listed: ListedPlugin | undefined;
    while (listed === undefined) {
      const response = await request("/api/plugin");
      if (response.ok) {
        const body = JSON.parse(response.text);
        const list: Array<ListedPlugin> = Array.isArray(body) ? body : body.data;
        listed = list.find((plugin) => plugin.id === "zinn");
      }
      if (listed === undefined) {
        if (Date.now() - started > START_TIMEOUT_MS) {
          throw new Error(`Server did not list plugin zinn: ${serverOutput.slice(-1000)}`);
        }
        await Bun.sleep(100);
      }
    }
    expect(listed.features).toEqual({ server: true, tui: true, rpc: true, gui: true });
    expect(listed.state?.status).toBe("active");
    const gui = await request(`/api/plugin/gui?id=zinn&directory=${encodeURIComponent(app)}`);
    expect(gui.status).toBe(200);
    const descriptor = JSON.parse(gui.text) as {
      data: { directory: string; manifest: string; revision: string; options: unknown };
    };
    const expectedFolder = join(pluginCopy, "dist/psychoscript");
    expect(realpathSync(descriptor.data.directory)).toBe(realpathSync(expectedFolder));
    expect(descriptor.data.manifest.endsWith("plugin.toml")).toBe(true);
    expect(realpathSync(descriptor.data.manifest)).toBe(
      realpathSync(join(expectedFolder, "plugin.toml")),
    );
    expect(typeof descriptor.data.revision).toBe("string");
    expect(descriptor.data.revision.length).toBeGreaterThan(0);
    expect(descriptor.data.options).toEqual({ rows: 2, current: "glyph" });
  } finally {
    server.kill("SIGTERM");
    await server.exited;
    await Promise.all(drains);
  }
}, 120_000);
