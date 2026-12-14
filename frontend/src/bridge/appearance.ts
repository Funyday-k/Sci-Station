import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { requestJSON } from "@/bridge/api-client";

export type ThemeMode = "light" | "dark";
export type ColorSuite = "codex-gray" | "clean" | "terracotta" | "iris" | "teal" | "amber" | "blue";
export type ReadingFont = "serif" | "sans";
export type TextSize = "standard" | "large" | "extra-large";
export const interfaceSizes = [
  ["standard", "14 px"], ["large", "16 px"], ["extra-large", "18 px"],
] as const satisfies readonly (readonly [TextSize, string])[];
const sizeOptions = interfaceSizes.map(([size]) => size);
type TypographyPreferences = { text_size: TextSize; reading_font: ReadingFont };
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
  { id: "codex-gray", zhLabel: "中性灰 · 默认", enLabel: "Neutral gray · Default", subLabel: "Neutral Gray",
    canvasPreview: "#f4f4f5", surfacePreview: "#ffffff", accentPreview: "#2563eb" },
  { id: "clean", zhLabel: "清爽白", enLabel: "Clean white", subLabel: "Clean White",
    canvasPreview: "#ffffff", surfacePreview: "#fafafa", accentPreview: "#374151" },
  {
    id: "terracotta",
    zhLabel: "暖陶纸",
    enLabel: "Warm Clay",
    subLabel: "Terracotta",
    canvasPreview: "#f7f5f0",
    surfacePreview: "#fdfcf9",
    accentPreview: "#a54322",
  },
  {
    id: "iris",
    zhLabel: "雾紫笺",
    enLabel: "Mist Iris",
    subLabel: "Iris",
    canvasPreview: "#f5f4fa",
    surfacePreview: "#fcfcfe",
    accentPreview: "#5149d6",
  },
  {
    id: "teal",
    zhLabel: "青瓷纸",
    enLabel: "Celadon",
    subLabel: "Teal",
    canvasPreview: "#f3f7f5",
    surfacePreview: "#fbfdfc",
    accentPreview: "#0f6d5c",
  },
  {
    id: "amber",
    zhLabel: "宣纸金",
    enLabel: "Parchment",
    subLabel: "Amber",
    canvasPreview: "#f7f5ec",
    surfacePreview: "#fdfcf7",
    accentPreview: "#875112",
  },
  {
    id: "blue",
    zhLabel: "晴蓝纸",
    enLabel: "Nordic Blue",
    subLabel: "Blue",
    canvasPreview: "#f3f6fa",
    surfacePreview: "#fbfdff",
    accentPreview: "#235f98",
  },
] as const;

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

export type DisplayMode = ThemeMode | "system";
export type CustomPreset = {
  name: string;
  polarity: ThemeMode;
  canvas: string;
  surface: string;
  ink: string;
  accent: string;
};

const presetColors = ["canvas", "surface", "ink", "accent"] as const;

