import { asString, isRecord } from "./parse.ts";
import { PRIORITY_CLEAR_VALUE } from "./task-edit.ts";

/** The first CLI release that publishes the task detail description. */
export const FIRST_VIEWS_CLI_VERSION = "0.47.0";
const SUPPORTED_VIEWS_MAJOR = 1;

export type ViewItem = { role: string; rank: number; label?: string };
export type ViewSection = {
  id: string;
  rank: number;
  heading?: string;
  short?: string;
  onRequest?: boolean;
  items: Array<ViewItem>;
};
export type RelationWords = string | { outgoing: string; incoming: string };
export type ClaimMark = { glyph: string; words: string };
export type EditPriorityChoice = {
  /** The priority value the CLI accepts. */
  value: string;
  /** The CLI's word for the priority, or the label for clearing priority. */
  label: string;
  /** Whether the choice clears priority. */
  clears: boolean;
};
export const CLEAR_PRIORITY_LABEL = "No priority";
export type Views = {
  cliVersion: string;
  sections: Array<ViewSection>;
  relations: Record<string, RelationWords>;
  priorities: Record<string, { word: string; initial: string }>;
  editPriorities: Array<EditPriorityChoice>;
  claimHolder: {
    thisSession?: ClaimMark;
    otherHolder?: ClaimMark;
    unknownOwnership?: ClaimMark;
  };
};
export type ViewsState =
  | { kind: "ready"; views: Views }
  | { kind: "incompatible"; error: string }
  | { kind: "error"; error: string };

function asRank(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}
function parseItems(value: unknown): Array<ViewItem> {
  if (!Array.isArray(value)) {
    return [];
  }
  const items: Array<ViewItem> = [];
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const role = asString(item["role"]);
    const rank = asRank(item["rank"]);
    if (role === undefined || rank === undefined) {
      continue;
    }
    const label = asString(item["label"]);
    items.push(label === undefined ? { role, rank } : { role, rank, label });
  }
  return items;
}
function parseSections(value: unknown): Array<ViewSection> {
  if (!Array.isArray(value)) {
    return [];
  }
  const sections: Array<ViewSection> = [];
  for (const section of value) {
    if (!isRecord(section)) {
      continue;
    }
    const id = asString(section["id"]);
    const rank = asRank(section["rank"]);
    if (id === undefined || rank === undefined) {
      continue;
    }
    sections.push({
      id,
      rank,
      heading: asString(section["heading"]),
      short: asString(section["short"]),
      onRequest: section["onRequest"] === true,
      items: parseItems(section["items"]),
    });
  }
  return sections;
}
function parseRelationWords(value: unknown): Record<string, RelationWords> {
  const words: Record<string, RelationWords> = {};
  if (!isRecord(value)) {
    return words;
  }
  for (const [type, entry] of Object.entries(value)) {
    if (typeof entry === "string") {
      words[type] = entry;
      continue;
    }
    if (!isRecord(entry)) {
      continue;
    }
    const outgoing = asString(entry["outgoing"]);
    const incoming = asString(entry["incoming"]);
    if (outgoing !== undefined && incoming !== undefined) {
      words[type] = { outgoing, incoming };
    }
  }
  return words;
}
function parsePriorities(value: unknown): Views["priorities"] {
  const priorities: Views["priorities"] = {};
  if (!isRecord(value)) {
    return priorities;
  }
  for (const [priority, entry] of Object.entries(value)) {
    if (!isRecord(entry)) {
      continue;
    }
    const word = asString(entry["word"]);
    const initial = asString(entry["initial"]);
    if (word !== undefined && initial !== undefined) {
      priorities[priority] = { word, initial };
    }
  }
  return priorities;
}
function parseClaimMark(value: unknown): ClaimMark | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const glyph = asString(value["glyph"]);
  const words = asString(value["words"]);
  return glyph === undefined || words === undefined ? undefined : { glyph, words };
}

