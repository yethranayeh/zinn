import { cloudinaryImage } from "../../images/cloudinary";

const upload = "https://res.cloudinary.com/drwbqceye/image/upload";

function arm(source: string) {
  return {
    src: cloudinaryImage(source, 680),
    srcset: [680, 1360].map((width) => `${cloudinaryImage(source, width)} ${width}w`).join(", "),
  };
}

/** The arm that holds the footer's signpost */
export const signpostArm = {
  light: arm(`${upload}/v1797977289/footer-arm-light_wehgqg.png`),
  dark: arm(`${upload}/v1797977288/footer-arm-dark_ea6ox1.png`),
  width: 680,
  height: 520,
};

/** A hanging bell that swings in four steps */
export const bell = {
  ink: cloudinaryImage(`${upload}/v1797977287/footer-bell_v4kcwb.png`, 960),
  steps: 4,
  width: 120,
  height: 300,
};
