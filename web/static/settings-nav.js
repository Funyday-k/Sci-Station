"use strict";
(() => {
  const nav = document.querySelector(".settings-nav");
  if (!nav) return;
  const buttons = [...nav.querySelectorAll("[data-settings-page]")];
  const categories = new Set(buttons.map(button => button.dataset.settingsPage));
  const aliases = new Map([
    ["appearance", "general"], ["tools", "ai"], ["collaboration", "ai"], ["prompts", "ai"],
    ["modules", "storage"], ["calendar", "storage"], ["plugins", "extensions"],
  ]);

  function activate(key, {restore = false, focusTab = false} = {}) {
    const category = aliases.get(key) || key;
    const selected = buttons.find(button => button.dataset.settingsPage === category);
    if (!selected) return;
    for (const button of buttons) {
      const active = button === selected;
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      document.getElementById(button.getAttribute("aria-controls")).hidden = !active;
    }

    if (!restore) {
      const url = new URL(location.href);
      const legacy = url.pathname === "/studio";
      const previousView = url.searchParams.get("view");
      if (category === "general" && key === category) url.searchParams.delete("section");
      else url.searchParams.set("section", key);
      if (legacy) url.searchParams.set("view", category === "extensions" ? "plugins" : "settings");
      else url.searchParams.delete("view");
      const switchedView = legacy && previousView !== url.searchParams.get("view");
      window.SciStationNav?.commitURL(url, switchedView ? "push" : "replace");
    }

    window.dispatchEvent(new CustomEvent("roundtable:settings-page", { detail: category }));
    const target = (restore || aliases.has(key)) && (key === "models"
      ? document.getElementById("provider-profiles")
      : document.getElementById("settings-section-" + key));
    if (target) {
      if (target.tagName === "DETAILS") target.open = true;
      target.focus({preventScroll: true});
      target.scrollIntoView({block: "start"});
    } else {
      document.getElementById(selected.getAttribute("aria-controls")).scrollIntoView({block: "start"});
      if (focusTab) selected.focus();
    }
  }

  function restore(event) {
    const params = new URL(location.href).searchParams;
    const key = params.get("section");
    const target = categories.has(key) || aliases.has(key) ? key :
      params.get("view") === "plugins" ? "plugins" : "general";
    activate(target, {restore: true, focusTab: event?.type === "popstate"});
  }

  nav.addEventListener("click", event => {
    const button = event.target.closest("[data-settings-page]");
    if (button) activate(button.dataset.settingsPage);
  });
  nav.addEventListener("keydown", event => {
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement);
    const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
    const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (current + (forward ? 1 : -1) + buttons.length) % buttons.length;
    activate(buttons[index].dataset.settingsPage, {focusTab: true});
  });
  window.addEventListener("popstate", restore);
  window.RoundtableSettingsNav = {select: activate, restore};
})();
