import { installWebViewDocument } from "./webview-document";
import type { SciStationNavGlobal } from "./native-nav";
import { shortcutChord } from "./shortcuts";
import { startTransition, useEffect, useState } from "react";

const NAVIGATE_EVENT = "scistation:navigate";
const SPA_POSITION = "sciStationSpaPosition";

type LeaveGuard = (retry: () => void, nextRoute?: string) => boolean;
const leaveGuards = new Map<LeaveGuard, boolean>();
let historyEntry: { position: number; route: string } | undefined;
let restoringHistory = false;

const SPA_PATHS = new Set<string>([
  "/",
  "/research",
  "/app/research",
  "/reader",
  "/app/reader",
  "/lab",
  "/app/lab",
  "/studio",
  "/app/studio",
  "/tools",
  "/app/tools",
  "/settings",
  "/app/settings",
  "/api-docs",
  "/app/api-docs",
  "/prompts",
  "/app/prompts",
  "/dev/ui-kit-modern",
]);

export interface AppLocation {
  pathname: string;
  search: string;
  hash: string;
}

export function readAppLocation(): AppLocation {
  if (typeof window === "undefined") {
    return { pathname: "", search: "", hash: "" };
  }
  return {
    pathname: window.location.pathname,
    search: window.location.search,
    hash: window.location.hash,
  };
}

function currentRoute(): string {
  const { pathname, search, hash } = window.location;
  return pathname + search + hash;
}

function historyPosition(state: { [SPA_POSITION]?: number } | null): number | undefined {
  const position = state?.[SPA_POSITION];
  return typeof position === "number" && Number.isSafeInteger(position) ? position : undefined;
}

function rememberHistoryEntry(position: number, route: string): void {
  window.history.replaceState({ ...window.history.state, [SPA_POSITION]: position }, "", route);
  historyEntry = { position, route };
}

function mayLeaveRoute(from: string, to: string, retry: () => void, documentLoad = false): boolean {
  if (from.split("#", 1)[0] === to.split("#", 1)[0]) return true;
  return checkLeaveGuards(retry, documentLoad, documentLoad ? undefined : to);
}

function checkLeaveGuards(retry: () => void, documentLoad = false, nextRoute?: string): boolean {
  for (const [guard, includeDocumentLinks] of leaveGuards) {
    if ((!documentLoad || includeDocumentLinks) && !guard(retry, nextRoute)) return false;
  }
  return true;
}

// The desktop host replaces the current document after a workspace switch.
// Ask editors before opening the native chooser and recheck on each retry.
export function requestWorkspaceChange(action: () => void): void {
  if (!restoringHistory && checkLeaveGuards(() => requestWorkspaceChange(action))) action();
}

// A WebView can silently reject window.confirm. An in-app dialog can veto the
// navigation synchronously and retry the original action once approved.
export function useSpaLeaveGuard(guard: LeaveGuard | null, includeDocumentLinks = false): void {
  useEffect(() => {
    if (!guard) return;
    leaveGuards.set(guard, includeDocumentLinks);
    return () => { leaveGuards.delete(guard); };
  }, [guard, includeDocumentLinks]);
}

export function withModernQuery(path: string): string {
  try {
    const url = new URL(path, window.location.origin);
    if (url.searchParams.get("ui") === "classic") {
      return url.pathname + url.search + url.hash;
    }
    const keepModern = new URLSearchParams(window.location.search).get("ui") === "modern";
    if (keepModern && !url.searchParams.has("ui")) {
      url.searchParams.set("ui", "modern");
    }
    return url.pathname + url.search + url.hash;
  } catch {
    return path;
  }
}

const CREDENTIAL_PATHS = new Set(["/settings", "/app/settings"]);
const SETTINGS_RETURN = "sciStationSettingsReturn";

