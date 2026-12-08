const enterDelay = 150;
const exitDelay = 200;

// The pointer may head diagonally toward any point on the drawer's near edge.
export function withinPointerCorridor(anchor, point, edge) {
  if (!anchor || edge.left <= anchor.x || point.x < anchor.x || point.x > edge.left) return false;
  const fraction = (point.x - anchor.x) / (edge.left - anchor.x);
  const top = anchor.y + (edge.top - anchor.y) * fraction;
  const bottom = anchor.y + (edge.bottom - anchor.y) * fraction;
  return point.y >= top && point.y <= bottom;
}

export function initializeSidebarPeek(rail, drawer, {canOpen, setOpen}) {
  let enterTimer, exitTimer;
  let overRail = false, overDrawer = false, opened = false;
  let anchor, lastX;

  function close(restoreFocus = false) {
    clearTimeout(enterTimer);
    clearTimeout(exitTimer);
    anchor = undefined;
    overDrawer = false;
    if (opened) {
      opened = false;
      setOpen(false, restoreFocus);
    }
  }
  function protectedByFocus() {
    return drawer.contains(document.activeElement) ||
      Boolean(document.querySelector("#project-row-menu:popover-open, dialog[open]"));
  }
  function scheduleExit() {
    clearTimeout(exitTimer);
    if (!opened || overRail || overDrawer || protectedByFocus()) return;
    exitTimer = setTimeout(close, exitDelay);
  }

  rail.addEventListener("pointerenter", event => {
    if (event.pointerType === "touch" || event.buttons !== 0 || !canOpen()) return;
    overRail = true;
    clearTimeout(exitTimer);
    clearTimeout(enterTimer);
    if (!opened) {
      enterTimer = setTimeout(() => {
        if (!overRail || !canOpen()) return;
        opened = true;
        setOpen(true);
      }, enterDelay);
    }
  });
  rail.addEventListener("pointerleave", event => {
    overRail = false;
    clearTimeout(enterTimer);
    if (opened) {
      lastX = event.clientX;
      anchor = {x: lastX, y: event.clientY};
      scheduleExit();
    }
  });
  drawer.addEventListener("pointerenter", () => {
    overDrawer = true;
    anchor = undefined;
    clearTimeout(exitTimer);
  });
  drawer.addEventListener("pointerleave", () => {
    overDrawer = false;
    scheduleExit();
  });
  window.addEventListener("pointermove", event => {
    if (!opened || !anchor || overRail || overDrawer || event.buttons !== 0) return;
    const point = {x: event.clientX, y: event.clientY};
    if (point.x > lastX && withinPointerCorridor(anchor, point, drawer.getBoundingClientRect())) scheduleExit();
    lastX = point.x;
  });
  // Reconsider the exit after focus leaves the drawer or its detached project menu.
  document.addEventListener("focusin", () => {
    if (opened) scheduleExit();
  });
  document.getElementById("project-row-menu").addEventListener("toggle", scheduleExit);
  return {close};
}
