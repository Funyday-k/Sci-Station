import { requestJSON } from "@/bridge/api-client";
import type { ResearchProject } from "@/bridge/studio-api";

export interface PaperAnnotation {
  id: string;
  page?: number;
  kind?: "highlight" | "underline" | "note" | "strikeout" | "text";
  selected_text?: string;
  rects?: { x: number; y: number; width: number; height: number }[];
  selectionStart?: number;
  selectionEnd?: number;
  ocr?: boolean;
  note?: string;
  color?: string;
  created_at?: string;
}

export interface ResearchPaper {
  id: string;
  title?: string;
  authors?: string[];
  year?: number | string;
  venue?: string;
  doi?: string;
  arxiv_id?: string;
  arxiv?: string;
  publication_title?: string;
  published_date?: string;
  source_updated_date?: string;
  inspire_id?: string;
  metadata_source?: string;
  pdf_url?: string;
  pdf_arxiv?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  item_type?: string;
  categories?: string[];
  bibtex?: string;
  references?: string[];
  collection_id?: string;
  core_project_ids?: string[];
  project_links?: Record<string, PaperProjectLink>;
  abstract?: string;
  tags?: string[];
  status?: "unread" | "reading" | "read";
  url?: string;
  citekey?: string;
  notes?: string;
  rating?: number;
  priority?: number;
  publisher?: string;
  created_at?: string;
  project_ids?: string[];
  has_pdf?: boolean;
  file_sha256?: string;
  revision?: number;
  markdown_source?: { sha256?: string; available?: boolean; path?: string; status?: string };
  annotations?: PaperAnnotation[];
  reading_position?: { page?: number; sourceHash?: string; zoom?: number; scroll?: number };
  updated_at?: string;
}

export interface PaperProjectLink {
  is_pinned?: boolean;
  sort_order?: number | null;
  folder_path?: string;
  use_for?: string[];
}

export interface ResearchTask {
  id: string;
  projectId?: string;
  title: string;
  description?: string;
  status: string;
  priority?: string;
  kind?: string;
  projectIds?: string[];
  tags?: string[];
  relatedPaperIds?: string[];
  paperId?: string;
  startDate?: string;
  dueDate?: string;
  dueTime?: string;
  appleReminderId?: string;
  evidence?: Array<{ paperId?: string; page?: number; quote: string; meetingId?: string; turnId?: string }>;
  externalSource?: string;
  reminderSyncWarning?: string;
  revision?: number;
}

export interface ResearchNote {
  id: string;
  projectId?: string;
  title: string;
  body?: string;
  tags?: string[];
  updatedAt?: string;
}

export interface KnowledgeRecordSummary {
  id: string;
  kind?: string;
  title?: string;
  statement?: string;
  status?: string;
  source_health?: string;
  updated_at?: string;
}

export interface ProjectGraphNode {
  id: string;
  label: string;
  kind: string;
  knowledge?: { body: string; sources: { paper_id?: string; health: string }[] };
}

export interface ProjectGraph {
  nodes: ProjectGraphNode[];
  edges: { source: string; target: string; kind: string }[];
}

export function fetchProjectGraph(projectId: string): Promise<ProjectGraph> {
  return requestJSON<ProjectGraph>(`/api/research/projects/${encodeURIComponent(projectId)}/graph`)
    .then(graph => ({ nodes: graph.nodes ?? [], edges: graph.edges ?? [] }));
}

export function createProject(input: { name: string }): Promise<ResearchProject> {
  return requestJSON<ResearchProject>("/api/research/projects", {
    method: "POST",
    body: input,
  });
}

export function normalizePaper(paper: ResearchPaper): ResearchPaper {
  const markdown = paper.markdown_source;
  return {
    ...paper,
    venue: paper.venue || paper.publication_title,
    arxiv_id: paper.arxiv_id || paper.arxiv,
    markdown_source: markdown && { ...markdown, available: markdown.available ?? !!markdown.sha256 },
  };
}

export function fetchPapers(projectId?: string, signal?: AbortSignal): Promise<ResearchPaper[]> {
  const qs = projectId ? `?project=${encodeURIComponent(projectId)}` : "";
  return requestJSON<ResearchPaper[]>(`/api/research/papers${qs}`, { signal }).then((data) =>
    Array.isArray(data) ? data.map(normalizePaper) : []
  );
}

export function fetchPaperDetail(paperId: string, signal?: AbortSignal): Promise<ResearchPaper> {
  return requestJSON<ResearchPaper>(`/api/research/papers/${encodeURIComponent(paperId)}`, { signal }).then(normalizePaper);
}

// Annotation PUT replaces the entire record, including the PDF text anchor.
// Pin writes to the revision the editor opened against, even for a new note.
export function savePaperAnnotation(paperId: string, revision: number, note: string,
  target: PaperAnnotation | number): Promise<PaperAnnotation> {
  const adding = typeof target === "number";
  if (!Number.isSafeInteger(revision) || revision < 1 || (!adding && !target.id)) {
    return Promise.reject(new Error("Missing annotation identity or paper revision"));
  }
  const path = `/api/research/papers/${encodeURIComponent(paperId)}/annotations`;
  const suffix = adding ? "" : "/" + encodeURIComponent(target.id);
  return requestJSON<PaperAnnotation>(`${path}${suffix}?revision=${revision}`, {
    method: adding ? "POST" : "PUT",
    body: adding ? { kind: "note", page: target, note } : { ...target, note },
  });
}

