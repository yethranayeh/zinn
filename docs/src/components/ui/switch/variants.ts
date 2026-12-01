export const switchVariants = {
  base: "group/switch inline-flex items-center gap-2.5 font-mono text-xs",
  // The track is the role=switch button and the group for its knob
  track:
    "group/track relative flex h-4 w-8 shrink-0 cursor-pointer items-center border p-0.5 before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-[''] aria-checked:justify-end focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-default disabled:opacity-50",
  knob: "block size-2.5",
  label:
    "cursor-pointer select-none group-has-disabled/switch:cursor-default group-has-disabled/switch:opacity-50",
  variants: {
    variant: {
      default: {
        track: "border-soot aria-checked:bg-soot focus-visible:outline-soot",
        knob: "bg-soot group-aria-checked/track:bg-limestone",
        // One label stays in full ink. Two labels are a choice: the selected side is in full ink and the other is muted.
        label: "text-soot",
        before: "text-muted-foreground group-has-[[aria-checked=false]]/switch:text-soot",
        after: "text-muted-foreground group-has-[[aria-checked=true]]/switch:text-soot",
      },
      inverted: {
        track: "border-limestone aria-checked:bg-limestone focus-visible:outline-limestone",
        knob: "bg-limestone group-aria-checked/track:bg-soot",
        label: "text-limestone",
        before: "text-soot-muted-foreground group-has-[[aria-checked=false]]/switch:text-limestone",
        after: "text-soot-muted-foreground group-has-[[aria-checked=true]]/switch:text-limestone",
      },
    },
  },
  defaultVariants: { variant: "default" },
} as const;

export type SwitchVariant = keyof typeof switchVariants.variants.variant;
