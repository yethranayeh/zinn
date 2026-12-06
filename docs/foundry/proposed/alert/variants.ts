export const alertVariants = {
  base: "grid grid-cols-[30px_1fr] grid-rows-[minmax(30px,auto)_1fr] border border-l-0 border-(--ink)/30 bg-(--ink)/5",
  variants: {
    variant: {
      neutral: "[--ink:var(--color-soot)]",
      info: "[--ink:var(--color-verdigris)]",
      error: "[--ink:var(--color-cinnabar)]",
    },
  },
  defaultVariants: { variant: "neutral" },
} as const;

/** Pixel icon in the rail's head, drawn on a 24px grid: a prompt, an i, an exclamation mark */
export const alertIcons = {
  neutral:
    "M6,5h4v2h-4zM8,7h4v2h-4zM10,9h4v2h-4zM12,11h4v2h-4zM10,13h4v2h-4zM8,15h4v2h-4zM6,17h4v2h-4z",
  info: "M10,4h4v4h-4zM8,10h6v2h-6zM10,12h4v6h-4zM8,18h8v2h-8z",
  error: "M10,4h4v10h-4zM10,16h4v4h-4z",
} as const;

export type AlertVariant = keyof typeof alertVariants.variants.variant;
