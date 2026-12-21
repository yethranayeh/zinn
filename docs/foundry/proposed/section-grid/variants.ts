export type SectionGridScenario = {
  /** Mono label naming the case, shown above the specimen. */
  label: string;
  /** Heading id for the specimen section. */
  id: string;
  /** Section heading the specimen renders with. */
  title: string;
  /** Links the section lists. */
  items: { name: string; href: string }[];
};

// The cases the specimen page renders: one item, a short last row, full rows.
export const sectionGridScenarios: Array<SectionGridScenario> = [
  {
    label: "One item",
    id: "scenario-one-item",
    title: "Sound",
    items: [{ name: "Board", href: "/sound/board/" }],
  },
  {
    label: "Short last row",
    id: "scenario-short-last-row",
    title: "Proposed",
    items: [
      { name: "Alert", href: "/proposed/alert/" },
      { name: "CaptionTab", href: "/proposed/caption-tab/" },
      { name: "CaptureAnnotations", href: "/proposed/capture-annotations/" },
      { name: "Frame", href: "/proposed/frame/" },
      { name: "HoverCard", href: "/proposed/hover-card/" },
      { name: "TextFrame", href: "/proposed/text-frame/" },
    ],
  },
  {
    label: "Full rows",
    id: "scenario-full-rows",
    title: "Components",
    items: [
      { name: "Button", href: "/button/" },
      { name: "Card", href: "/card/" },
      { name: "Chip", href: "/chip/" },
      { name: "Dialog", href: "/dialog/" },
      { name: "Icon", href: "/icon/" },
      { name: "Input", href: "/input/" },
      { name: "Kbd", href: "/kbd/" },
      { name: "Link", href: "/link/" },
      { name: "Switch", href: "/switch/" },
      { name: "Table", href: "/table/" },
    ],
  },
];
