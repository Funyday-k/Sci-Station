export const sectionNames = {
  info: ["论文信息", "Paper information"],
  abstract: ["摘要", "Abstract"],
  references: ["引用", "Citation"],
  attachments: ["附件", "Attachments"],
  annotations: ["批注", "Annotations"],
} as const;

export type Section = keyof typeof sectionNames;
export const sections = Object.keys(sectionNames) as Section[];
export interface PanelLayout {
  order: Section[];
  hidden: Section[];
  folded: Section[];
}

export const panelKey = "studio.library-paper-sections";
export const defaults: PanelLayout = { order: sections, hidden: [], folded: [] };

const previousOrder = ["info", "identifiers", "attachments", "projects", "tags", "annotations", "abstract", "notes"];

export function readLayout(): PanelLayout {
  try {
    const saved = JSON.parse(localStorage.getItem(panelKey) || "{}");
    const valid = (value: unknown) => Array.isArray(value)
      ? [...new Set(value.filter((key): key is Section => sections.includes(key)))] : [];
    const old: unknown[] = Array.isArray(saved.order) ? saved.order : [];
    // Preserve customized sections and insert citations next to the abstract
    // for layouts saved before the section was introduced.
    const isPreviousDefault = old.length === previousOrder.length && old.every((key, i) => key === previousOrder[i]);
    const order = [...(isPreviousDefault ? sections : valid(old.map(key => key === "identifiers" ? "info" : key)))];
    if (!order.includes("references")) {
      const at = order.indexOf("abstract");
      if (at >= 0) order.splice(at + 1, 0, "references");
    }
    const state = (value: unknown) => valid(value).filter(key =>
      key !== "info" || !old.includes("identifiers") || (Array.isArray(value) && value.includes("identifiers")));
    return {
      order: [...order, ...sections.filter(key => !order.includes(key))],
      hidden: state(saved.hidden),
      folded: state(saved.folded),
    };
  } catch { return defaults; }
}

export function toggleSection(keys: Section[], key: Section) {
  return keys.includes(key) ? keys.filter(k => k !== key) : [...keys, key];
}
