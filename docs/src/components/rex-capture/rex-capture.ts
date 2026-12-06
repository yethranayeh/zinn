import { rexScenes } from "../../config/rex-theme";
import { cloudinaryImage, cloudinarySources } from "../../images/cloudinary";
import { trackEvent } from "../../scripts/analytics";
import { contrastingAppearance, onSiteThemeChange } from "../../scripts/site-theme";
import { layoutCaptureAnnotations, setActiveCaptureAnnotation } from "./capture-annotations";

type Appearance = "dark" | "light";

const previewSizes =
  "(min-width: 90rem) 72rem, (min-width: 64rem) calc(100vw - 16rem), (min-width: 48rem) calc(100vw - 10rem), calc(100vw - 5rem)";

const sceneEventDebounceMs = 200;

function initFigure(root: HTMLElement): void {
  const surface = root.querySelector<HTMLElement>("[data-capture-surface]");
  if (!surface) {
    return;
  }

  // One image per appearance, switched by the site theme before this script runs. Both get the same source.
  const images = [...surface.querySelectorAll<HTMLImageElement>("[data-rex-image]")];
  const enlarge = surface.querySelector<HTMLAnchorElement>("[data-rex-enlarge]")!;
  const tablist = surface.querySelector<HTMLElement>("[data-rex-tablist]")!;
  const tabs = [...surface.querySelectorAll<HTMLButtonElement>("[data-rex-tab]")];
  const appearanceSwitch = root.querySelector<HTMLElement>("[data-rex-appearance]")!;
  const appearanceTrack = appearanceSwitch.querySelector<HTMLButtonElement>("[role=switch]")!;

  let sceneId = rexScenes[0]!.id;
  let appearance: Appearance = contrastingAppearance();
  // The capture follows the site theme until the visitor uses its own switch.
  let followTheme = true;
  let sceneEventTimer: ReturnType<typeof setTimeout> | undefined;

  const currentScene = () => rexScenes.find((scene) => scene.id === sceneId) ?? rexScenes[0]!;

  function scheduleSceneEvent(id: string): void {
    if (sceneEventTimer !== undefined) {
      clearTimeout(sceneEventTimer);
    }

    sceneEventTimer = setTimeout(() => {
      trackEvent("gallery-scene", { scene: id });
      sceneEventTimer = undefined;
    }, sceneEventDebounceMs);
  }

  function render(): void {
    const scene = currentScene();
    const source = scene.images[appearance]!;
    for (const image of images) {
      image.srcset = cloudinarySources(source);
      image.src = cloudinaryImage(source, 1280);
      image.dataset.original = source;
      image.alt = `The Zinn theme in Rex, ${scene.label} scene, ${appearance} mode`;
    }
    enlarge.href = source;
    enlarge.dataset.lightboxTitle = `Zinn theme in Rex · ${scene.label} · ${appearance}`;

    for (const tab of tabs) {
      const selected = tab.dataset.rexTab === sceneId;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    appearanceTrack.setAttribute("aria-checked", String(appearance === "dark"));
    setActiveCaptureAnnotation(root, sceneId);
    layoutCaptureAnnotations(root);
  }

  function select(next: string): void {
    if (next === sceneId) {
      return;
    }
    sceneId = next;
    render();
    scheduleSceneEvent(next);
  }

  for (const tab of tabs) {
    tab.addEventListener("pointerenter", () => select(tab.dataset.rexTab!));
    tab.addEventListener("focus", () => select(tab.dataset.rexTab!));
    tab.addEventListener("click", () => select(tab.dataset.rexTab!));
  }

  // Arrow keys stay on the tablist instead of moving the page.
  tablist.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") {
      return;
    }
    event.preventDefault();
    const index = tabs.findIndex((tab) => tab.dataset.rexTab === sceneId);
    const step = event.key === "ArrowRight" ? 1 : -1;
    tabs[(index + step + tabs.length) % tabs.length]!.focus();
  });

  appearanceSwitch.addEventListener("switch-change", (event) => {
    followTheme = false;
    appearance = (event as CustomEvent<boolean>).detail ? "dark" : "light";
    render();
  });
  onSiteThemeChange(() => {
    if (followTheme) {
      appearance = contrastingAppearance();
      render();
    }
  });

  render();

  new ResizeObserver(() => layoutCaptureAnnotations(root)).observe(surface);
}

function warmCaptures(): void {
  for (const scene of rexScenes) {
    for (const source of Object.values(scene.images)) {
      if (!source) {
        continue;
      }
      const preview = new Image();
      preview.sizes = previewSizes;
      preview.srcset = cloudinarySources(source);
      preview.src = cloudinaryImage(source, 1280);
      preview.decode().catch(() => {});
    }
  }
}

export function initRexCaptures(): void {
  for (const figure of document.querySelectorAll<HTMLElement>("[data-rex-figure]")) {
    initFigure(figure);
  }

  // Warm every capture once the first image is in, so a hover swap paints from cache.
  const firstImage = [...document.querySelectorAll<HTMLImageElement>("[data-rex-image]")].find(
    (image) => image.checkVisibility(),
  );
  if (firstImage?.complete && firstImage.naturalWidth > 0) {
    warmCaptures();
  } else {
    firstImage?.addEventListener("load", warmCaptures, { once: true });
    firstImage?.addEventListener("error", warmCaptures, { once: true });
  }
}
