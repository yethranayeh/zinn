import type { ClaimedTaskWrite } from "./presentation/task-presentation.js";
import type { OthersClaim } from "@zinn-dev/core";

import { getProcessSettings, resolveClaimedTasksHint } from "@zinn-dev/core";

import { diagnostic } from "./lib.js";
import { formatClaimedTaskWrite } from "./presentation/task-presentation.js";

/** Unless turned off in settings, points out a write to tasks that someone else claimed, one line per claim */
export function noteClaimedTasks(
  write: ClaimedTaskWrite,
  claims: ReadonlyArray<OthersClaim | undefined>,
) {
  if (!resolveClaimedTasksHint(getProcessSettings())) {
    return;
  }

  const readAt = Date.now();
  for (const claim of claims) {
    if (claim !== undefined) {
      diagnostic(formatClaimedTaskWrite(write, claim, readAt));
    }
  }
}
