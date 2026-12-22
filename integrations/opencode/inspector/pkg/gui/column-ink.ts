import type { ColumnTone } from "../presentation.ts";
import type { JSX } from "solid-js";

import { columnTone } from "../presentation.ts";

const TONE_TOKEN: Record<Exclude<ColumnTone, "normal" | "muted">, string> = {
  info: "var(--icon-info-base, #3b82f6)",
  warning: "var(--icon-warning-base, #eab308)",
  success: "var(--icon-success-base, #22c55e)",
};

/** Desktop ink for a column category, from the host's theme tokens where they exist. */
export function columnInk(category: string | null): JSX.CSSProperties {
  const tone = columnTone(category);
  if (tone === null || tone === "normal") {
    return { color: "inherit", opacity: 1 };
  }
  if (tone === "muted") {
    return { color: "var(--text-weak, currentColor)", opacity: 0.6 };
  }
  return { color: TONE_TOKEN[tone], opacity: 1 };
}
