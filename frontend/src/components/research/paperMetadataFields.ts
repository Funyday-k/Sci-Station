import type { PaperProjectLink, ResearchPaper } from "@/bridge/research-api";

export const metadataLabels = {
  title: ["标题", "Title"], authors: ["作者", "Authors"], year: ["年份", "Year"],
  publication_title: ["期刊 / 会议", "Journal / Conference"], publisher: ["出版机构", "Publisher"],
  doi: ["DOI", "DOI"], arxiv: ["arXiv 编号", "arXiv ID"], url: ["原始链接", "Source URL"],
  published_date: ["出版时间", "Publication date"], source_updated_date: ["来源更新时间", "Source updated"],
  abstract: ["摘要", "Abstract"], inspire_id: ["INSPIRE 编号", "INSPIRE ID"], pdf_url: ["PDF 链接", "PDF URL"],
  volume: ["卷", "Volume"], issue: ["期", "Issue"], pages: ["页码 / 文章号", "Pages / Article number"],
  item_type: ["文献类型", "Item type"], categories: ["分类", "Categories"], citekey: ["引用键", "Citation key"],
  references: ["参考文献", "References"], bibtex: ["来源 BibTeX", "Source BibTeX"],
  tags: ["标签", "Tags"], status: ["阅读状态", "Reading status"], rating: ["评分", "Rating"],
  priority: ["优先级", "Priority"], notes: ["笔记", "Notes"], collection_id: ["文献集合", "Collection"],
} as const;

export type MetadataKey = keyof typeof metadataLabels;
export type Draft = Partial<Record<MetadataKey, string>>;
export type ProjectChoice = { member: boolean; core: boolean; pinned: boolean; folder: string; order: string; purposes: string };
export const multiline = ["authors", "abstract", "categories", "references", "bibtex", "tags", "notes"];
export const lists = ["authors", "categories", "references", "tags"];
export const numeric = ["year", "rating", "priority"];
export const keys = Object.keys(metadataLabels) as MetadataKey[];
const lines = (raw: string) => raw.split(/\r?\n/).map(value => value.trim()).filter(Boolean);

export function paperValue(paper: Partial<ResearchPaper>, key: MetadataKey) {
  const value = key === "arxiv" ? paper.arxiv ?? paper.arxiv_id :
    key === "publication_title" ? paper.publication_title ?? paper.venue :
      key === "status" ? paper.status ?? "unread" : paper[key];
  if (Array.isArray(value)) return value.join("\n");
  if (key === "year" && !value) return "";
  return String(value ?? "");
}

export function projectChoice(paper: ResearchPaper, id: string): ProjectChoice {
  const link = paper.project_links?.[id];
  return { member: !!paper.project_ids?.includes(id), core: !!paper.core_project_ids?.includes(id),
    pinned: !!link?.is_pinned, folder: link?.folder_path ?? "", order: String(link?.sort_order ?? ""),
    purposes: link?.use_for?.join("\n") ?? "" };
}

export function metadataChanges(paper: ResearchPaper, draft: Draft, choices: Record<string, ProjectChoice>) {
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const text = draft[key];
    if (text === undefined || text === paperValue(paper, key)) continue;
    const value = lists.includes(key) ? lines(text) : numeric.includes(key) ? Number(text) :
      ["notes", "bibtex", "abstract"].includes(key) ? text : text.trim();
    if (JSON.stringify(value) !== JSON.stringify(paper[key])) result[key] = value;
  }
  // Preserve unavailable/archived membership and untouched nested link fields.
  const members = new Set(paper.project_ids);
  const core = new Set(paper.core_project_ids);
  const links: Record<string, PaperProjectLink> = {};
  for (const [id, next] of Object.entries(choices)) {
    const prior = projectChoice(paper, id);
    if (next.member !== prior.member) {
      if (next.member) members.add(id);
      else members.delete(id);
      result.project_ids = [...members];
    }
    if ((next.core && next.member) !== prior.core) {
      if (next.core && next.member) core.add(id);
      else core.delete(id);
      result.core_project_ids = [...core];
    }
    if (!next.member) continue;
    const link: PaperProjectLink = {};
    if (prior.pinned !== next.pinned) link.is_pinned = next.pinned;
    if (prior.folder !== next.folder) link.folder_path = next.folder.trim();
    if (prior.order !== next.order) link.sort_order = next.order ? Number(next.order) : null;
    if (prior.purposes !== next.purposes) link.use_for = lines(next.purposes);
    if (Object.keys(link).length) links[id] = link;
  }
  if (Object.keys(links).length) result.project_links = links;
  return result;
}
