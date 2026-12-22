import type { DetailRead, Loaded, ViewsRead } from "./types.ts";
import type { Views } from "./views-parse.ts";

import { parseTaskDetail } from "./detail-parse.ts";
import {
  errorText,
  zinnErrorChangedFields,
  zinnErrorCode,
  zinnErrorReason,
  zinnErrorMessage,
} from "./parse.ts";
import { resolveZinn, runZinn, ZinnRunError } from "./snapshot.ts";
import { parseViews } from "./views-parse.ts";

export type DetailRunner = (directory: string, argv: Array<string>) => Promise<Loaded<string>>;
export type DetailReaderOptions = { run?: DetailRunner };
export type DetailReader = {
  detail(directory: string, key: string): Promise<DetailRead>;
  views(directory: string): Promise<ViewsRead>;
};

/** The description alone, before a task detail is joined to it. */
type LoadedViews =
  | { kind: "ready"; views: Views }
  | { kind: "incompatible" | "error"; error: string };

export const runWithCli: DetailRunner = (directory, argv) =>
  runZinn(resolveZinn(), argv, directory).then(
    (value): Loaded<string> => ({ ok: true, value }),
    (error): Loaded<string> => {
      const stderr = error instanceof ZinnRunError ? error.stderr : "";
      return {
        ok: false,
        error: zinnErrorMessage(stderr) ?? errorText(error),
        code: zinnErrorCode(stderr),
        reason: zinnErrorReason(stderr),
        changedFields: zinnErrorChangedFields(stderr),
      };
    },
  );

/**
 * Reads the CLI's description and the task detail it documents for one directory. A ready read
 * of the description is kept for this reader, so a later open makes one CLI call.
 */
export function createDetailReader(options: DetailReaderOptions = {}): DetailReader {
  const run = options.run ?? runWithCli;
  let viewsCache: Views | undefined;

  const loaded = async (directory: string): Promise<LoadedViews> => {
    if (viewsCache !== undefined) {
      return { kind: "ready", views: viewsCache };
    }
    const capabilities = await run(directory, ["capabilities", "--json"]);
    if (!capabilities.ok) {
      return { kind: "error", error: capabilities.error };
    }
    const state = parseViews(capabilities.value);
    if (state.kind !== "ready") {
      return { kind: state.kind, error: state.error };
    }
    viewsCache = state.views;
    return { kind: "ready", views: state.views };
  };

  const detail = async (directory: string, key: string): Promise<DetailRead> => {
    const description = await loaded(directory);
    if (description.kind !== "ready") {
      return { kind: description.kind, error: description.error, views: null, task: null };
    }

    const result = await run(directory, ["task", "view", key, "--json"]);
    if (!result.ok) {
      const kind = result.code === "not_found" ? "missing" : "error";
      return { kind, error: result.error, views: description.views, task: null };
    }
    const parsed = parseTaskDetail(result.value);
    if (!parsed.ok) {
      return { kind: "error", error: parsed.error, views: description.views, task: null };
    }
    return { kind: "ready", error: "", views: description.views, task: parsed.value };
  };

  const views = async (directory: string): Promise<ViewsRead> => {
    const description = await loaded(directory);
    if (description.kind !== "ready") {
      return { kind: description.kind, error: description.error, views: null };
    }
    return { kind: "ready", error: "", views: description.views };
  };

  return { detail, views };
}
