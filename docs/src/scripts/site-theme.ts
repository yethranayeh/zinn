export type SiteAppearance = "dark" | "light";

/** The site theme: dark when the html element carries data-theme="dark" controlled from the footer */
export function siteAppearance(): SiteAppearance {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function onSiteThemeChange(callback: (appearance: SiteAppearance) => void): void {
  new MutationObserver(() => callback(siteAppearance())).observe(document.documentElement, {
    attributeFilter: ["data-theme"],
  });
}
