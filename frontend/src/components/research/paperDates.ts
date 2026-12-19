import type { ResearchPaper } from "@/bridge/research-api";

export function validPaperDate(value: string) {
  if (!/^\d{4}(-\d{2}(-\d{2})?)?$/.test(value) || value.startsWith("0000")) return false;
  const full = value.length === 4 ? value + "-01-01" : value.length === 7 ? value + "-01" : value;
  const instant = new Date(full + "T00:00:00Z");
  return Number.isFinite(instant.valueOf()) && instant.toISOString().slice(0, 10) === full;
}

// A DOI can identify a preprint. Neither the local edit timestamp nor the
// first-submission year describes the most recent source revision.
export function paperDate(paper: ResearchPaper): { kind: "published" | "updated"; value: string } {
  const published = paper.published_date?.trim() || "";
  const source = paper.source_updated_date?.trim() || "";
  const type = paper.item_type?.trim().toLowerCase() || "";
  const preprint = ["preprint", "posted-content", "pending-publication", "unpublished", "working-paper"].includes(type);
  const issued = paper.publication_title?.trim() || paper.venue?.trim() ||
    /^(?:journal|article|conference|proceedings|book|monograph|thesis|dissertation)(?:-|$)/.test(type);
  if (validPaperDate(published)) return { kind: "published", value: published };
  if (validPaperDate(source)) return { kind: "updated", value: source };
  if (issued && !preprint) {
    const year = String(paper.year || "");
    return { kind: "published", value: validPaperDate(year) ? year : "" };
  }
  return { kind: "updated", value: "" };
}
