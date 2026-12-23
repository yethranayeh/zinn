import type { PresentedDoctor, PresentedSkillStatus } from "../src/result-schemas.ts";

import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { homeEnvironment, TEST_ENVIRONMENT } from "../../../scripts/test-isolation.ts";
import { runCli } from "../testing.ts";

// ZINN-624: zinn skill status.

const bundledSkillFolder = join(import.meta.dir, "..", "skills", "zinn");
/** The reviewed version of the skill that ships with the CLI */
const bundledSkillVersion = /zinn-cli-reviewed-version:\s*"([^"]+)"/.exec(
  readFileSync(join(bundledSkillFolder, "SKILL.md"), "utf8"),
)![1]!;
const staleVersion = `${bundledSkillVersion}-old`;
/** File modes stop reads only off Windows and for users other than root */
const doFileModesBind = process.platform !== "win32" && process.getuid?.() !== 0;
/** Grants no access to anyone */
const NO_ACCESS_MODE = 0o000;
/** Owner read and write, everyone else read */
const DEFAULT_FILE_MODE = 0o644;

type Folders = { root: string; home: string; cwd: string; store: string };

/** Gives a test its own HOME, working folder and store, removed when it ends */
async function withFolders(check: (folders: Folders) => Promise<void>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zinn-cli-skill-status-")));
  const folders = {
    root,
    home: join(root, "home"),
    cwd: join(root, "repo"),
    store: join(root, "store"),
  };
  mkdirSync(folders.home);
  mkdirSync(folders.cwd);
  mkdirSync(folders.store);
  try {
    await check(folders);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function run({ home, store }: Folders, args: Array<string>, workingFolder: string) {
  return runCli(args, {
    cwd: workingFolder,
    env: {
      ...TEST_ENVIRONMENT,
      ...homeEnvironment(home),
      ZINN_DIR: store,
      AI_AGENT: "skill-status-test",
      ZINN_DEBUG: undefined,
      DEBUG: undefined,
      DO_NOT_TRACK: undefined,
      FORCE_COLOR: "0",
    },
  });
}

/** Runs `skill status` in text and JSON, expects exit 0 from both, and returns the text and the result */
async function status(folders: Folders, workingFolder = folders.cwd) {
  const text = await run(folders, ["skill", "status"], workingFolder);
  expect(text.code, text.stderr).toBe(0);
  expect(text.stderr).toBe("");
  const json = await run(folders, ["skill", "status", "--json"], workingFolder);
  expect(json.code, json.stderr).toBe(0);
  expect(json.stderr).toBe("");
  return { text: text.stdout, result: JSON.parse(json.stdout) as PresentedSkillStatus };
}

function skillPath(base: string) {
  return join(base, "zinn", "SKILL.md");
}

function installSkill(version: string, base: string) {
  const path = skillPath(base);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `---\nname: zinn\ndescription: >-\n  A test skill.\nmetadata:\n  zinn-cli-reviewed-version: "${version}"\n---\n\nBody\n`,
  );
  return path;
}

/** Links `<base>/zinn` to another skill folder, as the skills CLI does for .claude/skills */
function linkSkill(base: string, target: string) {
  mkdirSync(base, { recursive: true });
  symlinkSync(target, join(base, "zinn"), "dir");
}

test("no copy names the bundled skill, lists no copies and records nothing", () =>
  withFolders(async (folders) => {
    const { text, result } = await status(folders);
    expect(result).toEqual({
      bundled: { path: realpathSync(bundledSkillFolder), reviewedVersion: bundledSkillVersion },
      copies: [],
    });
    expect(text).toContain(realpathSync(bundledSkillFolder));
    expect(text).toContain(bundledSkillVersion);
    expect(readdirSync(folders.store)).toEqual([]);
  }));

test("a matching home copy is listed with no remedy", () =>
  withFolders(async (folders) => {
    const path = installSkill(bundledSkillVersion, join(folders.home, ".agents", "skills"));
    const { text, result } = await status(folders);
    expect(result.copies).toEqual([
      {
        path,
        links: [],
        scope: "home",
        reviewedVersion: bundledSkillVersion,
        matches: true,
        readable: true,
        remedy: null,
      },
    ]);
    expect(text).toContain(path);
    expect(text).not.toContain("zinn skill install");
  }));

test("a stale project copy exits 0 and names the project install, where doctor exits 1", () =>
  withFolders(async (folders) => {
    installSkill(bundledSkillVersion, join(folders.home, ".agents", "skills"));
    const path = installSkill(staleVersion, join(folders.cwd, ".agents", "skills"));
    const { text, result } = await status(folders);
    expect(result.copies).toHaveLength(2);
    expect(result.copies[0]).toMatchObject({ scope: "home", matches: true, remedy: null });
    expect(result.copies[1]).toMatchObject({
      path,
      links: [],
      scope: "project",
      reviewedVersion: staleVersion,
      matches: false,
      readable: true,
    });
    expect(result.copies[1]!.remedy).toContain("zinn skill install --project");
    expect(result.copies[1]!.remedy).toContain(folders.cwd);
    expect(text).toContain(path);
    expect(text).toContain(staleVersion);
    expect(text).toContain("zinn skill install --project");

    const doctor = await run(folders, ["doctor", "--json"], folders.cwd);
    expect(doctor.code).toBe(1);
    const report = JSON.parse(doctor.stdout) as PresentedDoctor;
    expect(report.checks.find(({ id }) => id === "agent_skill")!.message).toContain(path);
  }));

test("a .claude/skills link to the .agents/skills copy is one entry naming the link", () =>
  withFolders(async (folders) => {
    const projectBase = join(folders.cwd, ".agents", "skills");
    const path = installSkill(bundledSkillVersion, projectBase);
    const claudeBase = join(folders.cwd, ".claude", "skills");
    linkSkill(claudeBase, join(projectBase, "zinn"));
    const { text, result } = await status(folders);
    expect(result.copies).toEqual([
      {
        path,
        links: [skillPath(claudeBase)],
        scope: "project",
        reviewedVersion: bundledSkillVersion,
        matches: true,
        readable: true,
        remedy: null,
      },
    ]);
    expect(text).toContain(path);
    expect(text).toContain(skillPath(claudeBase));
  }));

test("a working folder equal to HOME lists each file once", () =>
  withFolders(async (folders) => {
    const path = installSkill(staleVersion, join(folders.home, ".agents", "skills"));
    const { text, result } = await status(folders, folders.home);
    expect(result.copies).toEqual([
      {
        path,
        links: [],
        scope: "home",
        reviewedVersion: staleVersion,
        matches: false,
        readable: true,
        remedy: expect.stringContaining("zinn skill install"),
      },
    ]);
    expect(result.copies[0]!.remedy).not.toContain("--project");
    expect(text.split(path).length - 1).toBe(1);
  }));

test("a copy that cannot be read is listed as unreadable with the install remedy", () =>
  withFolders(async (folders) => {
    // A folder in place of SKILL.md resolves like a file but fails to read on every runtime.
    const path = skillPath(join(folders.home, ".agents", "skills"));
    mkdirSync(path, { recursive: true });
    const { text, result } = await status(folders);
    expect(result.copies).toEqual([
      {
        path,
        links: [],
        scope: "home",
        reviewedVersion: null,
        matches: false,
        readable: false,
        remedy: expect.stringContaining("zinn skill install"),
      },
    ]);
    expect(text).toContain(path);
  }));

test.skipIf(!doFileModesBind)("a SKILL.md without read permission is listed as unreadable", () =>
  withFolders(async (folders) => {
    const path = installSkill(bundledSkillVersion, join(folders.home, ".agents", "skills"));
    chmodSync(path, NO_ACCESS_MODE);
    try {
      const { text, result } = await status(folders);
      expect(result.copies).toEqual([
        {
          path,
          links: [],
          scope: "home",
          reviewedVersion: null,
          matches: false,
          readable: false,
          remedy: expect.stringContaining("zinn skill install"),
        },
      ]);
      expect(text).toContain(path);
    } finally {
      chmodSync(path, DEFAULT_FILE_MODE);
    }
  }),
);
