import type {
  PresentedProject,
  PresentedProjectListEntry,
  PresentedProjectView,
} from "../result-schemas.js";
import type { TerminalProps } from "./color.js";

import { formatColumnList } from "./column-presentation.js";
import { replaceControlCharacters } from "./control-characters.js";
import { formatDescriptionPreview } from "./description-presentation.js";
import { formatCellSeparator, formatRows } from "./row-layout.js";
import { formatSection } from "./section.js";

type ProjectRow = PresentedProject & { taskCounts?: PresentedProjectListEntry["taskCounts"] };
type ProjectRowOptions = { showsDescriptionPreview?: boolean; showsTaskCounts?: boolean };

export function presentProject(projectMatch: PresentedProject): PresentedProject {
  return {
    id: projectMatch.id,
    key: projectMatch.key,
    name: projectMatch.name,
    description: projectMatch.description,
  };
}

export function formatProjectList(
  presentedProjects: Array<ProjectRow>,
  { showsDescriptionPreview = true, showsTaskCounts = false }: ProjectRowOptions = {},
) {
  return formatRows(
    presentedProjects.map((presented) => {
      const descriptionPreview = showsDescriptionPreview
        ? formatDescriptionPreview(presented.description)
        : "";
      const description =
        descriptionPreview.length > 0 ? `${formatCellSeparator()}${descriptionPreview}` : "";

      if (showsTaskCounts && presented.taskCounts != null) {
        return [
          { text: presented.key },
          { text: presented.name },
          { text: `${presented.taskCounts.active} active` },
          { text: `${presented.taskCounts.archived} archived${description}` },
        ];
      }

      return [{ text: presented.key }, { text: `${presented.name}${description}` }];
    }),
  );
}

/** The project row followed by its description and column task count sections, each shown when it has content */
export function formatProjectDetail(
  presentedProject: PresentedProjectView,
  terminal: TerminalProps = {},
) {
  // The full description follows as its own section, so the row leaves out the preview.
  const sections = [formatProjectList([presentedProject], { showsDescriptionPreview: false })];

  if (presentedProject.description != null) {
    sections.push(
      formatSection(
        "Description",
        replaceControlCharacters(presentedProject.description),
        terminal,
      ),
    );
  }

  if (presentedProject.columns.length > 0) {
    const columnTaskCounts = formatColumnList(presentedProject.columns, {
      showsTaskCounts: true,
      archivedTaskCount: presentedProject.archivedTaskCount,
    });
    sections.push(formatSection("Columns", columnTaskCounts, terminal));
  }

  return sections.join("\n\n");
}
