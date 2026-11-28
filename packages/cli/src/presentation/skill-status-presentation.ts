import type { PresentedSkillStatus } from "../result-schemas.js";
import type { SkillCopies } from "../skill-copies.js";

import { formatStatusRows } from "./doctor-presentation.js";
import { skillInstallCommand } from "../skill-copies.js";

/** What a skill file's frontmatter says about the CLI version it was reviewed for */
export function describeSkillCopy({
  readable,
  reviewedVersion,
}: {
  readable: boolean;
  reviewedVersion: string | null;
}) {
  if (!readable) {
    return "cannot be read";
  }

  return reviewedVersion === null
    ? "names no reviewed CLI version"
    : `was reviewed for CLI ${reviewedVersion}`;
}

export function presentSkillStatus(
  { bundledVersion, copies }: SkillCopies,
  bundledPath: string,
  workingFolder: string,
): PresentedSkillStatus {
  return {
    bundled: { path: bundledPath, reviewedVersion: bundledVersion },
    copies: copies.map(({ path, links, scope, reviewedVersion, matches, readable }) => ({
      path,
      links,
      scope,
      reviewedVersion,
      matches,
      readable,
      remedy: matches ? null : `Update the skill with ${skillInstallCommand(scope, workingFolder)}`,
    })),
  };
}

export function formatSkillStatus({ bundled, copies }: PresentedSkillStatus): string {
  const bundledLine = `The skill this CLI installs at ${bundled.path} ${describeSkillCopy({ readable: true, reviewedVersion: bundled.reviewedVersion })}`;

  if (copies.length === 0) {
    return [bundledLine, "No Zinn skill is installed for agents"].join("\n");
  }

  const rows = copies.map((copy) => {
    const description = `${copy.path} ${describeSkillCopy(copy)}`;
    const message =
      copy.links.length === 0
        ? description
        : `${description}, also reached through ${copy.links.join(", ")}`;

    return {
      status: copy.matches ? ("ok" as const) : ("warning" as const),
      message,
      remedy: copy.remedy,
    };
  });

  return [bundledLine, formatStatusRows(rows)].join("\n");
}
