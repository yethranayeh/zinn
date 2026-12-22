// The task detail description the CLI publishes in `zinn capabilities --json` (its `views` block): section order,
// fixed words and claim marks that every Zinn host follows. Pure: hooks/views.ts runs the CLI.

/** The major version of `views` this plugin reads. Unknown fields, sections and roles inside it are ignored. */
export const VIEWS_MAJOR = 1;

/** The CLI's mark for an empty cell, such as a task with no priority. */
export const EMPTY_CELL = "-";

export type ViewItem = { role: string; rank: number; label: string | null };
export type ViewSection = {
  id: string;
  rank: number;
  heading: string | null;
  onRequest: boolean;
  items: Array<ViewItem>;
};
/** One word for a symmetric relation, or one per direction relative to the viewed task. */
export type RelationWords = string | { outgoing: string; incoming: string };
export type PriorityWords = { word: string; initial: string };
export type ClaimGlyph = { glyph: string; words: string };
export type ClaimGlyphs = {
  thisSession: ClaimGlyph;
  otherHolder: ClaimGlyph;
  unknownOwnership: ClaimGlyph;
};

export type Views = {
  version: string;
  /** Task detail sections in the order every host follows. Rank 0 is kept longest. */
  sections: Array<ViewSection>;
  relations: Record<string, RelationWords>;
  priorities: Record<string, PriorityWords>;
  claimHolder: ClaimGlyphs;
};

/** Which side to update when the description cannot be used. */
export type Outdated = "cli" | "plugin";

