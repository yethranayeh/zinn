// @ts-check

import { satteri } from "@astrojs/markdown-satteri";
import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { existsSync, readdirSync } from "node:fs";

import { commandBlocks } from "./src/markdown/command-blocks.mjs";

const prototypesDir = new URL("./src/prototypes/", import.meta.url);

// Serves pages in src/prototypes/ at /prototypes/<name>/ in dev only. They live outside src/pages/, so builds never include them.
const devPrototypes = {
  name: "dev-prototypes",
  hooks: {
    /** @param {import("astro").HookParameters<"astro:config:setup">} options */
    "astro:config:setup": ({ command, injectRoute }) => {
      if (command !== "dev" || !existsSync(prototypesDir)) {
        return;
      }
      for (const file of readdirSync(prototypesDir).filter((name) => name.endsWith(".astro"))) {
        injectRoute({
          pattern: `/prototypes/${file.slice(0, -".astro".length)}`,
          entrypoint: new URL(file, prototypesDir),
        });
      }
    },
  },
};

const asTyped = { smartPunctuation: false };

export default defineConfig({
  site: "https://zinn.sh",
  output: "static",
  devToolbar: { enabled: false },
  // Fetch a same-origin page after a short hover. BaseLayout's static speculation rules prerender it in Chromium.
  prefetch: { prefetchAll: true, defaultStrategy: "hover" },
  integrations: [
    sitemap({ filter: (page) => !page.endsWith(".md") }),
    mdx({ processor: satteri({ hastPlugins: [commandBlocks], features: asTyped }) }),
    devPrototypes,
  ],
  markdown: { syntaxHighlight: false, processor: satteri({ features: asTyped }) },
  vite: { plugins: [tailwindcss()] },
});
