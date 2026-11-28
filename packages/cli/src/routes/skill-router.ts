import type { PresentedSkillInstall, PresentedSkillUninstall } from "../result-schemas.js";
import type { RouteDef } from "../types.js";
import type { StdioOptions } from "node:child_process";
import type { CommandInput } from "../input.js";

import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { parseArgs } from "node:util";

import { CliError } from "../errors.js";

import { generateCommandUsage, noInput } from "../input.js";
import {
  diagnostic,
  getOutputMode,
  output,
  validatePositionals,
  validateUniqueOptions,
} from "../lib.js";
import { jsonResult } from "../results.js";
import {
  formatSkillStatus,
  presentSkillStatus,
} from "../presentation/skill-status-presentation.js";
import { bundledSkillDirectory, findSkillCopies, SKILL_NAME } from "../skill-copies.js";

/** On Windows npx is `npx.cmd`, which Node only starts through a shell */
const needsShell = process.platform === "win32";

/** Starts npx with one argument per array item, or on Windows as one command line for the shell */
function startNpx(args: Array<string>, stdio: StdioOptions) {
  if (needsShell) {
    // Node warns when an argument array is combined with a shell (DEP0190), so the line is built here.
    // Windows paths cannot contain double quotes, so quoting each argument keeps spaces inside it.
    const commandLine = ["npx", ...args.map((arg) => `"${arg}"`)].join(" ");
    return spawn(commandLine, { stdio, shell: true });
  }

  return spawn("npx", args, { stdio });
}

const skillScopeInput = {
  options: { project: { type: "boolean" } },
  forms: [{ id: "default", positionals: [] }],
  constraints: [],
} as const satisfies CommandInput;

const skillInputs = {
  install: skillScopeInput,
  uninstall: skillScopeInput,
} as const satisfies Record<string, CommandInput>;

/** Parses the shared skill command arguments and says whether the command targets the current folder */
function parseSkillScope(args: Array<string>) {
  const { positionals, values, tokens } = parseArgs({
    options: skillScopeInput.options,
    args,
    strict: true,
    allowPositionals: true,
    tokens: true,
  });

  validateUniqueOptions(tokens, skillScopeInput.options);
  validatePositionals(positionals, skillScopeInput.forms[0]);

  return values.project === true;
}

/**
 * Runs the skills CLI with the given subcommand and arguments in the current working directory
 * Resolves with its exit code, or `null` if a signal ends it
 */
function runSkillsCli(
  skillsArgs: Array<string>,
  isProject: boolean,
  zinnCommand: string,
): Promise<number | null> {
  const isJson = getOutputMode() === "json";
  /**
   * JSON output keeps stdout for the result and stderr for one error document,
   *  so the skills CLI's output is captured and reported as notices.
   * Without `-g` the skills CLI works in the current folder.
   */
  const scopeArgs = isProject ? [] : ["-g"];
  const child = startNpx(
    ["--yes", "skills", ...skillsArgs, ...scopeArgs, "-y"],
    ["inherit", isJson ? "pipe" : "inherit", isJson ? "pipe" : "inherit"],
  );
  const captured: Array<string> = [];
  // Decoding per stream keeps a character intact when its bytes arrive across two chunks
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding("utf8");
    stream?.on("data", (text: string) => captured.push(text));
  }

  return new Promise((resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        const message = `npx was not found. ${zinnCommand} needs npx, which comes with npm.`;
        reject(new CliError(message, "not_found", undefined, undefined, undefined, error));
      } else {
        reject(error);
      }
    });
    child.once("close", (code) => {
      const lines = captured
        .join("")
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0);
      for (const line of lines) {
        diagnostic(line);
      }
      resolve(code);
    });
  });
}

/**
 * Throws when the skills CLI failed, so Zinn exits with its exit code
 * `details` adds what the error document names besides the exit code
 */
function throwOnSkillsCliFailure(exitCode: number | null, details: { path?: string }) {
  if (exitCode === 0) {
    return;
  }

  const endedBySignal = exitCode === null;
  const failure = new CliError(
    endedBySignal ? "The skills CLI was stopped." : `The skills CLI exited with code ${exitCode}.`,
    "internal",
    { ...details, ...(endedBySignal ? {} : { exitCode }) },
  );

  if (!endedBySignal) {
    failure.exitCode = exitCode;
  }

  throw failure;
}