// Restore the document or workspace view, without replaying an import,
// a tool invocation, a highlighted passage or other one-shot commands.
function settingsOrigin(route: unknown): string | undefined {
  // The legacy Tools surface immediately redirects to Settings or Chat.
  if (typeof route !== "string" || !/^\/(app\/)?(research|reader|lab|studio)(?:[?#]|$)/.test(route)) return;
  const url = new URL(route, location.origin);
  const query = new URLSearchParams();
  for (const key of ["project", "view", "tab", "sub", "graphProject", "date", "task", "paper", "session", "run", "roundtable", "scope"]) {
    const value = url.searchParams.get(key);
    if (value) query.set(key, value);
  }
  if (!query.has("tab") && url.searchParams.get("calendar") === "1") query.set("tab", "calendar");
  return url.pathname + (query.size ? "?" + query : "");
}

export function settingsReturnPath(fallback: string): string {
  const back = settingsOrigin(history.state?.[SETTINGS_RETURN]);
  if (!back) return fallback;
  const project = new URLSearchParams(location.search).get("project");
  return project === new URL(back, location.origin).searchParams.get("project") ? back : fallback;
}

// A fresh Settings document may be necessary for the desktop credential
// bridge. Scope the handoff to this tab and consume it on the next load.
function handoffSettings(next: string) {
  const back = settingsOrigin(currentRoute());
  if (!back) return;
  try { sessionStorage.setItem(SETTINGS_RETURN, JSON.stringify({next, back})); }
  catch { /* Settings can always return to the current project. */ }
}

export function canHandleSpaUrl(url: URL): boolean {
  if (typeof window === "undefined") return false;
  if (url.origin !== window.location.origin) return false;
  if (url.searchParams.get("ui") === "classic") return false;
  if (!SPA_PATHS.has(url.pathname)) return false;

  // Enter Settings with a document load when Wails still needs to inject its credential proof.
  const hasCredSession =
    typeof (window as unknown as { sciStationCredentialSession?: unknown })
      .sciStationCredentialSession === "string" &&
    Boolean(
      (window as unknown as { sciStationCredentialSession?: string }).sciStationCredentialSession
    );
  if (
    CREDENTIAL_PATHS.has(url.pathname) &&
    !CREDENTIAL_PATHS.has(window.location.pathname) &&
    !hasCredSession
  ) {
    return false;
  }

  return true;
}

export function navigate(to: string, options: { replace?: boolean; onCommit?: () => void } = {}): boolean {
  if (typeof window === "undefined") return false;
  const resolved = withModernQuery(to);
  let url: URL;
  try {
    url = new URL(resolved, window.location.origin);
  } catch {
    return false;
  }

  const next = url.pathname + url.search + url.hash;
  const current = currentRoute();
  const spa = canHandleSpaUrl(url);
  if (url.origin === window.location.origin && next !== current &&
      (restoringHistory || !mayLeaveRoute(current, next, () => navigate(to, options), !spa))) return false;
  if (!spa) {
    if (CREDENTIAL_PATHS.has(url.pathname) && url.searchParams.get("ui") !== "classic") handoffSettings(next);
    window.location.assign(url.href);
    return false;
  }

  if (next !== current) {
    const back = CREDENTIAL_PATHS.has(url.pathname)
      ? settingsOrigin(current) ?? settingsOrigin(history.state?.[SETTINGS_RETURN]) : undefined;
    if (options.replace) {
      if (historyEntry) rememberHistoryEntry(historyEntry.position, next);
      else window.history.replaceState({}, "", next);
    } else {
      const position = historyEntry ? historyEntry.position + 1 : undefined;
      window.history.pushState(position === undefined ? {} : { [SPA_POSITION]: position }, "", next);
      if (position !== undefined) historyEntry = { position, route: next };
    }
    if (back) window.history.replaceState({...window.history.state, [SETTINGS_RETURN]: back}, "", next);
  }
  options.onCommit?.();
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
  return true;
}

export function useAppLocation(): AppLocation {
  const [loc, setLoc] = useState<AppLocation>(readAppLocation);

  useEffect(() => {
    const sync = () => {
      if (restoringHistory) return;
      const next = readAppLocation();
      startTransition(() => {
        setLoc((prev) =>
          prev.pathname === next.pathname && prev.search === next.search && prev.hash === next.hash ? prev : next
        );
      });
    };
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    window.addEventListener(NAVIGATE_EVENT, sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
      window.removeEventListener(NAVIGATE_EVENT, sync);
    };
  }, []);

  return loc;
}

const desktopShortcuts: Record<string, string> = {
  "Mod+O": "openWorkspace", "Mod+N": "newProject",
  "Mod+F": "find", "Mod+G": "findNext", "Mod+Shift+G": "findPrevious",
  "Mod+I": "inspector", "Mod+Backspace": "deletePaper",
};

// Both the desktop menu and the command palette must plan in the same
// conversation as a slash command. Never copy a different page's session ID.
export function invokeRoundtable() {
  const current = new URL(window.location.href);
  const inChat = current.pathname === "/lab" || current.pathname === "/app/lab";
  const route = inChat ? current : new URL("/lab", current);
  if (!inChat) {
    const project = current.searchParams.get("project");
    if (project) route.searchParams.set("project", project);
  }
  route.searchParams.set("tool", "roundtable");
  navigate(route.pathname + route.search + route.hash, { replace: inChat });
}

export function calendarPath() {
  const project = new URLSearchParams(window.location.search).get("project");
  return "/research?view=tasks&tab=calendar" + (project ? "&project=" + encodeURIComponent(project) : "");
}

// Native menu accelerators are delivered through the WebView command bridge.
export function installShellMenuCommands(): () => void {
  const previous = window.SciStationNav;
  function command(id: string, payload?: unknown): boolean {
    if (!window.dispatchEvent(new CustomEvent("scistation:command", { detail: id, cancelable: true }))) return true;
    if (id === "back" || id === "forward") {
      window.history[id]();
      return true;
    }
    if (id === "settings" && window.location.pathname === "/settings") return true;
    if (id === "roundtable") { invokeRoundtable(); return true; }
    const routes: Record<string, string> = {
      home: "/research", projects: "/research?view=projects", library: "/research?view=library",
      lab: "/lab", settings: "/settings",
      plugins: "/settings?section=extensions", calendar: calendarPath(),
      newProject: "/research?view=projects&new=1",
    };
    const libraryAction = id === "importPDF" || id === "importIdentifier" || id === "find";
    if (!libraryAction && !Object.hasOwn(routes, id)) {
      previous?.command?.(id, payload);
      return Boolean(previous?.command);
    }
    const url = new URL(libraryAction ? routes.library : routes[id], window.location.origin);
    const project = new URLSearchParams(window.location.search).get("project");
    if (project && (libraryAction || url.pathname === "/settings" || url.pathname === "/lab")) url.searchParams.set("project", project);
    if (libraryAction) url.searchParams.set("command", id);
    navigate(url.pathname + url.search + url.hash);
    return true;
  }
  // Native accelerators normally consume the key before it reaches the page.
  // Browsers and WebViews without an active accelerator use the same command.
  function keyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.repeat || event.isComposing) return;
    const chord = shortcutChord(event);
    if (!Object.hasOwn(desktopShortcuts, chord)) return;
    if (chord !== "Mod+O" && chord !== "Mod+N" && event.target instanceof Element &&
        event.target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])")) return;
    if (command(desktopShortcuts[chord])) event.preventDefault();
  }
  const bridge: SciStationNavGlobal = { ...previous, command };
  window.SciStationNav = bridge;
  window.addEventListener("keydown", keyDown);
  return () => {
    window.removeEventListener("keydown", keyDown);
    if (window.SciStationNav === bridge) window.SciStationNav = previous;
  };
}

