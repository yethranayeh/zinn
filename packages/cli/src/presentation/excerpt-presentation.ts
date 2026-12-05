import { replaceControlCharacters } from "./control-characters.js";
import { formatCellSeparator } from "./row-layout.js";
import { styleOutputText } from "./color.js";

export function formatSearchExcerpt(
  source: string,
  excerpt: { snippet: string; highlights: Array<[number, number]> },
) {
  const points = Array.from(replaceControlCharacters(excerpt.snippet, { keepsLineBreaks: false }));
  let snippet = "";
  let offset = 0;
  for (const [start, end] of excerpt.highlights) {
    snippet += points.slice(offset, start).join("");
    snippet += styleOutputText(["bold", "yellow"], points.slice(start, end).join(""));
    offset = end;
  }
  snippet += points.slice(offset).join("");
  return `${source}${formatCellSeparator()}${snippet}`;
}
