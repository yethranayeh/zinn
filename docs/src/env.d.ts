declare namespace App {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Extend Astro's Locals interface.
  interface Locals {
    /** Set by BaseLayout to the page name. */
    pageTitle?: string;
  }
}
