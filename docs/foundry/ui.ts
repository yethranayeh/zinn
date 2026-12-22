type Component = { folder: string; name: string; source: string };

// One entry per folder, from the file named like the folder. Globbed paths start with `prefix`
function componentsIn(files: Array<string>, prefix: string, sourceRoot: string): Array<Component> {
  return files.flatMap((file) => {
    const [, folder, name] = file.slice(prefix.length).match(/^([^/]+)\/([^/]+)\.astro$/)!;
    if (name.toLowerCase() !== folder.replaceAll("-", "")) {
      return [];
    }
    return [{ folder, name, source: `${sourceRoot}/${folder}/${name}.astro` }];
  });
}

export const uiComponents = componentsIn(
  Object.keys(import.meta.glob("../src/components/ui/*/*.astro")),
  "../src/components/ui/",
  "docs/src/components/ui",
);

// One entry per page in a folder of foundry/pages, named after its file
function pagesIn(files: Array<string>) {
  return files.map((file) => {
    const path = file.slice("./pages".length, -".astro".length);
    const slug = path.slice(path.lastIndexOf("/") + 1);
    const name = slug.charAt(0).toUpperCase() + slug.slice(1).replaceAll("-", " ");
    return { href: `${path}/`, name };
  });
}

export const detailPages = pagesIn(Object.keys(import.meta.glob("./pages/details/*.astro")));
export const soundPages = pagesIn(Object.keys(import.meta.glob("./pages/sound/*.astro")));

// Foundry-owned components that zinn.sh does not use.
export const proposedComponents = componentsIn(
  Object.keys(import.meta.glob("./proposed/*/*.astro")),
  "./proposed/",
  "docs/foundry/proposed",
);
