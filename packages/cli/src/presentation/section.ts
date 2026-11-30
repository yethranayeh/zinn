import type { TerminalProps } from "./color.js";

import { formatDecoration, styleOutputText } from "./color.js";
import { displayWidth } from "./text-width.js";

// Heading line width when a terminal reports zero or no width.
const FALLBACK_TERMINAL_WIDTH = 60;
const HEADING_RULE_CHARACTER = "-";

/**
 * A bold heading above its body.
 * A top-level section passes `terminal`. In a terminal its heading sits in a dim rule that fills the line.
 * Otherwise, and in a nested section, the heading ends with a colon.
 */
export function formatSection(heading: string, body: string, terminal?: TerminalProps) {
  return `${formatSectionHeading(heading, terminal)}\n${body}`;
}

function formatSectionHeading(heading: string, terminal: TerminalProps | undefined) {
  if (terminal?.isTerminal !== true) {
    return styleOutputText("bold", `${heading}:`);
  }

  const hasTerminalWidth = terminal.terminalWidth !== undefined && terminal.terminalWidth > 0;
  const lineWidth = hasTerminalWidth ? terminal.terminalWidth! : FALLBACK_TERMINAL_WIDTH;
  const ruleLength = lineWidth - displayWidth(heading) - " ".length;
  const rule =
    ruleLength > 0 ? ` ${styleOutputText("dim", HEADING_RULE_CHARACTER.repeat(ruleLength))}` : "";

  return `${styleOutputText("bold", heading)}${formatDecoration(rule, terminal)}`;
}
