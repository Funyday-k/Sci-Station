export interface RoundtablePreferences {
  scope: "question" | "summary" | "custom";
  background: string;
}

const storageKey = "sci-station:roundtable:sharing:v1";

// Never reuse a previous custom note under another sharing scope.
function normalize(value: Partial<RoundtablePreferences> | null): RoundtablePreferences {
  if (value?.scope === "custom" && typeof value.background === "string" && value.background.trim()) {
    return { scope: "custom", background: value.background.trim() };
  }
  return { scope: value?.scope === "summary" ? "summary" : "question", background: "" };
}

export function readRoundtablePreferences(): RoundtablePreferences {
  try {
    return normalize(JSON.parse(localStorage.getItem(storageKey) ?? "null"));
  } catch {
    return normalize(null);
  }
}

export function saveRoundtablePreferences(draft: RoundtablePreferences): RoundtablePreferences {
  const saved = normalize(draft);
  localStorage.setItem(storageKey, JSON.stringify(saved));
  return saved;
}
