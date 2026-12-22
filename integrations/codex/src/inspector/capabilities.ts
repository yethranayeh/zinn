import type { Capabilities } from "../../../../packages/cli/src/capabilities";
import type { Settings } from "../settings";
import type { createCliReader } from "../shared/cli";
import type { CliResult } from "../shared/cli";

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

import { MINIMUM_CLI_VERSION } from "../shared/cli";

export type InspectorCapabilities = Pick<
  Capabilities,
  "cli" | "manifestVersion" | "commands" | "views"
>;

const viewItem = z.object({
  role: z.string(),
  rank: z.number(),
  label: z.string().optional(),
});
const viewSection = z.object({
  id: z.string(),
  rank: z.number(),
  heading: z.string().optional(),
  short: z.string().optional(),
  onRequest: z.boolean().optional(),
  items: z.array(viewItem).optional(),
});
const claimMark = z.object({ glyph: z.string(), words: z.string() });
const viewsSchema = z.object({
  version: z.string(),
  taskDetail: z.object({ sections: z.array(viewSection) }),
  words: z.object({
    relations: z.record(
      z.string(),
      z.union([z.string(), z.object({ outgoing: z.string(), incoming: z.string() })]),
    ),
    priorities: z.record(z.string(), z.object({ word: z.string(), initial: z.string() })),
  }),
  glyphs: z.object({
    claimHolder: z.object({
      thisSession: claimMark,
      otherHolder: claimMark,
      unknownOwnership: claimMark,
    }),
  }),
});

export type TaskViews = z.infer<typeof viewsSchema>;
export type ViewSection = z.infer<typeof viewSection>;

export function readTaskViews(result: CliResult<InspectorCapabilities>): CliResult<TaskViews> {
  if (!result.ok) {
    return result;
  }
  const views = result.value?.views;
  if (views === undefined || views === null) {
    return {
      ok: false,
      error: `Update Zinn CLI to ${MINIMUM_CLI_VERSION} or newer with task views.`,
    };
  }
  const version = /^([0-9]+)\.[0-9]+$/.exec(views.version);
  if (version && version[1] !== "1") {
    return {
      ok: false,
      error: `Update the Zinn Codex plugin to read task views ${views.version}.`,
    };
  }
  const parsed = viewsSchema.safeParse(views);
  if (!version || !parsed.success) {
    return { ok: false, error: "Update Zinn CLI to a build that supplies valid task views." };
  }
  return { ok: true, value: parsed.data };
}

export function createCapabilitiesReader(
  settings: Pick<Settings, "dataDirectory">,
  reader: Pick<ReturnType<typeof createCliReader>, "run" | "version">,
) {
  let pending: Promise<CliResult<InspectorCapabilities>> | undefined;

  async function load(): Promise<CliResult<InspectorCapabilities>> {
    const version = await reader.version();
    if (!version.ok) {
      return version;
    }

    const cacheDirectory = join(settings.dataDirectory, "capabilities");
    const cache = join(cacheDirectory, `v1-${version.value}.json`);
    const release = !version.value.endsWith("-dev");
    if (release) {
      try {
        const stored = JSON.parse(await readFile(cache, "utf8")) as InspectorCapabilities;
        if (stored?.cli?.version === version.value) {
          return { ok: true, value: stored };
        }
      } catch {
        // A missing or unreadable cache can be regenerated.
      }
    }

    const result = await reader.run<InspectorCapabilities>(["capabilities"]);
    if (release && result.ok && result.value?.cli?.version === version.value) {
      const { cli, manifestVersion, views, commands } = result.value;
      const taskEdit = Array.isArray(commands)
        ? commands.filter(
            (command) => Array.isArray(command?.path) && command.path.join(" ") === "task edit",
          )
        : [];
      const temporary = join(cacheDirectory, `${randomUUID()}.tmp`);
      try {
        await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
        await writeFile(
          temporary,
          JSON.stringify({ cli, manifestVersion, views, commands: taskEdit }),
          { mode: 0o600 },
        );
        await rename(temporary, cache);
      } catch {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
    }
    return result;
  }

  return () => {
    pending ??= load().then((result) => {
      if (!result.ok) {
        pending = undefined;
      }
      return result;
    });
    return pending;
  };
}
