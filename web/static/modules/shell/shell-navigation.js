import { requestJSON } from "../shared/http.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { SciStationNav } from "./workspace-nav.js";
import { researchWorkspace } from "./research-workspace.js";
import { initializeSidebarPeek } from "./sidebar-peek.js";

export let SciShellLayout;

export function initializeShellLayout() {
  const {text} = SciStationI18n;
  const url="/api/research/interface/layout";
  let state=null, writes=Promise.resolve();
  const narrow=matchMedia("(max-width:999px)");
  function request(path, method = "GET", body, signal) {
    return requestJSON(path, {
      method, body, signal,
      fallbackMessage: text("本机服务未能完成操作", "Local service request failed"),
    });
  }
  function updated(value) {
    state=value;
    SciStationNav.update();
    researchWorkspace?.updateNav();
    window.dispatchEvent(new Event("sci:shell-layout"));
  }
  const ready=request(url).then(updated).catch(error=>{document.getElementById("rail-status").textContent=error.message;});
  function save(patch) {
    const operation=writes.then(()=>request(url,"PATCH",patch)).then(updated);
    writes=operation.catch(error=>{
      document.getElementById("rail-status").textContent=error.message;
      researchWorkspace?.toast(error.message);
    });
    return operation;
  }
  function ordered(items,pins,key) {
    const rank=item=>{const i=pins.indexOf(key(item));return i===-1 ? pins.length:i;};
    return items.slice().sort((a,b)=>rank(a)-rank(b));
  }
  function reorder(ids,from,before) {
    const result=ids.filter(id=>id!==from);
    if(!ids.includes(from) || from===before)return ids;
    const at=result.indexOf(before);
    result.splice(at===-1?result.length:at,0,from);
    return result;
  }
  function decorateTabs(container, order) {
    const movable=order.filter(id=>id!=="overview");
    for(const link of container.querySelectorAll("a")) {
      const id=link.dataset.tabKey;
      if(!movable.includes(id))continue;
      link.draggable=true;
      link.title=(link.getAttribute("aria-label") || link.textContent.trim())+" · "+text("拖动排序，或按 Option + 上下方向键","Drag to reorder, or use Alt + Up / Down");
      link.ondragstart=e=>{e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/x-sci-tabs",id);};
      link.ondragover=e=>{if(e.dataTransfer.types.includes("text/x-sci-tabs"))e.preventDefault();};
      const commit=ids=>{
        // A module hidden in this project keeps its place when changing the
        // common workspace order.
        const prior=state.tabOrder || [];
        const slots=[...prior,...movable.filter(id=>!prior.includes(id))];
        let index=0;
        save({tabOrder:slots.map(id=>movable.includes(id)?ids[index++]:id)}).then(()=>{
          const live=document.getElementById(container.id) || container;
          if(live.dataset.moduleProject!==container.dataset.moduleProject)return;
          const restored=Array.from(live.querySelectorAll("a")).find(a=>a.dataset.tabKey===id);
          if(restored) {const menu=restored.closest("details");if(menu)menu.open=true;restored.focus();}
        }).catch(()=>{});
      };
      link.ondrop=e=>{
        const from=e.dataTransfer.getData("text/x-sci-tabs");
        if(!movable.includes(from))return;
        e.preventDefault();commit(reorder(movable,from,id));
      };
      link.onkeydown=e=>{
        if(!e.altKey || !["ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(e.key))return;
        const at=movable.indexOf(id),dest=at+(["ArrowDown","ArrowRight"].includes(e.key)?1:-1);
        if(dest<0 || dest>=movable.length)return;
        e.preventDefault();
        const next=movable.slice();next.splice(at,1);next.splice(dest,0,id);commit(next);
      };
    }
  }
  const primary = document.getElementById("workspace-sidebar");
  const primaryToggle = document.getElementById("btn-sidebar-collapse");
  const compactToggle = document.getElementById("workspace-nav-toggle");
  const context = document.getElementById("workspace-context");
  const mainMode = document.getElementById("sidebar-main-mode");
  const drawer = document.getElementById("sidebar-hover-drawer");
  const drawerScroll = document.getElementById("sidebar-hover-scroll");
  const sessions = document.getElementById("workspace-session-sidebar");
  const sessionToggle = document.getElementById("workspace-session-toggle");
  const scrim = document.getElementById("workspace-nav-scrim");
  const hoverToggle = document.getElementById("setting-hover-peek");
  const hoverStatus = document.getElementById("setting-hover-peek-status");
  let projectDrawerOpen = false;
  let settingsMode = SciStationNav.isSettings(new URL(location.href));
  let settingsExpanded = true, treeOverride, treeWrite, sessionOverride, sessionWrite, hoverWrite;

  function setExpanded(panel, toggle, expanded) {
    panel.hidden = !expanded;
    panel.inert = !expanded;
    toggle.setAttribute("aria-expanded", String(expanded));
  }
  function canPeek() {
    return Boolean(state && state.hoverPeekEnabled !== false && !settingsMode && !narrow.matches &&
      (treeOverride ?? state.treeExpanded) === false);
  }
  function showPeek(expanded, restoreFocus = false) {
    const focused = document.activeElement;
    const restore = restoreFocus && drawer.contains(focused);
    const section = restore && focused.closest("[data-section]")?.dataset.section;
    (expanded ? drawerScroll : mainMode).append(context);
    drawer.hidden = drawer.inert = !expanded;
    primaryToggle.setAttribute("aria-expanded", String(expanded || !document.body.classList.contains("workspace-nav-collapsed")));
    if (restore) {
      const target = section && primary.querySelector('[data-section="' + section + '"]');
      (target || primaryToggle).focus({preventScroll:true});
    }
  }
  const peek = initializeSidebarPeek(primary, drawer, {canOpen: canPeek, setOpen: showPeek});

  function updateNavigation() {
    const url = new URL(location.href);
    const settings = SciStationNav.isSettings(url);
    const modeChanged = settings !== settingsMode;
    if (modeChanged) {
      projectDrawerOpen = false;
      settingsExpanded = true;
      settingsMode = settings;
    }
    const compact = narrow.matches;
    const sessionsAvailable = Boolean(sessions && !settings && SciStationNav.aiAvailable(url.searchParams.get("project")));
    const sessionsOpen = sessionsAvailable && (sessionOverride ?? state?.sessionSidebar === true);
    const treeOpen = compact ? projectDrawerOpen && !sessionsOpen :
      settings ? settingsExpanded : (treeOverride ?? state?.treeExpanded) !== false;
    const focused = document.activeElement;
    document.body.classList.toggle("workspace-nav-compact", compact);
    document.body.classList.toggle("workspace-nav-collapsed", !compact && !treeOpen);
    document.body.classList.toggle("workspace-nav-open", compact && treeOpen);
    document.body.classList.toggle("workspace-session-expanded", sessionsOpen);
    if (!canPeek()) peek.close(true);
    primary.hidden = primary.inert = compact && !treeOpen;
    primaryToggle.setAttribute("aria-expanded", String(treeOpen || !drawer.hidden));
    compactToggle.hidden = !compact || treeOpen;
    compactToggle.setAttribute("aria-expanded", String(treeOpen));
    if (sessions) {
      sessionToggle.hidden = !sessionsAvailable;
      setExpanded(sessions, sessionToggle, sessionsOpen);
      if (!sessionsOpen && sessions.contains(focused)) (sessionsAvailable ? sessionToggle : (compact ? compactToggle : primaryToggle)).focus();
    }
    scrim.hidden = !compact || !(treeOpen || sessionsOpen);
    if (hoverToggle) {
      hoverToggle.disabled = !state || Boolean(hoverWrite);
      if (!hoverWrite) hoverToggle.checked = state?.hoverPeekEnabled !== false;
    }
    if (modeChanged) {
      const target = settings && treeOpen ? document.getElementById("workspace-settings-back") :
        treeOpen ? document.querySelector("[data-workspace-settings] a") : compact ? compactToggle : primaryToggle;
      target?.focus({preventScroll:true});
    }
  }
  function dismissProjectNav(restoreFocus = false) {
    peek.close(restoreFocus);
    if (!narrow.matches || !projectDrawerOpen) return;
    projectDrawerOpen = false;
    updateNavigation();
    if (restoreFocus) compactToggle.focus();
  }
  function setTreeExpanded(expanded) {
    treeOverride = expanded;
    updateNavigation();
    const write = ready.then(() => save({treeExpanded:expanded})).catch(() => {});
    treeWrite = write;
    void write.then(() => {
      if (treeWrite !== write) return;
      treeOverride = undefined;
      updateNavigation();
    });
  }
  function setSessionOpen(expanded, restoreFocus) {
    sessionOverride = expanded;
    if (expanded) projectDrawerOpen = false;
    updateNavigation();
    if (expanded) {
      const selected = sessions.querySelector('[aria-current="true"],[aria-current="page"]');
      (selected || sessions.querySelector("#lab-new-thread,#new-session"))?.focus();
    } else if (restoreFocus) sessionToggle.focus();
    // Keep both modes on the same, existing layout preference. The optimistic
    // value stays in effect until the latest write completes.
    const write = ready.then(() => save({sessionSidebar:expanded})).catch(() => {});
    sessionWrite = write;
    void write.then(() => {
      if (sessionWrite !== write) return;
      sessionWrite = undefined;
      sessionOverride = undefined;
      updateNavigation();
    });
  }
  const flushSessionSidebar = () => sessionWrite;
  function dismissSessionNav(restoreFocus = false, compactOnly = false) {
    if (sessions && !sessions.hidden && (!compactOnly || narrow.matches)) {
      setSessionOpen(false, restoreFocus);
    }
  }
  function toggleProjectNav() {
    if (narrow.matches) {
      if (projectDrawerOpen) { dismissProjectNav(true); return; }
      projectDrawerOpen = true;
      if (sessions && !sessions.hidden) dismissSessionNav();
      else updateNavigation();
      const selected = settingsMode ? primary.querySelector('[aria-selected="true"]') :
        primary.querySelector('[data-project][aria-current]') || primary.querySelector('[aria-current]');
      (selected || primaryToggle).focus();
    } else if (settingsMode) {
      settingsExpanded = !settingsExpanded;
      updateNavigation();
      if (!settingsExpanded) primaryToggle.focus();
    } else if (state) {
      const expanded = (treeOverride ?? state.treeExpanded) === false;
      const focusInContext = context.contains(document.activeElement);
      setTreeExpanded(expanded);
      if (focusInContext) primaryToggle.focus();
    }
  }
  function activeDrawer() {
    if (!narrow.matches) return null;
    if (sessions && !sessions.hidden) return sessions;
    return primary.hidden ? null : primary;
  }
  function dismissDrawer(restoreFocus) {
    if (activeDrawer() === sessions && sessions) dismissSessionNav(restoreFocus);
    else dismissProjectNav(restoreFocus);
  }
  function insideDrawer(target, drawer) {
    return drawer.contains(target) || target.closest(
      ".workspace-bar,#workspace-nav-scrim,#project-row-menu,#history-menu,dialog"
    );
  }
  primaryToggle.onclick = toggleProjectNav;
  compactToggle.onclick = toggleProjectNav;
  document.getElementById("btn-pin-expand-sidebar").onclick = () => {
    setTreeExpanded(true);
    primaryToggle.focus();
  };
  const projectsToggle = document.getElementById("btn-toggle-my-projects");
  const projects = document.getElementById("projectnav");
  projectsToggle.onclick = () => setExpanded(projects, projectsToggle, projects.hidden);
  if (hoverToggle) {
    hoverToggle.onchange = () => {
      const value = hoverToggle.checked;
      hoverStatus.textContent = "";
      hoverToggle.disabled = true;
      hoverWrite = save({hoverPeekEnabled: value})
        .then(() => { hoverStatus.textContent = text("已保存", "Saved"); })
        .catch(error => { hoverStatus.textContent = error.message; })
        .finally(() => {
          hoverWrite = undefined;
          updateNavigation();
        });
    };
  }
  window.addEventListener("scistation:command", event => {
    if (event.detail === "toggleSidebar") {
      event.preventDefault();
      toggleProjectNav();
    }
  });
  if (sessions) {
    sessionToggle.onclick = () => setSessionOpen(sessions.hidden, true);
    document.getElementById("workspace-session-close").onclick = () => dismissSessionNav(true);
  }
  scrim.onclick = () => dismissDrawer(true);
  window.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.key !== "Escape" || event.isComposing ||
        event.target.closest?.("select") || document.querySelector("dialog[open], [popover]:popover-open")) return;
    const panel = !drawer.hidden ? drawer : activeDrawer() || (sessions && !sessions.hidden ? sessions : null);
    if (!panel) return;
    event.preventDefault();
    const disclosure = event.target.closest?.("details[open]");
    if (disclosure && panel.contains(disclosure)) {
      disclosure.open = false;
      disclosure.querySelector("summary")?.focus();
    } else if (panel === drawer) peek.close(true);
    else if (panel === sessions) dismissSessionNav(true);
    else dismissProjectNav(true);
  });
  document.addEventListener("click", event => {
    if (!drawer.hidden && !drawer.contains(event.target) && !primary.contains(event.target) &&
        !event.target.closest("#project-row-menu,dialog")) peek.close(true);
    const active = activeDrawer();
    if (!active) return;
    if (event.target.closest("#presets button,[data-settings-page]")) {
      dismissDrawer(true);
    } else if (!insideDrawer(event.target, active)) dismissDrawer(false);
  });
  document.addEventListener("focusin", event => {
    const drawer = activeDrawer();
    if (drawer && !insideDrawer(event.target, drawer)) dismissDrawer(false);
  });
  narrow.addEventListener("change", () => {
    const focused = document.activeElement;
    projectDrawerOpen = false;
    updateNavigation();
    if (primary.hidden && (primary.contains(focused) || drawer.contains(focused))) compactToggle.focus();
    else if (compactToggle.hidden && focused === compactToggle) primaryToggle.focus();
  });
  updateNavigation();
  function navigate(destination, {from} = {}) {
    if (from && SciStationNav?.commitURL) SciStationNav.commitURL(from, "replace");
    location.assign(destination);
  }
  SciShellLayout={request,ready,save,navigate,ordered,decorateTabs,updateNavigation,dismissPeek:peek.close,dismissProjectNav,dismissSessionNav,flushSessionSidebar,get state(){return state;}};
  for(const q of [narrow,matchMedia("(min-width:1400px)"),matchMedia("(min-width:760px)")])q.addEventListener("change",()=>researchWorkspace?.updateNav());
  return SciShellLayout;
}
