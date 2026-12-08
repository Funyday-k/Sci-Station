// Settings & appearance synchronization bridge for Roundtable studio (#45).

export function syncAppearanceFromSettings(appearance, settings) {
  if (!settings || !appearance) return;
  appearance.setMode(settings.appearance || "system", true);
  appearance.setColorTheme(settings.color_theme || "terracotta", true);
  appearance.setTextSize(settings.text_size || "standard", true);
  if (typeof appearance.setReadingFont === "function") {
    appearance.setReadingFont(settings.reading_font || "serif", true);
  }
}
