import type { ViewsState } from "./views-parse.ts";

import { runZinn } from "./data.ts";
import { parseViews } from "./views-parse.ts";

export * from "./views-parse.ts";

let viewsCache: Promise<ViewsState> | undefined;
/**
 * Reads the description on the first task detail the person opens and keeps it for this process.
 * An unreadable or incompatible result is not kept, so the next opening reads again.
 */
export function loadViews(): Promise<ViewsState> {
  if (viewsCache === undefined) {
    const pending = runZinn(["capabilities", "--json"]).then((result): ViewsState => {
      if (!result.ok) {
        return { kind: "error", error: result.error };
      }
      return parseViews(result.value);
    });
    viewsCache = pending;
    void pending.then((state) => {
      if (state.kind !== "ready" && viewsCache === pending) {
        viewsCache = undefined;
      }
    });
  }
  return viewsCache;
}
