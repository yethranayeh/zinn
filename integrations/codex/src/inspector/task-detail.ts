import type { PresentedTaskDetail } from "../../../../packages/cli/src/result-schemas.js";
import type { TaskViews } from "./capabilities";

type Relation = PresentedTaskDetail["relations"][number];

export function relationWord(relation: Relation, views: TaskViews) {
  const word = views.words.relations[relation.type];
  if (typeof word === "string") {
    return word;
  }
  return (relation.direction && word?.[relation.direction]) || relation.type;
}

export function priorityWord(priority: string | null, views: TaskViews, compact = false) {
  if (priority === null) {
    return "-";
  }
  const entry = views.words.priorities[priority];
  const initial = priority.charAt(0).toUpperCase();
  return compact ? (entry?.initial ?? initial) : (entry?.word ?? initial + priority.slice(1));
}

export function firstParagraph(description: string) {
  const lines = description.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() !== "");
  if (start === -1) {
    return "";
  }
  const end = lines.findIndex((line, index) => index > start && line.trim() === "");
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

export function taskDetailLayout(width: number, expanded: boolean) {
  const compactWidth = 400;
  const narrowWidth = 320;
  if (expanded || width >= compactWidth) {
    return { compact: false, sectionRank: Infinity, itemRank: Infinity };
  }
  if (width < narrowWidth) {
    return { compact: true, sectionRank: 1, itemRank: 1 };
  }
  return { compact: true, sectionRank: 2, itemRank: 1 };
}