export function updatePaperReading(paper: ResearchPaper, changes: { tags: string[] } | { status: NonNullable<ResearchPaper["status"]> }) {
  return requestJSON<ResearchPaper>(`/api/research/papers/${encodeURIComponent(paper.id)}`, {
    method: "PATCH",
    body: { revision: paper.revision, ...changes },
  }).then(normalizePaper);
}

export function fetchPaperBibTeX(paperId: string) {
  return requestJSON<string>(`/api/research/papers/${encodeURIComponent(paperId)}/bibtex?current=true`);
}

export function addPaperToProject(paper: ResearchPaper, projectId: string): Promise<ResearchPaper> {
  const memberships = paper.project_ids ?? [];
  if (memberships.includes(projectId)) return Promise.resolve(paper);
  return requestJSON<ResearchPaper>(`/api/research/papers/${encodeURIComponent(paper.id)}`, {
    method: "PATCH",
    body: { revision: paper.revision, project_ids: [...memberships, projectId] },
  });
}

export interface PaperRemovalImpact {
  title: string;
  revision: number;
  confirmation: string;
  hasPDF: boolean;
  hasMarkdown: boolean;
  annotations: number;
  relatedTasks: number;
  projects: { name: string; wikiPages: number; archivedWikiPages: number }[];
}

export function previewPaperRemoval(paperId: string): Promise<PaperRemovalImpact> {
  return requestJSON<PaperRemovalImpact>(`/api/research/papers/${encodeURIComponent(paperId)}/removal`);
}

export function removePaper(paperId: string, impact: PaperRemovalImpact): Promise<void> {
  const params = new URLSearchParams({
    revision: String(impact.revision),
    confirmation: impact.confirmation,
  });
  return requestJSON<void>(`/api/research/papers/${encodeURIComponent(paperId)}/removal?${params}`, {
    method: "DELETE",
  });
}

export function fetchPaperBody(paperId: string, signal?: AbortSignal): Promise<{ markdown?: string; content?: string; text?: string }> {
  return requestJSON<string | { markdown?: string; content?: string; text?: string }>(
    `/api/research/papers/${encodeURIComponent(paperId)}/body`, { signal }
  ).then(body => typeof body === "string" ? { markdown: body } : body);
}

export function taskEndpoint(projectId: string) {
  return (projectId ? "/api/research/projects/" + encodeURIComponent(projectId) : "/api/research") + "/tasks";
}

export function fetchProjectTasks(projectId: string): Promise<ResearchTask[]> {
  return requestJSON<ResearchTask[]>(
    taskEndpoint(projectId)
  ).then((data) => (Array.isArray(data) ? data : []));
}

export function createProjectTask(
  projectId: string,
  input: Partial<ResearchTask> & {title: string; idempotencyKey?: string}
): Promise<ResearchTask> {
  return requestJSON<ResearchTask>(
    taskEndpoint(projectId),
    { method: "POST", body: { status: "open", ...input } }
  );
}

export function updateProjectTask(
  projectId: string,
  taskId: string,
  input: Partial<ResearchTask> & { revision: number }
): Promise<ResearchTask> {
  return requestJSON<ResearchTask>(
    taskEndpoint(projectId) + "/" + encodeURIComponent(taskId),
    { method: "PATCH", body: input }
  );
}

export function fetchProjectNotes(projectId: string, signal?: AbortSignal): Promise<ResearchNote[]> {
  return requestJSON<ResearchNote[]>(
    `/api/research/projects/${encodeURIComponent(projectId)}/notes`, { signal }
  ).then((data) => (Array.isArray(data) ? data : []));
}

export function summarizeSourceHealth(health: string[]) {
  return health.find(state => ["missing", "broken", "unreadable"].includes(state))
    || health.find(state => ["changed", "stale", "invalidLocator"].includes(state))
    || health.find(state => state !== "fresh") || health[0];
}

export function fetchKnowledgeRecords(projectId: string): Promise<KnowledgeRecordSummary[]> {
  interface Entry {
    record: { fields: KnowledgeRecordSummary; body?: string };
    path: string;
    status: string;
    health?: string[];
  }
  return requestJSON<{ records?: KnowledgeRecordSummary[] } | (KnowledgeRecordSummary | Entry)[]>(
    `/api/research/knowledge/records?project=${encodeURIComponent(projectId)}`, { trusted: true }
  ).then(data => {
    const rows = Array.isArray(data) ? data : data?.records || [];
    return rows.flatMap(row => {
      if (!("record" in row)) return [row];
      if (row.status === "archived" || !(row.path.endsWith(".md") || typeof row.record.body === "string")) return [];
      return [{ ...row.record.fields, statement: row.record.body, status: row.status, source_health: summarizeSourceHealth(row.health ?? []) }];
    });
  });
}
