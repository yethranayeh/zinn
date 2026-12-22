import type { ColumnTone } from "./presentation.ts";
import type { RowTone } from "./rows.ts";
import type { Ctx } from "./types.ts";
import type { RGBA } from "@opentui/core";

export type InspectorTheme = {
  text: RGBA;
  textMuted: RGBA;
  error: RGBA;
  warning: RGBA;
  success: RGBA;
  info: RGBA;
  borderSubtle: RGBA;
  backgroundElement: RGBA;
  accent: RGBA;
};
// Alpha suffixes for tinted backgrounds: about 10% at rest and 20% when active.
export const TINT_ALPHA_SUBTLE = "1a";
export const TINT_ALPHA_STRONG = "33";

// Read theme values inside a reactive computation so theme changes repaint.
export function inspectorTheme(ctx: Ctx): InspectorTheme {
  const t = ctx.theme;
  return {
    text: t.text.base,
    textMuted: t.text.muted,
    error: t.text.feedback.error.base,
    warning: t.text.feedback.warning.base,
    success: t.text.feedback.success.base,
    info: t.text.feedback.info.base,
    borderSubtle: t.border.base,
    backgroundElement: t.background.raised.high,
    accent: t.text.action.primary.base,
  };
}

/** Resolves a column tone to the host's text tokens; a missing tone is normal text. */
export function columnToneColor(theme: InspectorTheme, tone: ColumnTone | null): RGBA {
  if (tone === "info") {
    return theme.info;
  }
  if (tone === "warning") {
    return theme.warning;
  }
  if (tone === "success") {
    return theme.success;
  }
  if (tone === "muted") {
    return theme.textMuted;
  }
  return theme.text;
}

export function toneColor(ctx: Ctx, tone: () => RowTone): () => RGBA {
  const theme = () => inspectorTheme(ctx);
  return () => {
    const value = tone();
    if (value === "warning" || value === "blocked") {
      return theme().warning;
    }
    if (value === "created") {
      return theme().info;
    }
    if (value === "done") {
      return theme().success;
    }
    return theme().text;
  };
}
