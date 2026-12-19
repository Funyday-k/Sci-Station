import type { ResearchPaper } from "@/bridge/research-api";
import { paperDate } from "./paperDates";

// Only display preferences live here. Tags and reading progress belong to each paper.
export const displayKey = "sci-station.library.display";
export const statuses = {
  unread: ["未读", "Unread"],
  reading: ["在读", "Reading"],
  read: ["已读", "Read"],
} as const;

const fields = {
  title: ["标题", "Title", 260],
  authors: ["作者", "Authors", 136],
  year: ["日期", "Date", 112],
  venue: ["期刊 / 会议", "Journal / Venue", 128],
  tags: ["标签", "Tags", 108],
  status: ["阅读状态", "Reading status", 118],
  format: ["格式", "Format", 116],
  projects: ["所属项目", "Projects", 146],
  annotations: ["批注数", "Annotations", 112],
  identifier: ["DOI / arXiv", "DOI / arXiv", 180],
  citekey: ["引用键", "Citekey", 140],
  updated: ["本地修改时间", "Library edit", 162],
  created: ["添加时间", "Added", 162],
  publisher: ["出版方", "Publisher", 150],
  rating: ["评分", "Rating", 84],
  priority: ["优先级", "Priority", 92],
  notes: ["笔记", "Notes", 180],
  url: ["网址", "URL", 200],
} as const;

export type Field = keyof typeof fields;
export type Column = { id: Field; visible: boolean; width: number; fixed: boolean; label: string };
export type SortRule = { id: Field; ascending: boolean };
export interface Display {
  secondary?: SortRule[];
  columns: Column[];
  density: "compact" | "standard" | "relaxed";
  sort: Field | null;
  ascending: boolean;
}

export function fieldName(id: Field, en: boolean) {
  return fields[id][en ? 1 : 0];
}

export function defaultDisplay(): Display {
  return {
    columns: (Object.keys(fields) as Field[]).map(id => ({
      id, visible: ["title", "authors", "year", "venue", "tags"].includes(id),
      width: fields[id][2], fixed: false, label: "",
    })),
    density: "compact", sort: null, ascending: true,
  };
}

export function readDisplay(): Display {
  const defaults = defaultDisplay();
  try {
    const saved: Display = JSON.parse(localStorage.getItem(displayKey) || "null");
    if (!Array.isArray(saved?.columns)) return defaults;
    // Ignore unknown and duplicate columns and append any added since the last launch.
    const remaining = new Map(defaults.columns.map(column => [column.id, column]));
    const columns: Column[] = [];
    for (const column of saved.columns) {
      const base = remaining.get(column?.id);
      if (!base) continue;
      remaining.delete(base.id);
      const formerlyDefaultDate = base.id === "year" && column.width === 76 && column.fixed === false;
      const width = !formerlyDefaultDate && Number.isInteger(column.width) && column.width >= 64 && column.width <= 960 ? column.width : base.width;
      columns.push({
        ...base,
        visible: typeof column.visible === "boolean" ? column.visible : base.visible,
        width,
        fixed: column.fixed === true || width !== base.width,
        label: typeof column.label === "string" ? column.label.slice(0, 48) : "",
      });
    }
    columns.push(...remaining.values());
    if (!columns.some(c => c.visible)) return defaults;
    const primary = columns.find(c => c.visible && c.id === saved.sort)?.id ?? null;
    const secondary: SortRule[] = [];
    if (primary && Array.isArray(saved.secondary)) {
      for (const rule of saved.secondary) {
        if (!rule || typeof rule.ascending !== "boolean" || rule.id === primary ||
            secondary.some(s => s.id === rule.id) || !columns.some(c => c.visible && c.id === rule.id)) continue;
        secondary.push({ id: rule.id, ascending: rule.ascending });
        if (secondary.length === 2) break;
      }
    }
    return {
      columns,
      density: saved.density === "standard" || saved.density === "relaxed" ? saved.density : "compact",
      sort: primary,
      ...(secondary.length ? { secondary } : {}),
      ascending: saved.ascending !== false,
    };
  } catch {
    return defaults;
  }
}

