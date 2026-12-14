import type { ResearchPaper } from "@/bridge/research-api";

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
  year: ["年份", "Year", 76],
  venue: ["期刊 / 会议", "Journal / Venue", 128],
  tags: ["标签", "Tags", 108],
  status: ["阅读状态", "Reading status", 118],
  format: ["格式", "Format", 116],
  projects: ["所属项目", "Projects", 146],
  annotations: ["批注数", "Annotations", 112],
  identifier: ["DOI / arXiv", "DOI / arXiv", 180],
  citekey: ["引用键", "Citekey", 140],
  updated: ["更新时间", "Updated", 162],
  created: ["添加时间", "Added", 162],
  publisher: ["出版方", "Publisher", 150],
  rating: ["评分", "Rating", 84],
  priority: ["优先级", "Priority", 92],
  notes: ["笔记", "Notes", 180],
  url: ["网址", "URL", 200],
} as const;

export type Field = keyof typeof fields;
export type Column = { id: Field; visible: boolean; width: number; fixed: boolean; label: string };
export interface Display {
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
      const width = Number.isInteger(column.width) && column.width >= 64 && column.width <= 960 ? column.width : base.width;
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
    return {
      columns,
      density: saved.density === "standard" || saved.density === "relaxed" ? saved.density : "compact",
      sort: columns.some(c => c.visible && c.id === saved.sort) ? saved.sort : null,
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
    year: paper.year || "",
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

export function sortRows(rows: PaperRow[], display: Display, en: boolean) {
  const { sort, ascending } = display;
  if (!sort) return rows;
  const collator = new Intl.Collator(en ? "en" : "zh-CN", { numeric: true, sensitivity: "base" });
  function sortKey(row: PaperRow, id: Field) {
    if (id === "status") return Object.keys(statuses).indexOf(row.paper.status || "unread");
    const value = row.values[id];
    if (id === "updated" || id === "created") return value ? Date.parse(String(value)) : "";
    return value ?? "";
  }
  return [...rows].sort((a, b) => {
    const x = sortKey(a, sort);
    const y = sortKey(b, sort);
    // Missing bibliographic data stays at the bottom in either direction.
    if (x === "" || y === "") return Number(x === "") - Number(y === "");
    return (ascending ? 1 : -1) * collator.compare(String(x), String(y));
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
