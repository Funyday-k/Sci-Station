import { createContext, useCallback, useEffect, useState } from "react";
import type { TextSize } from "@/bridge/appearance";

export const LibraryLayout = createContext<{
  slot: HTMLDivElement | null;
  compact: boolean;
  available: number;
  minList: number;
  pinned: boolean;
  setPinned: (pinned: boolean) => void;
  searchWorkspace: () => void;
} | null>(null);

export function usePaneSize(key: string, fallback: number) {
  const [size, setSize] = useState(() => {
    try {
      const value = Number(localStorage.getItem(key));
      if (Number.isInteger(value) && value > 0) return value;
    } catch { /* Private mode may disable local preferences. */ }
    return fallback;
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

export function useLibraryLayout(textSize: TextSize | undefined, open: boolean) {
  const [{ width, height }, setViewport] = useState(viewport);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [nav, setNav] = usePaneSize("studio.library-sidebar-width", 192);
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
  const maxNav = Math.max(172, Math.min(352, width - 600, pinned && room >= 192 ? room : 352));
  const navWidth = width < 596 ? 0 : compact ? 58 : Math.min(maxNav, Math.max(172, nav));
  const maxTags = Math.max(108, Math.min(height - 210, Math.round(height * .68)));
  return {
    navWidth, maxNav, setNav, setSlot, maxTags, tags: Math.min(maxTags, Math.max(108, tagHeight)), setTagHeight,
    narrow: width < 1000, canExpand: width >= 772, toggleCompact,
    frame: { slot, compact, available: width - navWidth, minList, pinned,
      setPinned(next: boolean) {
        setPinned(next);
        try { localStorage.setItem("studio.library-inspector", next ? "expanded" : "collapsed"); } catch { /* Session only. */ }
      },
    },
  };
}
