import { requestJSON } from "@/bridge/api-client";
import type { ResearchProject } from "@/bridge/studio-api";

export interface PaperAnnotation {
  id: string;
  page?: number;
  selected_text?: string;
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
  abstract?: string;
  project_ids?: string[];
  has_pdf?: boolean;
  file_sha256?: string;
  revision?: number;
  markdown_source?: { available?: boolean; path?: string; status?: string };
  annotations?: PaperAnnotation[];
  updated_at?: string;
}

export interface ResearchTask {
  id: string;
  projectId?: string;
  title: string;
  description?: string;
  status: string;
  priority?: string;
  dueDate?: string;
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
}

export function createProject(input: { name: string }): Promise<ResearchProject> {
  return requestJSON<ResearchProject>("/api/research/projects", {
    method: "POST",
    body: input,
  });
}

export function fetchPapers(projectId?: string): Promise<ResearchPaper[]> {
  const qs = projectId ? `?project=${encodeURIComponent(projectId)}` : "";
  return requestJSON<ResearchPaper[]>(`/api/research/papers${qs}`).then((data) =>
    Array.isArray(data) ? data : []
  );
}

export function fetchPaperDetail(paperId: string): Promise<ResearchPaper> {
  return requestJSON<ResearchPaper>(`/api/research/papers/${encodeURIComponent(paperId)}`);
}

export function fetchPaperBody(paperId: string): Promise<{ markdown?: string; content?: string; text?: string }> {
  return requestJSON<{ markdown?: string; content?: string; text?: string }>(
    `/api/research/papers/${encodeURIComponent(paperId)}/body`
  );
}

export function fetchProjectTasks(projectId: string): Promise<ResearchTask[]> {
  return requestJSON<ResearchTask[]>(
    `/api/research/projects/${encodeURIComponent(projectId)}/tasks`
  ).then((data) => (Array.isArray(data) ? data : []));
}

export function createProjectTask(
  projectId: string,
  input: { title: string; status?: string }
): Promise<ResearchTask> {
  return requestJSON<ResearchTask>(
    `/api/research/projects/${encodeURIComponent(projectId)}/tasks`,
    { method: "POST", body: { status: "todo", ...input } }
  );
}

export function fetchProjectNotes(projectId: string): Promise<ResearchNote[]> {
  return requestJSON<ResearchNote[]>(
    `/api/research/projects/${encodeURIComponent(projectId)}/notes`
  ).then((data) => (Array.isArray(data) ? data : []));
}

export function fetchKnowledgeRecords(projectId: string): Promise<KnowledgeRecordSummary[]> {
  return requestJSON<{ records?: KnowledgeRecordSummary[] } | KnowledgeRecordSummary[]>(
    `/api/research/knowledge/records?project=${encodeURIComponent(projectId)}`,
    { trusted: true }
  ).then((data) => {
    if (Array.isArray(data)) return data;
    return Array.isArray(data?.records) ? data.records : [];
  });
}
