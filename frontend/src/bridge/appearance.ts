import { useCallback, useEffect, useState } from "react";
import { requestJSON } from "@/bridge/api-client";

export type ThemeMode = "light" | "dark";
export type ColorSuite = "terracotta" | "iris" | "teal" | "amber" | "blue";
export type ReadingFont = "serif" | "sans";
export type TextSize = "standard" | "large" | "extra-large";
export type LanguagePreference = "system" | "zh-Hans" | "en";
export type ResolvedLocale = "zh-CN" | "en";

export interface ColorSuiteMeta {
  id: ColorSuite;
  zhLabel: string;
  enLabel: string;
  subLabel: string;
  canvasPreview: string;
  surfacePreview: string;
  accentPreview: string;
}

export const COLOR_SUITES: readonly ColorSuiteMeta[] = [
  {
    id: "terracotta",
    zhLabel: "暖陶纸",
    enLabel: "Warm Clay",
    subLabel: "Terracotta",
    canvasPreview: "#f7f5f0",
    surfacePreview: "#fdfcf9",
    accentPreview: "#bd532e",
  },
  {
    id: "iris",
    zhLabel: "雾紫笺",
    enLabel: "Mist Iris",
    subLabel: "Iris",
    canvasPreview: "#f5f4fa",
    surfacePreview: "#fcfcfe",
    accentPreview: "#5a52e2",
  },
  {
    id: "teal",
    zhLabel: "青瓷纸",
    enLabel: "Celadon",
    subLabel: "Teal",
    canvasPreview: "#f3f7f5",
    surfacePreview: "#fbfdfc",
    accentPreview: "#127563",
  },
  {
    id: "amber",
    zhLabel: "宣纸金",
    enLabel: "Parchment",
    subLabel: "Amber",
    canvasPreview: "#f7f5ec",
    surfacePreview: "#fdfcf7",
    accentPreview: "#985e18",
  },
  {
    id: "blue",
    zhLabel: "晴蓝纸",
    enLabel: "Nordic Blue",
    subLabel: "Blue",
    canvasPreview: "#f3f6fa",
    surfacePreview: "#fbfdff",
    accentPreview: "#2767a3",
  },
] as const;

const STORAGE_KEYS = {
  theme: "studio.appearance",
  colorTheme: "studio.color-theme",
  textSize: "studio.text-size",
  readingFont: "studio.reading-font",
} as const;

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage unavailability in sandboxed contexts.
  }
}

export function isColorSuite(value: string | null | undefined): value is ColorSuite {
  return COLOR_SUITES.some((suite) => suite.id === value);
}

export function applyAppearanceToDocument(next: {
  theme: ThemeMode;
  colorTheme: ColorSuite;
  readingFont: ReadingFont;
  textSize: TextSize;
}): void {
  const root = document.documentElement;
  root.dataset.theme = next.theme;
  root.style.colorScheme = next.theme;
  root.dataset.colorTheme = next.colorTheme;
  root.dataset.readingFont = next.readingFont;
  root.dataset.textSize = next.textSize;
}

export function useAppearance(options: { persist?: boolean } = {}) {
  const persist = options.persist ?? true;

  const [theme, setThemeState] = useState<ThemeMode>(() => {
    const saved = readStorage(STORAGE_KEYS.theme);
    if (saved === "light" || saved === "dark") return saved;
    return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  });

  const [colorTheme, setColorThemeState] = useState<ColorSuite>(() => {
    const saved = readStorage(STORAGE_KEYS.colorTheme) ?? document.documentElement.dataset.colorTheme;
    return isColorSuite(saved) ? saved : "terracotta";
  });

  const [readingFont, setReadingFontState] = useState<ReadingFont>(() => {
    const saved = readStorage(STORAGE_KEYS.readingFont) ?? document.documentElement.dataset.readingFont;
    return saved === "sans" ? "sans" : "serif";
  });

  const [textSize, setTextSizeState] = useState<TextSize>(() => {
    const saved = readStorage(STORAGE_KEYS.textSize) ?? document.documentElement.dataset.textSize;
    return saved === "large" || saved === "extra-large" ? saved : "standard";
  });

  useEffect(() => {
    applyAppearanceToDocument({ theme, colorTheme, readingFont, textSize });
  }, [theme, colorTheme, readingFont, textSize]);

  const setTheme = useCallback(
    (value: ThemeMode) => {
      setThemeState(value);
      if (persist) writeStorage(STORAGE_KEYS.theme, value);
    },
    [persist]
  );

  const setColorTheme = useCallback(
    (value: ColorSuite) => {
      setColorThemeState(value);
      if (persist) writeStorage(STORAGE_KEYS.colorTheme, value);
    },
    [persist]
  );

  const setReadingFont = useCallback(
    (value: ReadingFont) => {
      setReadingFontState(value);
      if (persist) writeStorage(STORAGE_KEYS.readingFont, value);
    },
    [persist]
  );

  const setTextSize = useCallback(
    (value: TextSize) => {
      setTextSizeState(value);
      if (persist) writeStorage(STORAGE_KEYS.textSize, value);
    },
    [persist]
  );

  return {
    theme,
    colorTheme,
    readingFont,
    textSize,
    setTheme,
    setColorTheme,
    setReadingFont,
    setTextSize,
  };
}

const LANGUAGE_STORAGE_KEY = "studio.interface-language";

function resolveLocale(pref: LanguagePreference): ResolvedLocale {
  if (pref === "en") return "en";
  if (pref === "zh-Hans") return "zh-CN";
  const sys =
    (typeof navigator !== "undefined" && (navigator.languages?.[0] || navigator.language)) ||
    "zh-CN";
  return sys.toLowerCase().startsWith("en") ? "en" : "zh-CN";
}

function isLanguagePreference(value: string | null | undefined): value is LanguagePreference {
  return value === "system" || value === "zh-Hans" || value === "en";
}

export function useInterfaceLanguage() {
  const [preference, setPreferenceState] = useState<LanguagePreference>(() => {
    const saved = readStorage(LANGUAGE_STORAGE_KEY);
    if (isLanguagePreference(saved)) return saved;
    return "zh-Hans";
  });

  const locale: ResolvedLocale = resolveLocale(preference);

  useEffect(() => {
    document.documentElement.lang = locale === "en" ? "en" : "zh-CN";
  }, [locale]);

  useEffect(() => {
    let active = true;
    void requestJSON<{ language?: string }>("/api/research/interface")
      .then((res) => {
        if (!active || !isLanguagePreference(res?.language)) return;
        setPreferenceState(res.language);
        writeStorage(LANGUAGE_STORAGE_KEY, res.language);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const setLanguagePreference = useCallback(async (next: LanguagePreference) => {
    setPreferenceState(next);
    writeStorage(LANGUAGE_STORAGE_KEY, next);
    await requestJSON<{ language?: string }>("/api/research/interface", {
      method: "PATCH",
      body: { language: next },
    });
  }, []);

  return { preference, locale, setLanguagePreference };
}

