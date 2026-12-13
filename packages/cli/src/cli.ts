import { isHelpFlag } from "./entry-spellings.js";

/**
 * Runs one command line.
 * The entry point answers a lone version flag before loading this.
 */
export async function runCommandLine(args: Array<string>) {
  const { prepareOutput, finishRun, renderFailure } = await import("./lib.js");

  prepareOutput(args);

  try {
    const { createRouter } = await import("./routes/router.js");
    const { parsedRoutes } = await import("./routes/routes.js");
    const router = createRouter(parsedRoutes, async (command) => {
      if (command.effects.storage === "none") {
        return;
      }

      const { configureDatabase } = await import("@zinn-dev/core");
      const { getCliOpenPolicy } = await import("./database.js");
      configureDatabase(getCliOpenPolicy());
    });

    if (args.length === 0 || isHelpFlag(args[0]!)) {
      console.info(router.help);
      finishRun();
    } else {
      await router.route(args);
    }
  } catch (error) {
    renderFailure(error);
  }
}
