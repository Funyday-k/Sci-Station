export const sectionNames = {
  info: ["题录信息", "Bibliography"],
  identifiers: ["标识符", "Identifiers"],
  attachments: ["附件", "Attachments"],
  projects: ["所属项目", "Projects"],
  tags: ["标签", "Tags"],
  annotations: ["批注", "Annotations"],
  abstract: ["摘要", "Abstract"],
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

export function readLayout(): PanelLayout {
  try {
    const saved = JSON.parse(localStorage.getItem(panelKey) || "{}");
    const valid = (value: unknown) => Array.isArray(value)
      ? [...new Set(value.filter((key): key is Section => sections.includes(key)))] : [];
    const order = valid(saved.order);
    return {
      order: [...order, ...sections.filter(key => !order.includes(key))],
      hidden: valid(saved.hidden),
      folded: valid(saved.folded),
    };
  } catch { return defaults; }
}

export function toggleSection(keys: Section[], key: Section) {
  return keys.includes(key) ? keys.filter(k => k !== key) : [...keys, key];
}
