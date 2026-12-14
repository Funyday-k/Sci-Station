export const sectionNames = {
  info: ["论文信息", "Paper information"],
  abstract: ["摘要", "Abstract"],
  projects: ["项目 & 标签", "Projects & tags"],
  attachments: ["附件", "Attachments"],
  annotations: ["批注", "Annotations"],
  notes: ["笔记", "Notes"],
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
    // Adopt the new defaults for an untouched layout. For a custom order,
    // use the first position of each of the two formerly separate sections.
    const isPreviousDefault = old.length === previousOrder.length && old.every((key, i) => key === previousOrder[i]);
    const order = isPreviousDefault ? sections : valid(old.map(key =>
      key === "identifiers" ? "info" : key === "tags" ? "projects" : key));
    // A formerly separate identifier or tag must not disappear just because
    // the other half of the new group used to be hidden or folded.
    const state = (value: unknown) => valid(value).filter(key => {
      const sibling = key === "info" ? "identifiers" : key === "projects" ? "tags" : null;
      return !sibling || !old.includes(sibling) || (Array.isArray(value) && value.includes(sibling));
    });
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
