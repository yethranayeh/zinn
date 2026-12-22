export const separatorVariants = {
  base: "shrink-0 bg-pewter",
  variants: {
    orientation: {
      horizontal: "h-px w-full",
      vertical: "w-px self-stretch",
    },
  },
  // A horizontal line becomes a road, and a vertical one an uneven stroke of ink around the same 1px
  illustrated: {
    horizontal:
      "illustrated:relative illustrated:h-40 illustrated:overflow-x-clip illustrated:bg-transparent illustrated:before:absolute illustrated:before:-inset-x-5 illustrated:before:top-0 illustrated:before:h-16 illustrated:before:bg-soot illustrated:before:rough-edge illustrated:before:[--rough-bottom:none] illustrated:after:absolute illustrated:after:inset-x-0 illustrated:after:top-15.5 illustrated:after:h-24 illustrated:after:bg-soot illustrated:after:road-foot",
    vertical:
      "illustrated:relative illustrated:bg-transparent illustrated:before:absolute illustrated:before:inset-y-0 illustrated:before:-left-px illustrated:before:w-1 illustrated:before:[--rough-right:none] illustrated:before:bg-soot illustrated:before:rough-edge illustrated:before:[--rough-bottom:none] illustrated:before:[--rough-top:none]",
  },
  defaultVariants: { orientation: "horizontal" },
} as const;

export type SeparatorOrientation = keyof typeof separatorVariants.variants.orientation;
