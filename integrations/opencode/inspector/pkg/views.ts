import type { Holder } from "./rows.ts";
import type { ViewsState } from "./views-parse.ts";

import { runZinn } from "./data.ts";
import { CLAIM_GLYPH } from "./options.ts";
import { parseViews } from "./views-parse.ts";

export * from "./views-parse.ts";

let viewsCache: Promise<ViewsState> | undefined;
/**
 * Reads the description on the first task detail the person opens and keeps it for this process.
 * An unreadable or incompatible result is not kept, so the next opening reads again.
 */
export function loadViews(): Promise<ViewsState> {
  if (viewsCache === undefined) {
    const pending = runZinn(["capabilities", "--json"]).then((result): ViewsState => {
      if (!result.ok) {
        return { kind: "error", error: result.error };
      }
      return parseViews(result.value);
    });
    viewsCache = pending;
    void pending.then((state) => {
      if (state.kind !== "ready" && viewsCache === pending) {
        viewsCache = undefined;
      }
    });
  }
  return viewsCache;
}

export type ClaimGlyphMap = Record<Holder, string>;
export type ResolvedClaimGlyphs = { glyphs: ClaimGlyphMap; fallback: Array<Holder> };

function validClaimGlyph(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value : undefined;
}

/**
 * The sidebar's claim glyphs from a views description, with each missing or malformed mark
 * falling back to the static glyph and reported in `fallback`.
 */
export function resolveClaimGlyphs(state: ViewsState | undefined): ResolvedClaimGlyphs {
  const marks = state?.kind === "ready" ? state.views.claimHolder : undefined;
  const mine = validClaimGlyph(marks?.thisSession?.glyph);
  const theirs = validClaimGlyph(marks?.otherHolder?.glyph);
  const fallback: Array<Holder> = [];
  if (mine === undefined) {
    fallback.push("mine");
  }
  if (theirs === undefined) {
    fallback.push("theirs");
  }
  return {
    glyphs: { mine: mine ?? CLAIM_GLYPH.mine, theirs: theirs ?? CLAIM_GLYPH.theirs },
    fallback,
  };
}
