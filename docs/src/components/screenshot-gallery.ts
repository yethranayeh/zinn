export type ScreenshotAppearance = "dark" | "light";

export type ScreenshotScene = {
  id: string;
  label: string;
  images: Partial<Record<ScreenshotAppearance, string>>;
};