export function paperFields(paper: ResearchPaper, projects: Map<string, string>, en: boolean) {
  const format = [paper.has_pdf && "PDF", paper.markdown_source?.available && "Markdown"].filter(Boolean);
  return {
    title: paper.title || paper.id,
    authors: paper.authors?.join(", "),
    year: paperDate(paper).value,
    venue: paper.venue,
    tags: paper.tags?.join(" · "),
    status: statuses[paper.status || "unread"]?.[en ? 1 : 0],
    format: format.join(" + ") || (en ? "Metadata" : "题录"),
    projects: paper.project_ids?.map(id => projects.get(id) || id).join(" · "),
    annotations: paper.annotations?.length ?? 0,
    identifier: [paper.doi, paper.arxiv_id].filter(Boolean).join(" · "),
    citekey: paper.citekey,
    updated: paper.updated_at,
    created: paper.created_at,
    publisher: paper.publisher,
    rating: paper.rating,
    priority: paper.priority,
    notes: paper.notes,
    url: paper.url,
  } satisfies Record<Field, string | number | undefined>;
}

export type PaperRow = { paper: ResearchPaper; values: ReturnType<typeof paperFields> };

export function sortRules(display: Display): SortRule[] {
  if (!display.sort) return [];
  return [{ id: display.sort, ascending: display.ascending }, ...(display.secondary ?? [])].slice(0, 3);
}

export function withRules(display: Display, rules: SortRule[]): Display {
  const next = { ...display, sort: rules[0]?.id ?? null, ascending: rules[0]?.ascending ?? true };
  if (rules.length > 1) next.secondary = rules.slice(1, 3);
  else delete next.secondary;
  return next;
}

export function setDirection(display: Display, id: Field, ascending: boolean) {
  const rules = sortRules(display);
  const index = rules.findIndex(rule => rule.id === id);
  if (index === -1) {
    if (rules.length === 3) return display;
    rules.push({ id, ascending });
  } else if (rules[index].ascending === ascending) rules.splice(index, 1);
  else rules[index] = { id, ascending };
  return withRules(display, rules);
}

export function sortRows(rows: PaperRow[], display: Display, en: boolean, projectId = "") {
  // Empty values stay last in either direction. A tie falls through to the next rule.
  const rules = sortRules(display);
  if (!rules.length) {
    // The service returns the most recently edited record first. A tag or
    // project edit must not move a row under the pointer between two clicks.
    return rows.map(row => {
      const link = projectId ? row.paper.project_links?.[projectId] : undefined;
      const created = Date.parse(row.paper.created_at ?? "");
      return { row, pinned: Number(!!link?.is_pinned), order: link?.sort_order ?? Infinity,
        added: Number.isFinite(created) ? created : -Infinity };
    }).sort((a, b) => b.pinned - a.pinned || a.order - b.order || b.added - a.added ||
      (Number.isFinite(a.added) ? a.row.paper.id.localeCompare(b.row.paper.id) : 0))
      .map(item => item.row);
  }
  const collator = new Intl.Collator(en ? "en" : "zh-CN", { numeric: true, sensitivity: "base" });
  function sortKey(row: PaperRow, id: Field) {
    if (id === "status") return Object.keys(statuses).indexOf(row.paper.status || "unread");
    const value = row.values[id];
    if (id === "updated" || id === "created") {
      const time = Date.parse(String(value));
      return Number.isFinite(time) ? time : "";
    }
    return value ?? "";
  }
  return [...rows].sort((a, b) => {
    for (const { id, ascending } of rules) {
      const x = sortKey(a, id);
      const y = sortKey(b, id);
      const diff = x === "" || y === "" ? Number(x === "") - Number(y === "")
        : (ascending ? 1 : -1) * collator.compare(String(x), String(y));
      if (diff) return diff;
    }
    return 0;
  });
}

export function displayValue(row: PaperRow, field: Field, en: boolean) {
  const value = row.values[field];
  if (!value && value !== 0) return "—";
  if ((field === "updated" || field === "created") && typeof value === "string" && Number.isFinite(Date.parse(value))) {
    return new Date(value).toLocaleString(en ? "en" : "zh-CN", { dateStyle: "short", timeStyle: "short" });
  }
  return String(value);
}
