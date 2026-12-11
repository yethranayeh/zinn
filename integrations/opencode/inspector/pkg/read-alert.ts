export type ReadOutcome = { kind: "ok" } | { kind: "failed"; reason: string } | { kind: "skipped" };

// Short, so a slow session never stacks toasts.
export const READ_ALERT_DURATION_MS = 5_000;

export function createReadAlert(): { observe(outcome: ReadOutcome): string | undefined } {
  let alerted = false;

  return {
    observe(outcome) {
      if (outcome.kind === "ok") {
        alerted = false;
        return undefined;
      }
      if (outcome.kind === "skipped" || alerted) {
        return undefined;
      }
      alerted = true;
      return outcome.reason;
    },
  };
}