export type ViewsRead =
  | { ok: true; views: Views }
  | { ok: false; outdated: Outdated; message: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const rank = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

function itemsOf(v: unknown): Array<ViewItem> {
  const out: Array<ViewItem> = [];
  for (const x of Array.isArray(v) ? v : []) {
    if (isObj(x) && str(x["role"]) !== null && rank(x["rank"]) !== null) {
      out.push({ role: x["role"] as string, rank: x["rank"] as number, label: str(x["label"]) });
    }
  }
  return out;
}

function sectionsOf(v: unknown): Array<ViewSection> {
  const out: Array<ViewSection> = [];
  for (const x of Array.isArray(v) ? v : []) {
    if (isObj(x) && str(x["id"]) !== null && rank(x["rank"]) !== null) {
      out.push({
        id: x["id"] as string,
        rank: x["rank"] as number,
        heading: str(x["heading"]),
        onRequest: x["onRequest"] === true,
        items: itemsOf(x["items"]),
      });
    }
  }
  return out;
}

function relationsOf(v: unknown): Record<string, RelationWords> {
  const out: Record<string, RelationWords> = {};
  for (const [type, w] of Object.entries(isObj(v) ? v : {})) {
    if (typeof w === "string") {
      out[type] = w;
    } else if (isObj(w) && str(w["outgoing"]) !== null && str(w["incoming"]) !== null) {
      out[type] = { outgoing: w["outgoing"] as string, incoming: w["incoming"] as string };
    }
  }
  return out;
}

function prioritiesOf(v: unknown): Record<string, PriorityWords> {
  const out: Record<string, PriorityWords> = {};
  for (const [name, w] of Object.entries(isObj(v) ? v : {})) {
    if (isObj(w) && str(w["word"]) !== null && str(w["initial"]) !== null) {
      out[name] = { word: w["word"] as string, initial: w["initial"] as string };
    }
  }
  return out;
}

function glyphOf(v: unknown): ClaimGlyph | null {
  return isObj(v) && str(v["glyph"]) !== null && str(v["words"]) !== null
    ? { glyph: v["glyph"] as string, words: v["words"] as string }
    : null;
}

/**
 * Reads `zinn capabilities --json`. A missing `views` block (an older CLI) or a major version other than
 * VIEWS_MAJOR is an incompatible CLI, and the answer names the side to update. Throws on output that is not JSON.
 */
export function parseViews(stdout: string): ViewsRead {
  const d: unknown = JSON.parse(stdout);
  const top = isObj(d) ? d : {};
  const cli = isObj(top["cli"]) ? str(top["cli"]["version"]) : null;
  const installed = cli === null ? "the Zinn CLI" : `Zinn CLI ${cli}`;
  const v = top["views"];
  if (!isObj(v)) {
    return {
      ok: false,
      outdated: "cli",
      message: `Update the Zinn CLI: ${installed} does not describe task views.`,
    };
  }
  const version = str(v["version"]) ?? "";
  const major = /^(\d+)\.\d+$/.exec(version)?.[1];
  if (major === undefined || Number(major) < VIEWS_MAJOR) {
    return {
      ok: false,
      outdated: "cli",
      message: `Update the Zinn CLI: ${installed} describes task views in version ${version || "unknown"}, and this plugin reads ${VIEWS_MAJOR}.x.`,
    };
  }
  if (Number(major) > VIEWS_MAJOR) {
    return {
      ok: false,
      outdated: "plugin",
      message: `Update the zinn plugin: ${installed} describes task views in version ${version}, and this plugin reads ${VIEWS_MAJOR}.x.`,
    };
  }
  const words = isObj(v["words"]) ? v["words"] : {};
  const holder =
    isObj(v["glyphs"]) && isObj(v["glyphs"]["claimHolder"]) ? v["glyphs"]["claimHolder"] : {};
  const thisSession = glyphOf(holder["thisSession"]);
  const otherHolder = glyphOf(holder["otherHolder"]);
  const unknownOwnership = glyphOf(holder["unknownOwnership"]);
  const sections = sectionsOf(isObj(v["taskDetail"]) ? v["taskDetail"]["sections"] : undefined);
  if (
    sections.length === 0 ||
    thisSession === null ||
    otherHolder === null ||
    unknownOwnership === null
  ) {
    return {
      ok: false,
      outdated: "cli",
      message: `Update the Zinn CLI: the task view description of ${installed} is incomplete.`,
    };
  }
  return {
    ok: true,
    views: {
      version,
      sections,
      relations: relationsOf(words["relations"]),
      priorities: prioritiesOf(words["priorities"]),
      claimHolder: { thisSession, otherHolder, unknownOwnership },
    },
  };
}

/** The CLI's label for a relation as seen from the viewed task. A type the description lacks keeps its raw name. */
export function relationLabel(v: Views, type: string, direction: "outgoing" | "incoming"): string {
  const w = v.relations[type];
  if (w === undefined) {
    return type;
  }
  return typeof w === "string" ? w : w[direction];
}

const capitalized = (p: string): string => p[0]!.toUpperCase() + p.slice(1);

/** The priority word (`High`). No priority is EMPTY_CELL. A priority the description lacks is capitalized. */
export function priorityWord(v: Views, priority: string): string {
  if (priority === "") {
    return EMPTY_CELL;
  }
  return v.priorities[priority]?.word ?? capitalized(priority);
}

/** The priority initial (`H`). No priority is EMPTY_CELL. A priority the description lacks gives its first letter. */
export function priorityInitial(v: Views, priority: string): string {
  if (priority === "") {
    return EMPTY_CELL;
  }
  return v.priorities[priority]?.initial ?? priority[0]!.toUpperCase();
}

/**
 * The task detail sections to draw, in order: those this plugin knows, no section shown only on request (the pane
 * never asks for history), and none ranked above `maxRank`.
 */
export function sectionsFor(
  v: Views,
  known: ReadonlyArray<string>,
  maxRank: number,
): Array<ViewSection> {
  return v.sections.filter((s) => known.includes(s.id) && !s.onRequest && s.rank <= maxRank);
}

/** The roles of one section's items, in the CLI's order, ranked at most `maxRank`. */
export function rolesFor(v: Views, sectionId: string, maxRank: number): Array<string> {
  return (v.sections.find((s) => s.id === sectionId)?.items ?? [])
    .filter((i) => i.rank <= maxRank)
    .map((i) => i.role);
}

/** One item's label, such as `Task created at`. Null when the description gives none. */
export function itemLabel(v: Views, sectionId: string, role: string): string | null {
  return (
    v.sections.find((s) => s.id === sectionId)?.items.find((i) => i.role === role)?.label ?? null
  );
}

/**
 * Whether the session reads the description at its start: the pane draws task detail from it and the footer label
 * takes its claim mark from it. With both off, nothing reads it.
 */
export function viewsWanted(options: Readonly<Record<string, unknown>>): boolean {
  const footerClaim =
    options["enabled"] !== false &&
    options["footerLabel"] !== false &&
    options["footerClaim"] !== false;
  return options["pane"] !== false || footerClaim;
}
