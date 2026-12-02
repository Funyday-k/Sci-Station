"use strict";
(() => {
  const text=(zh,en)=>window.SciStationI18n?.text(zh,en) ?? zh;
  const url="/api/research/interface/layout";
  let state=null, writes=Promise.resolve();
  const narrow=matchMedia("(max-width:999px)");
  const narrowAI=matchMedia("(max-width:780px)");
  const assets=new Map();
  function loadAsset(path, before) {
    if(assets.has(path))return assets.get(path);
    const stylesheet=path.endsWith(".css");
    const element=document.createElement(stylesheet ? "link" : "script");
    if(stylesheet){element.rel="stylesheet";element.href=path;}
    else {if(before)element.async=false;element.src=path;}
    const ready=new Promise((resolve,reject)=>{
      element.onload=resolve;
      element.onerror=()=>{
        assets.delete(path);
        element.remove();
        reject(Error(text("无法加载界面资源，请重试。","Could not load an interface resource. Please try again.")));
      };
      if(before)document.head.insertBefore(element,before);
      else document.head.append(element);
    });
    assets.set(path,ready);
    return ready;
  }
  function loadViewAssets(name) {
    const loads = [];
    for (const marker of document.querySelectorAll(`template[data-view-assets="${name}"]`)) {
      for (const asset of marker.content.children) {
        loads.push(loadAsset(asset.getAttribute("href") || asset.getAttribute("src"), marker));
      }
    }
    return Promise.all(loads);
  }
  async function request(path,method="GET",body) {
    const options={method,cache:"no-store",headers:{Accept:"application/json"}};
    if(body!==undefined){options.headers["Content-Type"]="application/json";options.headers["X-Roundtable"]="1";options.body=JSON.stringify(body);}
    const response=await fetch(path,options);
    if(response.status===204)return null;
    const result=await response.json();
    if(!response.ok){const error=Error(result.error?.message || result.error || text("本机服务未能完成操作","Local service request failed"));error.status=response.status;error.code=result.code;throw error;}
    return result;
  }
  function updated(value) {
    state=value;
    window.SciStationNav.update();
    window.SciResearch?.updateNav();
    window.dispatchEvent(new Event("sci:shell-layout"));
  }
  const ready=request(url).then(updated).catch(error=>{document.getElementById("rail-status").textContent=error.message;});
  function save(patch) {
    const operation=writes.then(()=>request(url,"PATCH",patch)).then(updated);
    writes=operation.catch(error=>{
      document.getElementById("rail-status").textContent=error.message;
      window.SciResearch?.toast(error.message);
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
  function decorateStrip(container, order, kind, key) {
    const movable=order.filter(id=>kind==="tabs"?id!=="overview":id!=="settings");
    for(const link of container.querySelectorAll("a")) {
      const id=link.dataset[key];
      if(!movable.includes(id))continue;
      link.draggable=true;
      link.title=(link.getAttribute("aria-label") || link.textContent.trim())+" · "+text("拖动排序，或按 Option + 上下方向键","Drag to reorder, or use Alt + Up / Down");
      link.ondragstart=e=>{e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/x-sci-"+kind,id);};
      link.ondragover=e=>{if(e.dataTransfer.types.includes("text/x-sci-"+kind))e.preventDefault();};
      const commit=ids=>{
        const field=kind==="tabs"?"tabOrder":"topOrder";
        // A module hidden in this project keeps its place when changing the
        // common workspace order.
        const prior=state[field] || [];
        const slots=[...prior,...movable.filter(id=>!prior.includes(id))];
        let index=0;
        save({[field]:slots.map(id=>movable.includes(id)?ids[index++]:id)}).then(()=>{
          const live=document.getElementById(container.id) || container;
          if(live.dataset.moduleProject!==container.dataset.moduleProject)return;
          const restored=Array.from(live.querySelectorAll("a")).find(a=>a.dataset[key]===id);
          if(restored) {const menu=restored.closest("details");if(menu)menu.open=true;restored.focus();}
        }).catch(()=>{});
      };
      link.ondrop=e=>{
        const from=e.dataTransfer.getData("text/x-sci-"+kind);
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
  function top(links) {
    if(!state)return links;
    return [...ordered(links.filter(link=>link.key!=="settings"),state.topOrder,link=>link.key),...links.filter(link=>link.key==="settings")];
  }
  function decorateTop(nav) {
    if(state)decorateStrip(nav,Array.from(nav.querySelectorAll("a"),a=>a.dataset.section),"top","section");
  }
  const primary = document.getElementById("workspace-sidebar");
  const primaryToggle = document.getElementById("workspace-nav-toggle");
  const sessions = document.getElementById("workspace-session-sidebar");
  const sessionToggle = document.getElementById("workspace-session-toggle");
  const scrim = document.getElementById("workspace-nav-scrim");
  const sidebarBreakpoint = sessions ? narrowAI : narrow;
  let projectDrawerOpen = false;
  let settingsMode = document.body.dataset.workspaceSurface === "settings";
  let settingsExpanded = true, sessionOverride, sessionWrite;

  function setExpanded(panel, toggle, expanded) {
    panel.hidden = !expanded;
    panel.inert = !expanded;
    toggle.setAttribute("aria-expanded", String(expanded));
  }
  function placeSessionToggle(treeOpen) {
    const slot = treeOpen && primary.querySelector("[data-workspace-ai-entry]");
    if (slot) {
      if (sessionToggle.parentElement !== slot) slot.append(sessionToggle);
    } else if (sessionToggle.previousElementSibling !== primaryToggle) {
      primaryToggle.after(sessionToggle);
    }
  }
  function updateNavigation(restoreSessionFocus = false) {
    const url = new URL(location.href);
    const settings = window.SciStationNav.isSettings(url);
    const modeChanged = settings !== settingsMode;
    if (modeChanged) {
      projectDrawerOpen = false;
      settingsExpanded = true;
      settingsMode = settings;
    }
    const compact = sidebarBreakpoint.matches;
    const sessionsAvailable = Boolean(sessions && !settings && window.SciStationNav.aiAvailable(url.searchParams.get("project")));
    const sessionsOpen = sessionsAvailable && (sessionOverride ?? state?.sessionSidebar === true);
    const treeOpen = compact ? projectDrawerOpen && !sessionsOpen : settings ? settingsExpanded : state?.treeExpanded !== false;
    document.body.classList.toggle("workspace-nav-compact", compact);
    document.body.classList.toggle("workspace-nav-collapsed", !compact && !treeOpen);
    document.body.classList.toggle("workspace-nav-open", compact && treeOpen);
    document.body.classList.toggle("workspace-session-expanded", sessionsOpen);
    const focused = document.activeElement;
    const restore = restoreSessionFocus || focused === sessionToggle ||
      (!sessionsOpen && sessions?.contains(focused));
    setExpanded(primary, primaryToggle, treeOpen);
    if (sessions) {
      placeSessionToggle(treeOpen);
      sessionToggle.hidden = !sessionsAvailable;
      setExpanded(sessions, sessionToggle, sessionsOpen);
      const target = sessionsAvailable ? sessionToggle : primaryToggle;
      if (restore && document.activeElement !== target) target.focus();
    }
    scrim.hidden = !compact || !(treeOpen || sessionsOpen);
    if (modeChanged) {
      const target = settings ? (treeOpen ? document.getElementById("workspace-settings-back") : primaryToggle) :
        (treeOpen ? document.querySelector("[data-workspace-settings] a") : primaryToggle);
      target?.focus({preventScroll:true});
    }
  }
  function dismissProjectNav(restoreFocus = false) {
    if (!sidebarBreakpoint.matches || !projectDrawerOpen) return;
    projectDrawerOpen = false;
    updateNavigation();
    if (restoreFocus) primaryToggle.focus();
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
    if (sessions && !sessions.hidden && (!compactOnly || sidebarBreakpoint.matches)) {
      setSessionOpen(false, restoreFocus);
    }
  }
  function toggleProjectNav() {
    if (sidebarBreakpoint.matches) {
      if (projectDrawerOpen) { dismissProjectNav(true); return; }
      projectDrawerOpen = true;
      if (sessions && !sessions.hidden) dismissSessionNav();
      else updateNavigation();
      const selected = settingsMode ? primary.querySelector('[aria-selected="true"]') :
        primary.querySelector('[data-project][aria-current]') || primary.querySelector('[aria-current]');
      (selected || primary.querySelector("a"))?.focus();
    } else if (settingsMode) {
      settingsExpanded = !settingsExpanded;
      updateNavigation();
      if (!settingsExpanded) primaryToggle.focus();
    } else if (state) {
      const next = !state.treeExpanded;
      save({treeExpanded: next}).then(() => {
        if (!next) primaryToggle.focus();
      }).catch(() => {});
    }
  }
  function activeDrawer() {
    if (!sidebarBreakpoint.matches) return null;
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
  if (sessions) {
    sessionToggle.onclick = () => setSessionOpen(sessions.hidden, true);
    document.getElementById("workspace-session-close").onclick = () => dismissSessionNav(true);
  }
  document.getElementById("workspace-nav-close").onclick = () => dismissProjectNav(true);
  scrim.onclick = () => dismissDrawer(true);
  window.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.key !== "Escape" || event.isComposing ||
        event.target.closest?.("select") || document.querySelector("dialog[open], [popover]:popover-open")) return;
    const panel = activeDrawer() || (sessions && !sessions.hidden ? sessions : null);
    if (!panel) return;
    event.preventDefault();
    const disclosure = event.target.closest?.("details[open]");
    if (disclosure && panel.contains(disclosure)) {
      disclosure.open = false;
      disclosure.querySelector("summary")?.focus();
    } else if (panel === sessions) dismissSessionNav(true);
    else dismissProjectNav(true);
  });
  document.addEventListener("click", event => {
    const drawer = activeDrawer();
    if (!drawer) return;
    if (event.target.closest("#presets button,[data-settings-page]")) {
      dismissDrawer(true);
    } else if (!insideDrawer(event.target, drawer)) dismissDrawer(false);
  });
  document.addEventListener("focusin", event => {
    const drawer = activeDrawer();
    if (drawer && !insideDrawer(event.target, drawer)) dismissDrawer(false);
  });
  sidebarBreakpoint.addEventListener("change", () => {
    const focused = document.activeElement;
    projectDrawerOpen = false;
    updateNavigation();
    if (primary.hidden && primary.contains(focused)) primaryToggle.focus();
  });
  updateNavigation();
  function navigate(destination, {from} = {}) {
    if (from && window.SciStationNav?.commitURL) window.SciStationNav.commitURL(from, "replace");
    location.assign(destination);
  }
  function decorateTabs(container,ids){decorateStrip(container,ids,"tabs","tabKey");}
  window.SciShellLayout={request,ready,save,loadAsset,loadViewAssets,navigate,top,ordered,decorateTop,decorateTabs,updateNavigation,dismissProjectNav,dismissSessionNav,flushSessionSidebar,get state(){return state;}};
  for(const q of [narrow,matchMedia("(min-width:1400px)"),matchMedia("(min-width:760px)")])q.addEventListener("change",()=>window.SciResearch?.updateNav());
})();
