/** Shows the chosen flow, and the chosen step in the inspector. Choosing a step again clears it. */
export function mountFlow(root: HTMLElement) {
  const tabs = [...root.querySelectorAll<HTMLButtonElement>("[data-flow]")];
  const steps = [...root.querySelectorAll<HTMLButtonElement>("[data-flow-step]")];
  const states = [...root.querySelectorAll<HTMLElement>("[data-flow-state]")];
  const summaries = [...root.querySelectorAll<HTMLElement>("[data-flow-summary]")];
  const panels = [...root.querySelectorAll<HTMLElement>("[data-flow-panel]")];
  const inspector = root.querySelector<HTMLElement>("#perf-inspector")!;
  const back = root.querySelector<HTMLButtonElement>("[data-inspector-back]")!;

  /** Both flows share step ids, so the hidden flow stays on the same step. */
  function selectStep(id: string | null) {
    for (const step of steps) {
      step.setAttribute("aria-pressed", String(step.dataset.flowStep === id));
    }
    for (const summary of summaries) {
      summary.hidden = id !== null;
    }
    for (const panel of panels) {
      panel.hidden = panel.dataset.flowPanel !== id;
    }
    back.hidden = id === null;
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      for (const other of tabs) {
        other.setAttribute("aria-pressed", String(other === tab));
      }
      for (const state of states) {
        state.hidden = state.dataset.flowState !== tab.dataset.flow;
      }
    });
  }

  for (const step of steps) {
    step.addEventListener("click", () => {
      const wasSelected = step.getAttribute("aria-pressed") === "true";
      selectStep(wasSelected ? null : step.dataset.flowStep!);
      inspector.scrollIntoView({ block: "nearest" });
    });
  }

  back.addEventListener("click", () => {
    const selected = steps.find(
      (step) => step.getAttribute("aria-pressed") === "true" && step.offsetParent !== null,
    );
    selectStep(null);
    selected?.focus({ preventScroll: true });
  });
}
