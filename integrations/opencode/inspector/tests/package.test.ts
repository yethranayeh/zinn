import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { installConsumer, packInspector, run } from "./package-fixture.ts";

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
