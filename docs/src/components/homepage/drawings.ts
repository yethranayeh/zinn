const files = import.meta.glob<string>("../../images/homepage/*", {
  eager: true,
  query: "?url&no-inline",
  import: "default",
});

/** The address of a drawing. The repository doesn't include the drawings, so it can be empty. */
function drawing(name: string): string {
  return files[`../../images/homepage/${name}`] ?? "";
}

function arm(theme: "light" | "dark") {
  const small = drawing(`footer-arm-${theme}-680.avif`);
  const large = drawing(`footer-arm-${theme}-1360.webp`);

  return { src: small, srcset: `${small} 680w, ${large} 1360w` };
}

/** The arm that holds the footer's signpost */
export const signpostArm = {
  light: arm("light"),
  dark: arm("dark"),
  width: 680,
  height: 520,
};

/** A hanging bell that swings in four steps */
export const bell = {
  ink: drawing("bell.webp"),
  steps: 4,
  width: 120,
  height: 300,
};

const walkerSize = { width: 112, height: 240 };

/** The parts of the hero that move, and their place in the drawing */
const walkers = [
  { left: 224, top: 448, ...walkerSize },
  { left: 512, top: 448, ...walkerSize },
  { left: 704, top: 448, ...walkerSize },
  { left: 1072, top: 448, ...walkerSize },
  { left: 1344, top: 448, ...walkerSize },
  { left: 1664, top: 304, width: 64, height: 64 },
  { left: 1696, top: 448, ...walkerSize },
  { left: 1872, top: 448, ...walkerSize },
];

function heroVersion(theme: "light" | "dark") {
  return {
    src: drawing(`hero-${theme}-2840.avif`),
    srcset: [1136, 1704, 2840, 4260]
      .map((width) => `${drawing(`hero-${theme}-${width}.avif`)} ${width}w`)
      .join(", "),
    figures: walkers.map((place, index) => ({
      ...place,
      strip: drawing(`walker-${theme}-${index + 1}.webp`),
    })),
  };
}

/** The board from its front edge */
export const hero = {
  light: heroVersion("light"),
  dark: heroVersion("dark"),
  width: 2840,
  height: 862,
  steps: 4,
  // Slightly less than the 1775px a phone shows, which still looks sharp on its dense screen
  sizes: "(width < 48rem) 1420px, 2840px",
};

/** The small figures. Each strip is twice as large as its figure on the page */
export const figures = {
  carrier: {
    ink: drawing("carrier-ink.webp"),
    accent: drawing("carrier-accent.webp"),
    steps: 4,
    width: 176,
    height: 398,
  },
  stand: { ink: drawing("stand-ink.webp"), width: 120, height: 316 },
  jar: { ink: drawing("jar-ink.webp"), width: 108, height: 119 },
  lamp: {
    ink: drawing("lamp-ink.webp"),
    accent: drawing("lamp-accent.webp"),
    steps: 4,
    width: 162,
    height: 167,
  },
  lowLamp: {
    ink: drawing("low-lamp-ink.webp"),
    accent: drawing("low-lamp-accent.webp"),
    steps: 4,
    width: 162,
    height: 167,
  },
  gate: { ink: drawing("gate-ink.webp"), width: 221, height: 248 },
  databaseJar: { ink: drawing("database-jar-ink.webp"), width: 290, height: 310 },
  backupJar: { ink: drawing("backup-jar-ink.webp"), width: 216, height: 232 },
  footprints: { ink: drawing("footprints-ink.webp"), width: 560, height: 86 },
  sun: {
    ink: drawing("sun-ink.webp"),
    accent: drawing("sun-accent.webp"),
    width: 520,
    height: 260,
  },
  backlogPillar: { ink: drawing("backlog-pillar-ink.webp"), width: 56, height: 250 },
  todoPillar: { ink: drawing("todo-pillar-ink.webp"), width: 56, height: 330 },
  doingPillar: { ink: drawing("doing-pillar-ink.webp"), width: 56, height: 430 },
  reviewPillar: { ink: drawing("review-pillar-ink.webp"), width: 56, height: 540 },
  donePillar: { ink: drawing("done-pillar-ink.webp"), width: 56, height: 640 },
};