export function installSpaLinkInterceptor(): () => void {
  try {
    const saved = sessionStorage.getItem(SETTINGS_RETURN);
    sessionStorage.removeItem(SETTINGS_RETURN);
    if (saved && CREDENTIAL_PATHS.has(location.pathname)) {
      const {next, back} = JSON.parse(saved);
      if (next === currentRoute() && settingsOrigin(back)) {
        history.replaceState({...history.state, [SETTINGS_RETURN]: settingsOrigin(back)}, "", next);
      }
    }
  } catch { /* Unavailable storage never prevents startup. */ }
  rememberHistoryEntry(historyPosition(window.history.state) ?? 0, currentRoute());
  const webview = installWebViewDocument(NAVIGATE_EVENT);
  const onPopState = (event: PopStateEvent) => {
    const previous = historyEntry;
    if (!previous) return;
    const route = currentRoute();
    const position = historyPosition(event.state);
    if (restoringHistory) {
      // The rejected traversal left application state on the previous page.
      restoringHistory = false;
      webview?.refresh();
      event.stopImmediatePropagation();
      return;
    }
    const delta = position === undefined ? 0 : position - previous.position;
    const retry = () => {
      if (delta) window.history.go(delta);
      else navigate(route, { replace: true });
    };
    if (!mayLeaveRoute(previous.route, route, retry)) {
      event.stopImmediatePropagation();
      if (delta) {
        restoringHistory = true;
        webview?.refresh(restoringHistory);
        window.history.go(-delta);
      } else {
        rememberHistoryEntry(previous.position, previous.route);
      }
      return;
    }
    webview?.refresh();
    if (position === undefined) {
      // Native fragment links create same-document entries without router state.
      rememberHistoryEntry(previous.position + 1, route);
    } else {
      historyEntry = { position, route };
    }
  };

  const onClick = (event: MouseEvent) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest("a[href]");
    if (!(anchor instanceof HTMLAnchorElement)) return;
    if (anchor.target && anchor.target !== "_self") return;
    if (anchor.hasAttribute("download")) return;

    const rawHref = anchor.getAttribute("href");
    if (!rawHref || rawHref.startsWith("#")) return;

    let url: URL;
    try {
      url = new URL(anchor.href, window.location.origin);
    } catch {
      return;
    }

    const next = url.pathname + url.search + url.hash;
    if (!canHandleSpaUrl(url)) {
      // Settings can require a fresh document to install the credential proof.
      // Leave native navigation intact unless an editor needs a decision.
      if (url.origin === window.location.origin && SPA_PATHS.has(url.pathname) &&
          !mayLeaveRoute(currentRoute(), next, () => navigate(next), true)) event.preventDefault();
      if (!event.defaultPrevented && url.origin === location.origin && CREDENTIAL_PATHS.has(url.pathname) &&
          url.searchParams.get("ui") !== "classic") handoffSettings(next);
      return;
    }
    event.preventDefault();
    navigate(next);
  };

  window.addEventListener("popstate", onPopState, true);
  document.addEventListener("click", onClick);
  return () => {
    webview?.dispose();
    window.removeEventListener("popstate", onPopState, true);
    document.removeEventListener("click", onClick);
    historyEntry = undefined;
    restoringHistory = false;
  };
}
