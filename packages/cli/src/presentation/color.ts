import { styleText } from "node:util";

export type StyleFormat = Parameters<typeof styleText>[0];

let plainOutput = false;

export function setPlainOutput(plain: boolean) {
  plainOutput = plain;
}

export function isPlainOutputEnabled() {
  return plainOutput;
}

/**
 * Bun's styleText emits ANSI even when stdout is piped or NO_COLOR is set, so Zinn decides when to color.
 * FORCE_COLOR (https://force-color.org/) wins over NO_COLOR and the TTY check.
 * Following https://no-color.org/, any NO_COLOR value turns color off.
 */
export function isColorEnabled() {
  if (plainOutput) {
    return false;
  }

  const forceColor = process.env.FORCE_COLOR ?? "";
  const isForceColorSet = forceColor.length > 0;

  if (isForceColorSet) {
    return forceColor !== "0";
  }

  const isNoColorSet = (process.env.NO_COLOR ?? "").length > 0;

  return process.stdout.isTTY === true && !isNoColorSet;
}

export function styleOutputText(format: StyleFormat, text: string) {
  if (!isColorEnabled()) {
    return text;
  }

  return styleText(format, text, { validateStream: false });
}

/** Whether stdout is a terminal and the width it reports, which routers pass to components as props */
export type TerminalProps = { isTerminal?: boolean; terminalWidth?: number };

export function readTerminalProps(): TerminalProps {
  const isTerminal = !plainOutput && process.stdout.isTTY === true;
  return { isTerminal, terminalWidth: isTerminal ? process.stdout.columns : undefined };
}

/**
 * Decoration is output that carries no information, such as a heading rule.
 * It prints only in a terminal, so piped output keeps content alone.
 * Color settings do not affect it.
 */
export function formatDecoration(text: string, { isTerminal = false }: TerminalProps) {
  return isTerminal ? text : "";
}
