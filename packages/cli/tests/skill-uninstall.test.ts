import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { homeEnvironment } from "../../../scripts/test-isolation.ts";
import { errorDocumentSchema } from "../src/errors";
import { runZinn, stubNpx, withIsolatedZinnDir } from "../test-helpers";

const npxArgs = (argsPath: string) => readFileSync(argsPath, "utf8").trimEnd().split("\n");

/** Writes a skill file at `<base>/zinn/SKILL.md` and returns that file's path */
function writeSkillCopy(base: string) {
  const folder = join(base, "zinn");
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "SKILL.md");
  writeFileSync(path, "---\nname: zinn\n---\n");
  return path;
}

/** Gives each test its own HOME and working folder, with the stub npx first on PATH */
async function withUninstallFolders(
  run: (folders: {
    home: string;
    work: string;
    env: Record<string, string>;
    argsPath: string;
  }) => Promise<void>,
) {
  await withIsolatedZinnDir(async (dir) => {
    const root = realpathSync(dir);
    const home = join(root, "home");
    mkdirSync(home);
    const stub = stubNpx(root);
    await run({
      home,
      work: root,
      env: { ...stub.env, ...homeEnvironment(home) },
      argsPath: stub.argsPath,
    });
  });
}

test("skill uninstall removes the zinn skill globally through the skills CLI and passes its output through", async () => {
  await withIsolatedZinnDir(async (dir) => {
    const stub = stubNpx(dir);
    const result = await runZinn(["skill", "uninstall"], dir, stub.env);

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("stub npx ran");
    expect(npxArgs(stub.argsPath)).toEqual(["--yes", "skills", "remove", "zinn", "-g", "-y"]);
  });
});

test("skill uninstall --project removes the copy in the caller's working directory without -g", async () => {
  await withIsolatedZinnDir(async (dir) => {
    const stub = stubNpx(dir);
    const result = await runZinn(["skill", "uninstall", "--project"], dir, stub.env);

    expect(result.code, result.stderr).toBe(0);
    expect(npxArgs(stub.argsPath)).toEqual(["--yes", "skills", "remove", "zinn", "-y"]);
    expect(readFileSync(stub.cwdPath, "utf8").trimEnd()).toBe(realpathSync(dir));
  });
});

test("skill uninstall --json keeps stdout for the result and reports the skills CLI output as notices", async () => {
  await withUninstallFolders(async ({ work, env }) => {
    for (const args of [["--json"], ["--project", "--json"]]) {
      const result = await runZinn(["skill", "uninstall", ...args], work, env);

      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ removed: [] });
      expect(result.stderr).toContain("stub npx ran");
    }
  });
});

test("skill uninstall --json lists a home copy the skills CLI removed", async () => {
  await withUninstallFolders(async ({ home, work, env }) => {
    const agentsSkills = join(home, ".agents", "skills");
    const path = writeSkillCopy(agentsSkills);
    const result = await runZinn(["skill", "uninstall", "--json"], work, {
      ...env,
      STUB_NPX_REMOVE: join(agentsSkills, "zinn"),
    });

    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ removed: [{ path, scope: "home" }] });
  });
});

test("skill uninstall --project --json lists a project copy the skills CLI removed", async () => {
  await withUninstallFolders(async ({ work, env }) => {
    const agentsSkills = join(work, ".agents", "skills");
    const path = writeSkillCopy(agentsSkills);
    const result = await runZinn(["skill", "uninstall", "--project", "--json"], work, {
      ...env,
      STUB_NPX_REMOVE: join(agentsSkills, "zinn"),
    });

    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ removed: [{ path, scope: "project" }] });
  });
});

test("skill uninstall --json lists a copy reached through an agent link once, by its first path", async () => {
  await withUninstallFolders(async ({ home, work, env }) => {
    const agentsSkills = join(home, ".agents", "skills");
    const path = writeSkillCopy(agentsSkills);
    const claudeSkills = join(home, ".claude", "skills");
    mkdirSync(claudeSkills, { recursive: true });
    symlinkSync(join(agentsSkills, "zinn"), join(claudeSkills, "zinn"), "dir");
    const result = await runZinn(["skill", "uninstall", "--json"], work, {
      ...env,
      STUB_NPX_REMOVE: join(agentsSkills, "zinn"),
    });

    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ removed: [{ path, scope: "home" }] });
  });
});

test("skill uninstall --json lists no copy when the skills CLI removed none", async () => {
  await withUninstallFolders(async ({ home, work, env }) => {
    writeSkillCopy(join(home, ".agents", "skills"));
    const result = await runZinn(["skill", "uninstall", "--json"], work, env);

    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ removed: [] });
  });
});

test("skill uninstall exits with the skills CLI's exit code when it fails", async () => {
  await withIsolatedZinnDir(async (dir) => {
    const stub = stubNpx(dir);
    const failingExitCode = "3";
    const env = { ...stub.env, STUB_NPX_EXIT: failingExitCode };

    const text = await runZinn(["skill", "uninstall"], dir, env);
    expect(text.code).toBe(3);
    expect(text.stdout).toContain("stub npx ran");

    const json = await runZinn(["skill", "uninstall", "--json"], dir, env);
    expect(json.code).toBe(3);
    expect(json.stdout).toBe("");
    const { error } = errorDocumentSchema.parse(JSON.parse(json.stderr));
    expect(error.details).toMatchObject({ exitCode: 3 });
    expect(error.details).not.toHaveProperty("path");
    expect(error.diagnostics).toContain("stub npx ran");
  });
});
