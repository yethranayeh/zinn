export const terminalRelayVariants = {
  base: "grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 border-y border-dashed border-(--ink)/80 py-3",
  variants: {
    variant: {
      neutral: "[--ink:var(--color-soot)]",
      info: "[--ink:var(--color-verdigris)]",
      error: "[--ink:var(--color-cinnabar)]",
    },
  },
  defaultVariants: { variant: "neutral" },
} as const;

/** The stream the CLI prints each kind of line to, shown as the label */
export const terminalRelayStreams = {
  neutral: "stdout",
  info: "stderr",
  error: "stderr",
} as const;

export type TerminalRelayVariant = keyof typeof terminalRelayVariants.variants.variant;