function editCommandChoices(capabilities: unknown): Array<string> {
  const commands =
    isRecord(capabilities) && Array.isArray(capabilities["commands"])
      ? capabilities["commands"]
      : [];
  for (const command of commands) {
    if (!isRecord(command) || !Array.isArray(command["path"])) {
      continue;
    }
    const path = command["path"];
    if (path.length !== 2 || path[0] !== "task" || path[1] !== "edit") {
      continue;
    }
    const input = isRecord(command["input"]) ? command["input"] : undefined;
    const options = isRecord(input?.["options"]) ? input["options"] : undefined;
    const priority = isRecord(options?.["priority"]) ? options["priority"] : undefined;
    const value = isRecord(priority?.["value"]) ? priority["value"] : undefined;
    const choices = value?.["choices"];
    if (!Array.isArray(choices)) {
      return [];
    }
    const strings: Array<string> = [];
    for (const choice of choices) {
      const text = asString(choice);
      if (text !== undefined) {
        strings.push(text);
      }
    }
    return strings;
  }
  return [];
}

/**
 * The priority choices `zinn task edit` accepts, in CLI order, worded from the CLI's views.
 * Returns an empty list when the capabilities list no priority choices.
 */
export function parseEditPriorities(capabilities: unknown): Array<EditPriorityChoice> {
  const choices = editCommandChoices(capabilities);
  if (choices.length === 0) {
    return [];
  }
  const views =
    isRecord(capabilities) && isRecord(capabilities["views"]) ? capabilities["views"] : {};
  const words = isRecord(views["words"]) ? views["words"] : {};
  const priorities = parsePriorities(words["priorities"]);
  const out: Array<EditPriorityChoice> = [];
  for (const choice of choices) {
    if (choice.toLowerCase() === PRIORITY_CLEAR_VALUE) {
      out.push({ value: choice, label: CLEAR_PRIORITY_LABEL, clears: true });
      continue;
    }
    out.push({
      value: choice,
      label: priorities[choice.toLowerCase()]?.word ?? choice,
      clears: false,
    });
  }
  return out;
}

/** Reads the `views` block of `zinn capabilities --json`. Unknown fields, sections and roles are ignored. */
export function parseViews(raw: string): ViewsState {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { kind: "error", error: "zinn capabilities did not return JSON" };
  }
  const cli = isRecord(data) && isRecord(data["cli"]) ? data["cli"] : undefined;
  const cliVersion = asString(cli?.["version"]) ?? "unknown";
  const views = isRecord(data) ? data["views"] : undefined;
  const version = isRecord(views) ? asString(views["version"]) : undefined;
  if (!isRecord(views) || version === undefined) {
    return {
      kind: "incompatible",
      error: `Zinn CLI ${cliVersion} cannot describe task details. Use Zinn CLI ${FIRST_VIEWS_CLI_VERSION} or newer.`,
    };
  }
  const major = Number(version.split(".")[0]);
  if (major !== SUPPORTED_VIEWS_MAJOR) {
    return {
      kind: "incompatible",
      error: `Zinn CLI ${cliVersion} describes task details in a format this plugin cannot read. Update @zinn-dev/opencode.`,
    };
  }
  const detail = isRecord(views["taskDetail"]) ? views["taskDetail"] : {};
  const words = isRecord(views["words"]) ? views["words"] : {};
  const glyphs = isRecord(views["glyphs"]) ? views["glyphs"] : {};
  const holder = isRecord(glyphs["claimHolder"]) ? glyphs["claimHolder"] : {};
  return {
    kind: "ready",
    views: {
      cliVersion,
      sections: parseSections(detail["sections"]),
      relations: parseRelationWords(words["relations"]),
      priorities: parsePriorities(words["priorities"]),
      editPriorities: parseEditPriorities(data),
      claimHolder: {
        thisSession: parseClaimMark(holder["thisSession"]),
        otherHolder: parseClaimMark(holder["otherHolder"]),
        unknownOwnership: parseClaimMark(holder["unknownOwnership"]),
      },
    },
  };
}

/** The relation's label for the viewed task, or its raw type when the description has none. */
export function relationWord(views: Views, type: string, direction: string | null): string {
  const words = views.relations[type];
  if (words === undefined) {
    return type;
  }
  if (typeof words === "string") {
    return words;
  }
  return direction === "incoming" ? words.incoming : words.outgoing;
}
/** The priority word, or the stored value with a capital initial when the description has none. */
export function priorityWord(views: Views | undefined, priority: string): string {
  return views?.priorities[priority]?.word ?? `${priority[0]!.toUpperCase()}${priority.slice(1)}`;
}
