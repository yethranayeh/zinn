// A sample oil lamp in blocky pixels, for the pages that show figures in steps.
const lampRows = [
  "................",
  "................",
  "................",
  "................",
  "................",
  "................",
  "................",
  "................",
  ".##############.",
  ".##############.",
  "..############..",
  "....########....",
  ".......##.......",
  ".......##.......",
  ".......##.......",
  ".....######.....",
  "....########....",
];

const flameSteps = [
  [
    "................",
    ".......*........",
    ".......**.......",
    "......***.......",
    "......****......",
    ".....*****......",
    ".....******.....",
    "......****......",
  ],
  [
    "........*.......",
    "........*.......",
    ".......**.......",
    ".......***......",
    "......****......",
    "......*****.....",
    ".....******.....",
    "......****......",
  ],
  [
    "................",
    "................",
    ".......*........",
    ".......**.......",
    "......****......",
    ".....******.....",
    ".....******.....",
    "......****......",
  ],
  [
    ".......*........",
    "......*.........",
    "......**........",
    "......***.......",
    ".....****.......",
    ".....*****......",
    ".....******.....",
    "......****......",
  ],
];

const columns = lampRows[0].length;
const pixel = 8;

export const lampSize = { width: columns * pixel, height: lampRows.length * pixel };
export const flameSize = { width: columns * pixel, height: flameSteps[0].length * pixel };
export const stepCount = flameSteps.length;

function pixels(rows: Array<string>, color: string, offset: { x: number; y: number }) {
  return rows
    .flatMap((row, y) =>
      [...row].map((cell, x) =>
        cell === "."
          ? ""
          : `<rect x="${offset.x + x * pixel}" y="${offset.y + y * pixel}" width="${pixel}" height="${pixel}" fill="${color}"/>`,
      ),
    )
    .join("");
}

function svgUrl(width: number, height: number, content: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges">${content}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function flameStrip(color: string, height: number) {
  const content = flameSteps
    .map((rows, step) => pixels(rows, color, { x: step * lampSize.width, y: 0 }))
    .join("");
  return svgUrl(lampSize.width * stepCount, height, content);
}

/** The lamp without its flame, once per step, so both strips have the same size */
export const lampStrip = svgUrl(
  lampSize.width * stepCount,
  lampSize.height,
  flameSteps
    .map((_, step) => pixels(lampRows, "#000", { x: step * lampSize.width, y: 0 }))
    .join(""),
);
export const lampFlameStrip = flameStrip("#000", lampSize.height);
/** One step of the lamp, for a figure that stands still */
export const stillLamp = svgUrl(
  lampSize.width,
  lampSize.height,
  pixels(lampRows, "#000", { x: 0, y: 0 }) + pixels(flameSteps[0], "#000", { x: 0, y: 0 }),
);

export const drawingSize = { width: 960, height: 280 };

const groundTop = 232;
const lampPlaces = [160, 416, 672];
const lampTop = groundTop - lampSize.height;

/** Three lamps on a ground line, with their flames as separate strips */
export function lampDrawing(ink: string, flame: string) {
  const lamps = lampPlaces.map((x) => pixels(lampRows, ink, { x, y: lampTop })).join("");
  const ground = `<rect y="${groundTop}" width="${drawingSize.width}" height="16" fill="${ink}"/>`;
  return {
    src: svgUrl(drawingSize.width, drawingSize.height, lamps + ground),
    figures: lampPlaces.map((left) => ({
      strip: flameStrip(flame, flameSize.height),
      left,
      top: lampTop,
      ...flameSize,
    })),
  };
}
