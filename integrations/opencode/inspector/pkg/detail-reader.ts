import type { DetailRead, Loaded } from "./types.ts";
import type { Views } from "./views-parse.ts";

import { parseTaskDetail } from "./detail-parse.ts";
import { errorText, zinnErrorCode, zinnErrorReason } from "./parse.ts";
import { resolveZinn, runZinn, ZinnRunError } from "./snapshot.ts";
import { parseViews } from "./views-parse.ts";

export type DetailRunner = (directory: string, argv: string[]) => Promise<Loaded<string>>;
export type DetailReaderOptions = { run?: DetailRunner };
export type DetailReader = { detail(directory: string, key: string): Promise<DetailRead> };

const runWithCli: DetailRunner = (directory, argv) =>
  runZinn(resolveZinn(), argv, directory).then(
    (value): Loaded<string> => ({ ok: true, value }),
    (error): Loaded<string> => {
      const stderr = error instanceof ZinnRunError ? error.stderr : "";
      return {
        ok: false,
        error: errorText(error),
        code: zinnErrorCode(stderr),
        reason: zinnErrorReason(stderr),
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

  const detail = async (directory: string, key: string): Promise<DetailRead> => {
    let views = viewsCache;
    if (views === undefined) {
      const capabilities = await run(directory, ["capabilities", "--json"]);
      if (!capabilities.ok) {
        return { kind: "error", error: capabilities.error, views: null, task: null };
      }
      const state = parseViews(capabilities.value);
      if (state.kind !== "ready") {
        return {
          kind: state.kind === "incompatible" ? "incompatible" : "error",
          error: state.error,
          views: null,
          task: null,
        };
      }
      views = state.views;
      viewsCache = views;
    }

    const result = await run(directory, ["task", "view", key, "--json"]);
    if (!result.ok) {
      const kind = result.code === "not_found" ? "missing" : "error";
      return { kind, error: result.error, views, task: null };
    }
    const parsed = parseTaskDetail(result.value);
    if (!parsed.ok) {
      return { kind: "error", error: parsed.error, views, task: null };
    }
    return { kind: "ready", error: "", views, task: parsed.value };
  };

  return { detail };
}
