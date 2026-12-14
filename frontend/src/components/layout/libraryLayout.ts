import { createContext, useCallback, useEffect, useState, type ReactNode } from "react";
import type { TextSize } from "@/bridge/appearance";

export const LibraryLayout = createContext<{
  slot: HTMLDivElement | null;
  toolbarSlot: HTMLDivElement | null;
  countSlot: HTMLDivElement | null;
  projectActions?: ReactNode;
  compact: boolean;
  available: number;
  minList: number;
  pinned: boolean;
  setPinned: (pinned: boolean) => void;
} | null>(null);

export function usePaneSize(key: string, fallback: number | (() => number)) {
  const [size, setSize] = useState(() => {
    try {
      const value = Number(localStorage.getItem(key));
      if (Number.isInteger(value) && value > 0) return value;
    } catch { /* Private mode may disable local preferences. */ }
    return typeof fallback === "function" ? fallback() : fallback;
  });
  useEffect(() => {
    // Avoid synchronous writes on every mousemove.
    const save = () => {
      try { localStorage.setItem(key, String(size)); } catch { /* Keep session sizes. */ }
    };
    const timer = window.setTimeout(save, 160);
    return () => window.clearTimeout(timer);
  }, [key, size]);
  return [size, setSize] as const;
}

function viewport() {
  return { width: window.innerWidth, height: window.innerHeight };
}

export const defaultNavigationWidth = 236;

function initialNavigationWidth() {
  // The old sidebar saved 192 even when it had never been dragged. Keep other
  // custom widths and let a new, deliberate 192px choice survive a relaunch.
  try {
    const old = Number(localStorage.getItem("studio.library-sidebar-width"));
    if (Number.isInteger(old) && old >= 172 && old <= 352 && old !== 192) return old;
  } catch { /* Use the shared desktop width when preferences are unavailable. */ }
  return defaultNavigationWidth;
}

export function useLibraryLayout(textSize: TextSize | undefined, open: boolean, switching: boolean) {
  const [{ width, height }, setViewport] = useState(viewport);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const [countSlot, setCountSlot] = useState<HTMLDivElement | null>(null);
  const [nav, setNav] = usePaneSize("studio.library-navigation-width", initialNavigationWidth);
  const [tagHeight, setTagHeight] = usePaneSize("studio.library-tags-height", 246);
  const [expandCompact, setExpandCompact] = useState(false);
  const [pinned, setPinned] = useState(() => {
    try { return localStorage.getItem("studio.library-inspector") !== "collapsed"; } catch { return true; }
  });
  useEffect(() => {
    if (!textSize) return;
    const update = () => setViewport(viewport());
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [textSize]);

  const toggleCompact = useCallback(() => setExpandCompact(value => !value), []);
  const compact = width < 772 || (width < 1000 ? !expandCompact : !open);
  const minList = textSize === "extra-large" ? 808 : 784;
  const room = width - minList - 280 - 8;
  const maxNav = Math.max(172, Math.min(352, width - 600, pinned && room >= defaultNavigationWidth ? room : 352));
  const navWidth = width < 596 ? 0 : compact ? 58 : Math.min(maxNav, Math.max(172, nav));
  const maxTags = Math.max(108, Math.min(height - 210, Math.round(height * .68)));
  return {
    navWidth, maxNav, setNav, setSlot, setToolbarSlot, setCountSlot, maxTags, tags: Math.min(maxTags, Math.max(108, tagHeight)), setTagHeight,
    narrow: width < 1000, canExpand: width >= 772, toggleCompact,
    frame: {
      // These targets live outside the inert research content. Detach the old
      // controls and their popovers together until the new scope is available.
      slot: switching ? null : slot,
      toolbarSlot: switching ? null : toolbarSlot,
      countSlot: switching ? null : countSlot,
      compact, available: width - navWidth, minList, pinned,
      setPinned(next: boolean) {
        setPinned(next);
        try { localStorage.setItem("studio.library-inspector", next ? "expanded" : "collapsed"); } catch { /* Session only. */ }
      },
    },
  };
}
