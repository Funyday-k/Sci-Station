import type { SciStationNavGlobal } from "./native-nav";
import { startTransition, useEffect, useState } from "react";

const NAVIGATE_EVENT = "scistation:navigate";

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

const CREDENTIAL_PATHS = new Set(["/settings"]);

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

export function navigate(to: string, options: { replace?: boolean } = {}): boolean {
  if (typeof window === "undefined") return false;
  const resolved = withModernQuery(to);
  let url: URL;
  try {
    url = new URL(resolved, window.location.origin);
  } catch {
    return false;
  }

  if (!canHandleSpaUrl(url)) {
    window.location.assign(url.href);
    return false;
  }

  const next = url.pathname + url.search + url.hash;
  const current = window.location.pathname + window.location.search + window.location.hash;
  if (next !== current) {
    if (options.replace) {
      window.history.replaceState({}, "", next);
    } else {
      window.history.pushState({}, "", next);
    }
  }
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
  return true;
}

export function useAppLocation(): AppLocation {
  const [loc, setLoc] = useState<AppLocation>(readAppLocation);

  useEffect(() => {
    const sync = () => {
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

// Native menu accelerators are delivered through the WebView command bridge.
export function installShellMenuCommands(): () => void {
  const previous = window.SciStationNav;
  const bridge: SciStationNavGlobal = {
    ...previous,
    command(id, payload) {
      if (!window.dispatchEvent(new CustomEvent("scistation:command", { detail: id, cancelable: true }))) return;
      if (id === "back" || id === "forward") {
        window.history[id]();
        return;
      }
      if (id === "settings" && window.location.pathname === "/settings") return;
      const routes: Record<string, string> = {
        home: "/research", projects: "/research?view=projects", library: "/research?view=library",
        lab: "/lab", roundtable: "/lab?tool=roundtable", settings: "/settings",
        plugins: "/settings?section=extensions", calendar: "/settings?section=storage#calendar",
        newProject: "/research?view=projects&new=1",
      };
      if (!Object.hasOwn(routes, id)) {
        previous?.command?.(id, payload);
        return;
      }
      const url = new URL(routes[id], window.location.origin);
      const project = new URLSearchParams(window.location.search).get("project");
      if (project && (id === "lab" || id === "roundtable")) url.searchParams.set("project", project);
      navigate(url.pathname + url.search + url.hash);
    },
  };
  window.SciStationNav = bridge;
  return () => { if (window.SciStationNav === bridge) window.SciStationNav = previous; };
}

export function installSpaLinkInterceptor(): () => void {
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

    if (!canHandleSpaUrl(url)) return;

    event.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  };

  document.addEventListener("click", onClick);
  return () => {
    document.removeEventListener("click", onClick);
  };
}
