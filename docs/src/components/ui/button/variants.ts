export const buttonVariants = {
  base: "inline-flex cursor-pointer items-center justify-center gap-2 font-mono no-underline hover:no-underline disabled:cursor-wait disabled:opacity-50",
  variants: {
    variant: {
      ghost:
        "text-left hover:bg-soot/8 focus-visible:outline-current focus-visible:outline-offset-2",
      "ghost-inverted":
        "text-left hover:bg-limestone/8 focus-visible:outline-current focus-visible:outline-offset-2",
      solid:
        "border border-soot bg-soot text-soot-foreground hover:bg-soot/90 focus-visible:outline-soot focus-visible:outline-offset-4",
      outline:
        "border border-soot hover:bg-soot/8 focus-visible:outline-current focus-visible:outline-offset-4",
    },
    size: {
      default: "min-h-11 px-2.5 py-2.5 text-xs",
      large: "min-h-11 px-4 py-3 text-sm",
      icon: "size-11 p-2.5 text-xs",
      "responsive-icon": "p-2.5 text-xs md:size-11",
    },
  },
  defaultVariants: { variant: "ghost", size: "default" },
} as const;

// The inverse pair of an `animated` button. Ink is the text color at rest and becomes the overlay fill. Paper becomes its text.
const sootInk = "[--wipe-ink:var(--color-soot)] [--wipe-paper:var(--color-limestone)]";
const limestoneInk = "[--wipe-ink:var(--color-limestone)] [--wipe-paper:var(--color-soot)]";

// The open state of the wipe: the overlay covers the button and its corner cells.
const wipeOpenOnHover =
  "group-not-disabled/wipe:group-hover/wipe:[--button-wipe:calc(100%+var(--button-wipe-cell)*2)]";
const wipeOpenOnFocus =
  "group-focus-visible/wipe:[--button-wipe:calc(100%+var(--button-wipe-cell)*2)]";

// The `animated` trigger: an inverse overlay wipes over the button on hover or keyboard focus, leaving its corner cells open.
export const buttonWipe = {
  // The button is the hover and focus group for its overlay. Links are never :disabled, so they still wipe.
  base: "group/wipe relative isolate overflow-hidden [--button-wipe-cell:8px]",
  // The stair clip and corner cells live in ButtonContent's style block. The wipe steps once per cell of the stair, 240ms in total.
  overlay: `button-wipe absolute inset-0 flex select-none items-center justify-center gap-2 bg-(--wipe-ink) text-(--wipe-paper) transition-[--button-wipe] duration-240 ease-[steps(6)] ${wipeOpenOnHover} ${wipeOpenOnFocus} motion-reduce:transition-none illustrated:hidden`,
  // `trigger` keeps the resting fill under the uncovered part of the button, so the variant's hover tint stays out of the wipe.
  variants: {
    ghost: { trigger: "hover:bg-transparent", pair: sootInk },
    "ghost-inverted": { trigger: "hover:bg-transparent", pair: limestoneInk },
    solid: { trigger: "hover:bg-soot", pair: limestoneInk },
    outline: { trigger: "hover:bg-transparent", pair: sootInk },
  },
} as const;

// The illustrated look: the surface moves from the button to a worn layer behind its label, so the focus outline stays whole.
// The bites take about 4px, so the layer reaches that far past the button and the label keeps its room.
// Hover swaps the colors at once and shifts the edge, like the next frame of a drawing.
export const buttonIllustrated = {
  base: "illustrated:relative illustrated:isolate illustrated:overflow-visible illustrated:border-transparent illustrated:bg-transparent illustrated:hover:bg-transparent illustrated:focus-visible:outline-offset-6 illustrated:before:absolute illustrated:before:-inset-1 illustrated:before:-z-10 illustrated:before:rough-edge illustrated:not-disabled:hover:before:[--rough-shift:-120px]",
  variants: {
    ghost:
      "illustrated:not-disabled:hover:text-soot-foreground illustrated:not-disabled:hover:before:bg-soot",
    "ghost-inverted":
      "illustrated:not-disabled:hover:text-soot illustrated:not-disabled:hover:before:bg-limestone",
    solid:
      "illustrated:before:border-4 illustrated:before:border-soot illustrated:before:bg-soot illustrated:not-disabled:hover:text-soot illustrated:not-disabled:hover:before:bg-transparent",
    outline:
      "illustrated:before:border-4 illustrated:before:border-soot illustrated:not-disabled:hover:text-soot-foreground illustrated:not-disabled:hover:before:bg-soot",
  },
} as const;

export type ButtonVariant = keyof typeof buttonVariants.variants.variant;
export type ButtonSize = keyof typeof buttonVariants.variants.size;
