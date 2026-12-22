import { cloudinaryImage, cloudinarySources } from "../../images/cloudinary";

const upload = "https://res.cloudinary.com/drwbqceye/image/upload";

function drawing(source: string) {
  return { src: cloudinaryImage(source, 1280), srcset: cloudinarySources(source) };
}

export const longRoadOriginal = `${upload}/v1797964214/long-road-bone_xcgxrx.png`;

export const longRoad = {
  light: drawing(longRoadOriginal),
  dark: drawing(`${upload}/v1797964215/long-road-black_vruzlo.png`),
  width: 2400,
  height: 1000,
  alt: "A procession of skeletal figures carries jars along a road, past pillars, an oil lamp, a barred gate, a narrow bridge and a bell on a wire. One jar is red. At the end, a large hand turns a signpost.",
};

export const roadMap = {
  light: drawing(`${upload}/v1797964215/map-bone_sbvkim.png`),
  dark: drawing(`${upload}/v1797964215/map-black_fwjsdj.png`),
  width: 1600,
  height: 1200,
  alt: "The whole road from above, winding across a thick clay tablet. Figures carry jars past pillars, a gate, a lamp and a bridge, and a hand turns the signpost at the end.",
};

export const pass = {
  light: drawing(`${upload}/v1797964217/pass-bone_mcv8hr.png`),
  dark: drawing(`${upload}/v1797964217/pass-black_rmrnbi.png`),
  width: 900,
  height: 3200,
};

type Stretch = {
  alt: string;
  /** Where the sign's part of the drawing starts and ends, in pixels of the original */
  top: number;
  bottom: number;
  /** Where the road from the stretch above comes in, on the side it bends round */
  entry?: { side: "left" | "right"; at: number };
  /** Where the road leaves for the stretch below */
  exit?: { side: "left" | "right"; at: number };
};

/** The drawing from top to bottom, one stretch for each section */
export const stretches = {
  task: {
    alt: "Three figures walk along a road, each with a jar on the head. The middle jar is red.",
    top: 0,
    bottom: 495,
    exit: { side: "right", at: 590 },
  },
  columns: {
    alt: "Two figures carry jars past four tall pillars.",
    top: 495,
    bottom: 865,
    entry: { side: "right", at: 590 },
    exit: { side: "left", at: 975 },
  },
  claim: {
    alt: "A figure kneels beside a burning oil lamp.",
    top: 865,
    bottom: 1250,
    entry: { side: "left", at: 975 },
    exit: { side: "right", at: 1360 },
  },
  dependency: {
    alt: "A figure stands before a barred gate, its jar set down on the road.",
    top: 1250,
    bottom: 1635,
    entry: { side: "right", at: 1360 },
    exit: { side: "left", at: 1745 },
  },
  wait: {
    alt: "A figure waits at a narrow bridge while another one crosses it with a jar.",
    top: 1635,
    bottom: 2020,
    entry: { side: "left", at: 1745 },
    exit: { side: "right", at: 2130 },
  },
  hook: {
    alt: "A figure with a jar walks into a wire that rings a bell.",
    top: 2020,
    bottom: 2400,
    entry: { side: "right", at: 2130 },
    exit: { side: "left", at: 2515 },
  },
  blame: {
    alt: "Footprints of different feet and shoes cross the road between two figures.",
    top: 2400,
    bottom: 2795,
    entry: { side: "left", at: 2515 },
    exit: { side: "right", at: 2858 },
  },
  signposts: {
    alt: "A large engraved hand turns a signpost beside the road.",
    top: 2795,
    bottom: 3200,
    entry: { side: "right", at: 2858 },
  },
} satisfies Record<string, Stretch>;

export type StretchName = keyof typeof stretches;

export function getStretch(name: StretchName): Stretch {
  return stretches[name];
}
