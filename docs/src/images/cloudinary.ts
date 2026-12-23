const account = "https://res.cloudinary.com/drwbqceye";

/** The address of an uploaded image, as it was uploaded. An asset reads "v1796238974/board_iz563t.png". */
export function cloudinaryUpload(asset: string): string {
  return `${account}/image/upload/${asset}`;
}

/** An uploaded image at this width. Pass "f_png" for a consumer that needs a PNG. */
export function cloudinaryImage(source: string, width: number, format = "f_auto,q_auto"): string {
  return source.replace("/image/upload/", `/image/upload/${format},w_${width}/`);
}

type Crop = { x: number; y: number; width: number; height: number };

/** A part of an uploaded image, in its pixels. Pass "f_png" to keep the colors exact. */
export function cloudinaryCrop(
  source: string,
  { x, y, width, height }: Crop,
  format = "f_auto,q_auto",
): string {
  return source.replace(
    "/image/upload/",
    `/image/upload/c_crop,w_${width},h_${height},x_${x},y_${y}/${format}/`,
  );
}

export function cloudinarySources(source: string): string {
  return [640, 1280, 1920, 2840]
    .map((width) => `${cloudinaryImage(source, width)} ${width}w`)
    .join(", ");
}

/** An uploaded video and its frame at `posterSecond`. The asset has no file extension. */
export function cloudinaryVideo(asset: string, posterSecond: number) {
  const upload = `${account}/video/upload`;

  return {
    src: `${upload}/vc_h264,q_auto/${asset}.mp4`,
    poster: `${upload}/so_${posterSecond},w_1280,f_auto,q_auto/${asset}.jpg`,
  };
}
