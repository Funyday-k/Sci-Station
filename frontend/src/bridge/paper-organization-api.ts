import { requestJSON } from "./api-client";
import { normalizePaper, type ResearchPaper } from "./research-api";

export type PaperOrganizationMode = "tags" | "projects";

export interface PaperOrganizationPatch {
  add: string[];
  remove: string[];
  rename?: { from: string; to: string };
}

export function organizePaper(paper: ResearchPaper, mode: PaperOrganizationMode, patch: PaperOrganizationPatch) {
  const field = mode === "tags" ? "tags" : "project_ids";
  const prior = paper[field] ?? [];
  const { rename } = patch;
  if (rename && rename.from !== rename.to && prior.includes(rename.from) && prior.includes(rename.to)) {
    return Promise.reject(new Error("The destination tag is already attached to this paper"));
  }
  const renamed = rename ? prior.map(value => value === rename.from ? rename.to : value) : prior;
  const next = [...new Set([...renamed.filter(value => !patch.remove.includes(value)), ...patch.add])];
  if (next.length === prior.length && next.every((value, index) => value === prior[index])) return Promise.resolve(paper);
  if (!Number.isSafeInteger(paper.revision) || !paper.revision || paper.revision < 1) {
    return Promise.reject(new Error("Missing paper revision"));
  }
  const detachedCore = mode === "projects" && paper.core_project_ids?.some(id => patch.remove.includes(id));
  return requestJSON<ResearchPaper>(`/api/research/papers/${encodeURIComponent(paper.id)}`, {
    method: "PATCH",
    body: {
      revision: paper.revision,
      [field]: next,
      ...(detachedCore && { core_project_ids: paper.core_project_ids?.filter(id => !patch.remove.includes(id)) }),
    },
  }).then(normalizePaper);
}
