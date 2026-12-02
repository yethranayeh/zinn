export type SiteAppearance = "dark" | "light";

/** The site theme: dark when the html element carries data-theme="dark" controlled from the footer */
export function siteAppearance(): SiteAppearance {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

/** Screenshots contrast with the page: dark captures on the light theme, light captures on the dark theme */
export function contrastingAppearance(): SiteAppearance {
  return siteAppearance() === "dark" ? "light" : "dark";
}

export function onSiteThemeChange(callback: (appearance: SiteAppearance) => void): void {
  new MutationObserver(() => callback(siteAppearance())).observe(document.documentElement, {
    attributeFilter: ["data-theme"],
  });
}