export function contrastRatio(first: string, second: string): number {
  function luminance(hex: string) {
    if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)) return NaN;
    const [r, g, b] = [1, 3, 5].map(offset => {
      const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function presetContrast(preset: CustomPreset) {
  return Math.min(...[preset.ink, preset.accent].flatMap(color =>
    [preset.canvas, preset.surface].map(background => contrastRatio(color, background))));
}

function validPreset(value: unknown): value is CustomPreset {
  if (!value || typeof value !== "object") return false;
  const preset = value as CustomPreset;
  return typeof preset.name === "string" && !!preset.name.trim() &&
    (preset.polarity === "dark" || preset.polarity === "light") && presetContrast(preset) >= 4.5;
}

function loadPresets(): CustomPreset[] {
  try {
    const stored: unknown = JSON.parse(readStorage("studio.custom-presets") || "[]");
    return Array.isArray(stored) ? stored.filter(validPreset) : [];
  } catch { return []; }
}

export function applyCustomPreset(preset?: CustomPreset) {
  const root = document.documentElement;
  for (const key of presetColors) {
    if (preset) root.style.setProperty(`--custom-${key}`, preset[key]);
    else root.style.removeProperty(`--custom-${key}`);
  }
  if (preset) {
    root.dataset.customPreset = preset.name;
    root.style.setProperty("--custom-accent-ink",
      contrastRatio(preset.accent, "#ffffff") >= 4.5 ? "#ffffff" : "#000000");
  } else {
    delete root.dataset.customPreset;
    root.style.removeProperty("--custom-accent-ink");
  }
}

function usePreference<T extends string>(key: string, fallback: T, choices: readonly T[], persist: boolean) {
  const [value, update] = useState<T>(() => {
    const saved = readStorage(key) as T;
    return choices.includes(saved) ? saved : fallback;
  });
  const set = useCallback((next: T) => {
    update(next);
    if (persist) writeStorage(key, next);
  }, [key, persist]);
  return [value, set] as const;
}

export function applyAppearanceToDocument(next: {
  theme: ThemeMode; colorTheme: ColorSuite; readingFont: ReadingFont; textSize: TextSize;
}) {
  const root = document.documentElement;
  Object.assign(root.dataset, next);
  root.style.colorScheme = next.theme;
}

export function runtimeMeta() {
  return document.querySelector<HTMLMetaElement>('meta[name="sci-station-runtime"]');
}

export function useAppearance(options: { persist?: boolean; loadsSettings?: boolean } = {}) {
  const persist = options.persist ?? true;
  const root = document.documentElement;
  const serverSuite = persist ? runtimeMeta()?.dataset.suite : root.dataset.colorTheme;
  const initialSuite = isColorSuite(serverSuite) ? serverSuite : "codex-gray";
  const [colorTheme, chooseSuite] = usePreference<ColorSuite>("studio.color-theme", initialSuite, COLOR_SUITES.map(s => s.id), persist);
  const [displayMode, chooseMode] = usePreference<DisplayMode>("studio.appearance", "system", ["system", "light", "dark"], persist);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  const [readingFont, setReadingFont] = usePreference<ReadingFont>("studio.reading-font", "serif", ["serif", "sans"], persist);
  const [textSize, setTextSize] = usePreference<TextSize>("studio.text-size", "large", sizeOptions, persist);
  const [contrast, setContrast] = usePreference<"default" | "strong">("studio.contrast", "default", ["default", "strong"], persist);
  const [uiFont, setUiFont] = usePreference<"inter" | "system">("studio.ui-font", "inter", ["inter", "system"], persist);
  const [codeFont, setCodeFont] = usePreference<"jetbrains" | "system">("studio.code-font", "jetbrains", ["jetbrains", "system"], persist);
  const [customPresets, updatePresets] = useState(loadPresets);
  const [activeName, setActiveName] = useState(() => readStorage("studio.active-preset") || "");
  const activePreset = customPresets.find(preset => preset.name === activeName);
  const theme = activePreset?.polarity ?? (displayMode === "system" ? (systemDark ? "dark" : "light") : displayMode);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setSystemDark(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useLayoutEffect(() => {
    applyAppearanceToDocument({ theme, colorTheme, readingFont, textSize });
    Object.assign(root.dataset, { contrast, uiFont, codeFont });
    applyCustomPreset(activePreset);
  }, [root, theme, colorTheme, readingFont, textSize, contrast, uiFont, codeFont, activePreset]);

  const selectPreset = useCallback((name: string) => {
    setActiveName(name);
    if (persist) writeStorage("studio.active-preset", name);
  }, [persist]);
  const setColorTheme = useCallback((value: ColorSuite) => {
    chooseSuite(value);
    selectPreset("");
  }, [chooseSuite, selectPreset]);
  const setTheme = useCallback((value: DisplayMode) => {
    chooseMode(value);
    selectPreset("");
  }, [chooseMode, selectPreset]);

  useEffect(() => {
    if (persist && runtimeMeta() && !readStorage("studio.color-theme")) writeStorage("studio.color-theme", initialSuite);
  }, [persist, initialSuite]);

  function storePresets(next: CustomPreset[]) {
    updatePresets(next);
    if (persist) writeStorage("studio.custom-presets", JSON.stringify(next));
  }
  function savePreset(preset: CustomPreset, originalName?: string) {
    if (!validPreset(preset) || customPresets.some(p => p.name === preset.name && p.name !== originalName)) return;
    const next = originalName ? customPresets.map(p => p.name === originalName ? preset : p) : [...customPresets, preset];
    storePresets(next);
    selectPreset(preset.name);
  }
  function deletePreset(name: string) {
    if (activeName === name) selectPreset("");
    storePresets(customPresets.filter(preset => preset.name !== name));
  }

  // The legacy API returns "standard" even before a size has been chosen.
  // Preserve explicit local choices, including 14 px, and otherwise start at 16 px.
  const restoreTypography = useCallback((data: TypographyPreferences) => {
    if (!sizeOptions.includes(readStorage("studio.text-size") as TextSize)) {
      setTextSize(data.text_size === "extra-large" ? "extra-large" : "large");
    }
    if (!readStorage("studio.reading-font")) setReadingFont(data.reading_font === "sans" ? "sans" : "serif");
  }, [setReadingFont, setTextSize]);

  // Desktop URLs can change between launches. Restore saved text settings on
  // direct entry to any surface, without a second request on the Settings page.
  useEffect(() => {
    if (!persist || options.loadsSettings || !serverSuite ||
        (readStorage("studio.text-size") && readStorage("studio.reading-font"))) return;
    const controller = new AbortController();
    void requestJSON<TypographyPreferences>("/api/studio/settings", { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) restoreTypography(data); })
      .catch(() => { /* Retain local typography if the settings service is unavailable. */ });
    return () => controller.abort();
  }, [persist, options.loadsSettings, serverSuite, restoreTypography]);

  // Legacy servers return terracotta even when no preference has ever been saved.
  const restoreServerAppearance = useCallback((data: TypographyPreferences & { appearance: DisplayMode; color_theme: ColorSuite }) => {
    if (!readStorage("studio.color-theme") && isColorSuite(data.color_theme) && data.color_theme !== "terracotta") chooseSuite(data.color_theme);
    if (!readStorage("studio.appearance")) chooseMode(data.appearance);
    restoreTypography(data);
  }, [chooseMode, chooseSuite, restoreTypography]);

  return { theme, displayMode, colorTheme, readingFont, textSize, contrast, uiFont, codeFont,
    setTheme, setColorTheme, setReadingFont, setTextSize, setContrast, setUiFont, setCodeFont,
    customPresets, activePreset, selectPreset, savePreset, deletePreset, restoreServerAppearance };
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

