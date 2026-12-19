import { requestJSON } from "./api-client";
import { normalizePaper, type ResearchPaper } from "./research-api";

export interface SourcePreview {
  source: string;
  source_update: string;
  source_preview: string;
  fields: Partial<ResearchPaper>;
  required?: string[];
  publication_group?: string[];
}

export type PaperCollections = Record<string, { name: string; parent_id?: string }>;

const library = "/api/research/papers";

export async function fetchPaperCollections(signal: AbortSignal) {
  const result = await requestJSON<{ collections: PaperCollections }>(library + "/organization", { signal });
  return result.collections ?? {};
}

export function paperIdentifiers(paper: ResearchPaper) {
  const doi = paper.doi?.trim();
  const alias = doi?.match(/^10\.48550\/arxiv\.(.+)$/i)?.[1];
  const arxiv = paper.arxiv || paper.arxiv_id || alias;
  const sources = [];
  if (arxiv) sources.push({ label: "arXiv", identifier: "arxiv:" + arxiv.replace(/v\d+$/i, "") });
  if (doi && !alias) sources.push({ label: "Crossref", identifier: "doi:" + doi });
  if (paper.inspire_id) sources.push({ label: "INSPIRE", identifier: "inspire:" + paper.inspire_id });
  return sources;
}

export function previewPaperSource(paper: ResearchPaper, identifier: string, signal: AbortSignal) {
  const query = new URLSearchParams({ paper: paper.id, revision: String(paper.revision) });
  return requestJSON<SourcePreview>(library + "/preview?" + query, {
    method: "POST", body: { identifier }, signal,
  });
}

export function patchPaperMetadata(paper: ResearchPaper, changes: Record<string, unknown>) {
  return requestJSON<ResearchPaper>(library + "/" + encodeURIComponent(paper.id), {
    method: "PATCH", body: { ...changes, revision: paper.revision },
  }).then(normalizePaper);
}
