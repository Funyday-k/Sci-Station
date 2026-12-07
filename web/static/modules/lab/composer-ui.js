export function mountComposerPopovers(composer) {
  const panels = new Map([...composer.querySelectorAll("[popovertarget]:not([popovertargetaction])")].map(trigger => [
    trigger.getAttribute("popovertarget"), trigger,
  ]));

  function place(panel, trigger) {
    const {left, top} = trigger.getBoundingClientRect();
    panel.style.setProperty("--lab-anchor-left", left + "px");
    panel.style.setProperty("--lab-anchor-top", top + "px");
  }

  for (const [id, trigger] of panels) {
    const panel = document.getElementById(id);
    panel.addEventListener("beforetoggle", event => {
      if (event.newState === "open") place(panel, trigger);
    });
    panel.addEventListener("toggle", () => {
      const open = panel.matches(":popover-open");
      trigger.setAttribute("aria-expanded", String(open));
      if (open) place(panel, trigger);
    });
  }

  function reposition() {
    for (const [id, trigger] of panels) {
      const panel = document.getElementById(id);
      if (panel.matches(":popover-open")) place(panel, trigger);
    }
  }

  window.addEventListener("resize", reposition);
  const observer = new ResizeObserver(reposition);
  observer.observe(document.getElementById("lab-workspace"));
  observer.observe(composer.closest(".lab-composer-dock"));

  return {
    close(panel, restoreFocus = true) {
      panel.hidePopover();
      if (restoreFocus) panels.get(panel.id)?.focus({preventScroll: true});
    },
  };
}

export function modelSendState({catalogState, models, model, ready, busy}) {
  const empty = catalogState === "ready" && models.length === 0;
  return {empty, disabled: !ready || busy || !models.some(entry => entry.id === model)};
}
