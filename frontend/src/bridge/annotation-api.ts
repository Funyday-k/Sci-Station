import { requestJSON } from "./api-client";
import { savePaperAnnotation, type PaperAnnotation } from "./research-api";

function path(paper: string, revision: number, id?: string) {
  if (!paper || !Number.isSafeInteger(revision) || revision <= 0) throw new Error("Missing paper identity or revision");
  return "/api/research/papers/" + encodeURIComponent(paper) + "/annotations" +
    (id ? "/" + encodeURIComponent(id) : "") + "?revision=" + revision;
}

export function annotationOperation() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function writePdfMark(paper: string, revision: number, mark: PaperAnnotation, operation?: string) {
  if (mark.id) return savePaperAnnotation(paper, revision, mark.note ?? "", mark);
  if (!operation) throw new Error("Missing annotation operation");
  const { id, created_at, ...body } = mark;
  return requestJSON<PaperAnnotation>(path(paper, revision), {method: "POST", body, headers: {"Idempotency-Key": operation}});
}

export function deletePdfMark(paper: string, revision: number, id: string) {
  if (!id) throw new Error("Missing annotation identity");
  return requestJSON<void>(path(paper, revision, id), {method: "DELETE"});
}
