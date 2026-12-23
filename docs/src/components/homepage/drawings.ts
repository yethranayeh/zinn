import { cloudinaryCrop, cloudinaryImage, cloudinaryUpload } from "../../images/cloudinary";

function arm(source: string) {
  return {
    src: cloudinaryImage(source, 680),
    srcset: [680, 1360].map((width) => `${cloudinaryImage(source, width)} ${width}w`).join(", "),
  };
}

/** The arm that holds the footer's signpost */
export const signpostArm = {
  light: arm(cloudinaryUpload("v1797977289/footer-arm-light_wehgqg.png")),
  dark: arm(cloudinaryUpload("v1797977288/footer-arm-dark_ea6ox1.png")),
  width: 680,
  height: 520,
};

/** A hanging bell that swings in four steps */
export const bell = {
  ink: cloudinaryImage(cloudinaryUpload("v1797977287/footer-bell_v4kcwb.png"), 960),
  steps: 4,
  width: 120,
  height: 300,
};

// The hero's drawing, and the sheets that hold the strips of everything that moves
const heroLight = cloudinaryUpload("v1798025135/homepage-hero-light_x7wivu.png");
const heroDark = cloudinaryUpload("v1798025137/homepage-hero-dark_gctofz.png");
const walkersLight = cloudinaryUpload("v1798025132/homepage-walkers-light_nq1pfm.png");
const walkersDark = cloudinaryUpload("v1798025133/homepage-walkers-dark_eazcc9.png");
const figureSheet = cloudinaryUpload("v1798025139/homepage-figures_dzn4ck.png");

const walkerSize = { width: 112, height: 240 };
const walkerStrip = { width: 672, height: 360 };

/** The parts of the hero that move: their place in the drawing, and their strip on the sheet */
const walkers = [
  { left: 224, top: 448, ...walkerSize, strip: { x: 0, y: 0, ...walkerStrip } },
  { left: 512, top: 448, ...walkerSize, strip: { x: 676, y: 0, ...walkerStrip } },
  { left: 704, top: 448, ...walkerSize, strip: { x: 1352, y: 0, ...walkerStrip } },
  { left: 1072, top: 448, ...walkerSize, strip: { x: 2028, y: 0, ...walkerStrip } },
  { left: 1344, top: 448, ...walkerSize, strip: { x: 2704, y: 0, ...walkerStrip } },
  {
    left: 1664,
    top: 304,
    width: 64,
    height: 64,
    strip: { x: 1352, y: 364, width: 384, height: 96 },
  },
  { left: 1696, top: 448, ...walkerSize, strip: { x: 0, y: 364, ...walkerStrip } },
  { left: 1872, top: 448, ...walkerSize, strip: { x: 676, y: 364, ...walkerStrip } },
];

function heroVersion(source: string, sheet: string) {
  return {
    src: cloudinaryImage(source, 2840),
    srcset: [1136, 1704, 2840, 4260]
      .map((width) => `${cloudinaryImage(source, width)} ${width}w`)
      .join(", "),
    // Lossy compression could shift the strips' colors against the still drawing
    figures: walkers.map(({ strip, ...place }) => ({
      ...place,
      strip: cloudinaryCrop(sheet, strip, "f_png"),
    })),
  };
}

/** The board from its front edge */
export const hero = {
  light: heroVersion(heroLight, walkersLight),
  dark: heroVersion(heroDark, walkersDark),
  width: 2840,
  height: 862,
  steps: 4,
  // Slightly less than the 1775px a phone shows, which still looks sharp on its dense screen
  sizes: "(width < 48rem) 1420px, 2840px",
};

function figureStrip(x: number, y: number, width: number, height: number) {
  return cloudinaryCrop(figureSheet, { x, y, width, height });
}

/** The small figures. Each strip is twice as large as its figure on the page */
export const figures = {
  carrier: {
    ink: figureStrip(348, 0, 1408, 796),
    accent: figureStrip(1760, 0, 1408, 796),
    steps: 4,
    width: 176,
    height: 398,
  },
  stand: { ink: figureStrip(3288, 0, 240, 632), width: 120, height: 316 },
  jar: { ink: figureStrip(1300, 2246, 216, 238), width: 108, height: 119 },
  lamp: {
    ink: figureStrip(0, 1908, 1296, 334),
    accent: figureStrip(1300, 1908, 1296, 334),
    steps: 4,
    width: 162,
    height: 167,
  },
  lowLamp: {
    ink: figureStrip(2600, 1908, 1296, 334),
    accent: figureStrip(0, 2246, 1296, 334),
    steps: 4,
    width: 162,
    height: 167,
  },
  gate: { ink: figureStrip(2788, 1284, 442, 496), width: 221, height: 248 },
  databaseJar: { ink: figureStrip(0, 1284, 580, 620), width: 290, height: 310 },
  backupJar: { ink: figureStrip(3234, 1284, 432, 464), width: 216, height: 232 },
  footprints: { ink: figureStrip(1520, 2246, 1120, 172), width: 560, height: 86 },
  sun: {
    ink: figureStrip(584, 1284, 1040, 520),
    accent: figureStrip(1628, 1284, 1040, 520),
    width: 520,
    height: 260,
  },
  backlogPillar: { ink: figureStrip(2672, 1284, 112, 500), width: 56, height: 250 },
  todoPillar: { ink: figureStrip(3172, 0, 112, 660), width: 56, height: 330 },
  doingPillar: { ink: figureStrip(232, 0, 112, 860), width: 56, height: 430 },
  reviewPillar: { ink: figureStrip(116, 0, 112, 1080), width: 56, height: 540 },
  donePillar: { ink: figureStrip(0, 0, 112, 1280), width: 56, height: 640 },
};
