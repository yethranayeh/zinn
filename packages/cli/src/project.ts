import type { InputConstraint, PositionalInput } from "./input.js";

import { chooseDefaultProject, project, resolveSettings } from "@zinn-dev/core";
import { homedir } from "node:os";

import { CliError } from "./errors.js";
import { violatesConstraint } from "./input.js";
import { UsageError } from "./lib.js";

export const optionalProjectKeyWithAlias = {
  name: "project-key",
  min: 0,
  max: 1,
  value: { kind: "project-key" },
  optionAlias: "project",
} as const satisfies PositionalInput;

export const projectScopeConstraint = {
  kind: "exclusive",
  members: ["positional:project-key", "option:all-projects"],
} as const satisfies InputConstraint;

export const requiredProjectDescription =
  "Omit the project key to use defaultProject from settings; otherwise a project key is required.";

export const projectScopeDescription =
  "An omitted project key uses defaultProject, or all projects if unset. --all-projects overrides the default and cannot be combined with a project key.";

type ProjectKeyOptions = {
  required?: boolean;
  allProjects?: boolean;
  useDefault?: boolean;
};
type ProjectKeyChoice = { key: string; settingsPath?: string };

/** Chooses the explicit project or the configured default, retaining unscoped list/search behavior. */
export function resolveProjectKey(
  typedKey: string | undefined,
  options: ProjectKeyOptions = {},
): string | undefined {
  const choice = chooseProjectKey(typedKey, options);
  if (choice !== undefined) {
    checkDefaultProject(choice);
  }

  return choice?.key;
}

export function chooseProjectKey(
  typedKey: string | undefined,
  { required = false, allProjects = false, useDefault = true }: ProjectKeyOptions = {},
): ProjectKeyChoice | undefined {
  if (allProjects) {
    if (
      violatesConstraint(projectScopeConstraint, {
        "positional:project-key": typedKey,
        "option:all-projects": allProjects,
      })
    ) {
      throw new UsageError(
        "--all-projects cannot be combined with a project key (positional or --project)",
        { argument: "--all-projects" },
      );
    }
    return undefined;
  }

  if (typedKey !== undefined) {
    return { key: typedKey };
  }

  if (!useDefault) {
    return undefined;
  }

  const settings = resolveSettings({ cwd: process.cwd(), env: process.env, home: homedir() });
  const defaultProject = chooseDefaultProject(settings);
  if (defaultProject === null) {
    if (required) {
      throw new UsageError(
        "Missing argument <project-key>. Supply a key or configure defaultProject",
        { argument: "project-key" },
      );
    }
    return undefined;
  }

  return defaultProject;
}

/** Fails when the key came from defaultProject and that project does not exist. */
export function checkDefaultProject({ key, settingsPath }: ProjectKeyChoice) {
  if (settingsPath === undefined) {
    return;
  }

  if (project.getByKey(key) == null) {
    throw new CliError(
      `Default project "${key}" from settings file ${settingsPath} does not exist`,
      "not_found",
      { entity: "project", key, source: "defaultProject", settingsPath },
    );
  }
}