export const skillRouter = {
  install: {
    summary: "Install the agent skill bundled with this CLI using the skills CLI.",
    effects: { domain: "none", storage: "none", external: ["files", "network"] },
    confirmation: { kind: "none" },
    input: skillInputs.install,
    results: [jsonResult("SkillInstall")],
    run: async (args) => {
      const isProject = parseSkillScope(args);
      const exitCode = await runSkillsCli(
        ["add", bundledSkillDirectory],
        isProject,
        "zinn skill install",
      );
      throwOnSkillsCliFailure(exitCode, { path: bundledSkillDirectory });

      const installed: PresentedSkillInstall = { source: bundledSkillDirectory };
      output(installed, () => "");
    },
    help: `${generateCommandUsage("skill install", skillInputs.install)}

Install the agent skill bundled with this CLI using the skills CLI (https://github.com/vercel-labs/skills).

Runs npx --yes skills add <skill folder> -g -y, where the skill folder is the one inside this CLI's package, and passes the skills CLI's output and exit code through.
Use --project to install into the current folder instead. It runs the same command without -g there, and the skills CLI records the copy in that folder's skills-lock.json.
Rerun it after upgrading Zinn, or run npx skills update -g, which reads the same folder. Each project with its own copy needs zinn skill install --project rerun there after an upgrade.
With --json, the skills CLI's output is reported as notices: on stderr after the result, or in error.diagnostics when it fails.`,
  },
  status: {
    summary:
      "List the Zinn agent skill copies and whether each matches the skill this CLI installs.",
    effects: { domain: "none", storage: "none", external: [] },
    confirmation: { kind: "none" },
    input: noInput,
    results: [jsonResult("SkillStatus")],
    run: (args) => {
      const { positionals } = parseArgs({
        options: noInput.options,
        args,
        strict: true,
        allowPositionals: true,
      });
      validatePositionals(positionals, noInput.forms[0]);
      const workingFolder = process.cwd();
      const status = presentSkillStatus(
        findSkillCopies(homedir(), workingFolder),
        bundledSkillDirectory,
        workingFolder,
      );
      output(status, formatSkillStatus);
    },
    help: `${generateCommandUsage("skill status", noInput)}

List the Zinn skill copies agents may load and whether each matches the skill this CLI installs.

Checks ~/.agents/skills/zinn, ~/.claude/skills/zinn and the same two folders in the current folder, as zinn doctor does. Paths that reach one file through links count as one copy. Each copy that differs names the command that updates it.
Reads local files only and changes nothing.
Exits 0 when a copy differs. zinn doctor exits 1 then. With --json, matches says whether each copy matches.`,
  },
  uninstall: {
    summary: "Remove the Zinn agent skill using the skills CLI.",
    effects: { domain: "none", storage: "none", external: ["files", "network"] },
    confirmation: { kind: "none" },
    input: skillInputs.uninstall,
    results: [jsonResult("SkillUninstall")],
    run: async (args) => {
      const isProject = parseSkillScope(args);
      const copiesBefore = findSkillCopies(homedir(), process.cwd()).copies;
      const exitCode = await runSkillsCli(
        ["remove", SKILL_NAME],
        isProject,
        "zinn skill uninstall",
      );
      throwOnSkillsCliFailure(exitCode, {});

      const realPathsAfter = new Set(
        findSkillCopies(homedir(), process.cwd()).copies.map((copy) => copy.realPath),
      );
      const result: PresentedSkillUninstall = {
        removed: copiesBefore
          .filter((copy) => !realPathsAfter.has(copy.realPath))
          .map(({ path, scope }) => ({ path, scope })),
      };
      output(result, () => "");
    },
    help: `${generateCommandUsage("skill uninstall", skillInputs.uninstall)}

Remove the Zinn agent skill using the skills CLI (https://github.com/vercel-labs/skills).

Runs npx --yes skills remove zinn -g -y and passes the skills CLI's output and exit code through. It removes the global copy and its agent links.
Use --project to remove the copy in the current folder instead. It runs the same command without -g there.
The skill is removed by its name, zinn, so a copy installed from another source, such as the GitHub repository, is removed too.
zinn skill install puts the skill back.
With --json, the result lists the removed copies among ~/.agents/skills/zinn, ~/.claude/skills/zinn and the same two folders in the current folder, though the skills CLI may also remove copies in other agent folders.
With --json, the skills CLI's output is reported as notices: on stderr after the result, or in error.diagnostics when it fails.`,
  },
} satisfies RouteDef;
