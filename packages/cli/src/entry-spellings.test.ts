import { expect, test } from "bun:test";

import { mayBeDiscovery } from "./entry-spellings";
import { capabilitiesCommand } from "./routes/capabilities-router";
import { parsedRoutes } from "./routes/routes";

const isDiscovery = (run: unknown) => run === capabilitiesCommand.run;

test("ZINN-709: the entry recognizes the discovery command by its name and every alias", () => {
  const discovery = parsedRoutes.filter((route) => isDiscovery(route.run));
  expect(discovery.map((route) => route.command)).toEqual(["capabilities"]);

  for (const route of discovery) {
    for (const path of [route.command.split(" "), ...route.aliases]) {
      expect(mayBeDiscovery(path), path.join(" ")).toBe(true);
      expect(mayBeDiscovery(["--json", ...path]), path.join(" ")).toBe(true);
    }
  }
});

test("ZINN-709: the entry keeps the compile cache for every other command", () => {
  for (const route of parsedRoutes.filter((route) => !isDiscovery(route.run))) {
    for (const path of [route.command.split(" "), ...route.aliases]) {
      expect(mayBeDiscovery(path), path.join(" ")).toBe(false);
    }
  }
});
