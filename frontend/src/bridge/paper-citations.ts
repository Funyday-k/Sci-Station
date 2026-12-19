import { requestJSON } from "./api-client";
import { normalizePaper, type ResearchPaper } from "./research-api";

export const citationFormats = {
  bibtex: "BibTeX", ris: "RIS", apa: "APA", gb7714: "GB/T 7714", mla: "MLA", chicago: "Chicago", ieee: "IEEE",
} as const;
export type CitationFormat = keyof typeof citationFormats;
export type PreviewFormat = CitationFormat | "original";
export type CitationSource = "library" | "inspire" | "arxiv" | "crossref";

export interface CitationPreferences {
  format: CitationFormat;
  sourceKey: boolean;
  rule: string;
}
export const defaultCitations: CitationPreferences = { format: "bibtex", sourceKey: true, rule: "{author}{year}{shorttitle}" };
export const citationPreferenceKey = "sci-station.library.citations.v1";

export function validKeyRule(rule: string): boolean {
  if (!rule || rule.length > 40 || !rule.startsWith("{")) return false;
  const fields = new Set<string>();
  let length = 0;
  for (const [piece, raw] of rule.matchAll(/[._:-]?\{(author|year|title|shorttitle|journal)\}/g)) {
    const field = raw === "shorttitle" ? "title" : raw;
    if (fields.has(field)) return false;
    fields.add(field);
    length += piece.length;
  }
  return length === rule.length;
}

export function readCitationPreferences(): CitationPreferences {
  try {
    const stored = JSON.parse(localStorage.getItem(citationPreferenceKey) || "null");
    if (stored && typeof stored.sourceKey === "boolean" && typeof stored.rule === "string" &&
      validKeyRule(stored.rule) && typeof stored.format === "string" && Object.hasOwn(citationFormats, stored.format)) return stored;
  } catch { /* A disabled or damaged store still allows citation previews. */ }
  return defaultCitations;
}

export function citekeyMode(preferences = readCitationPreferences()) {
  return preferences.sourceKey ? "source" : preferences.rule;
}

export interface CitationPreview {
  source: CitationSource;
  source_key?: string;
  revision: number;
  suggested_key: string;
  formats: Partial<Record<PreviewFormat, string>>;
  confirmations: Partial<Record<PreviewFormat, string>>;
}

function paperPath(id: string) { return "/api/research/papers/" + encodeURIComponent(id); }

export async function previewCitations(id: string, revision: number, source: CitationSource, mode: string, signal: AbortSignal) {
  const data = await requestJSON<CitationPreview>(paperPath(id) + "/citation", {
    method: "POST", body: { revision, source, citekey_mode: mode }, signal,
  });
  if (data?.revision !== revision || data.source !== source || !data.formats || !data.confirmations) {
    throw new Error("Mismatched citation preview");
  }
  return data;
}

export function saveCitekey(id: string, revision: number, key: string) {
  return requestJSON<ResearchPaper>(paperPath(id), {
    method: "PATCH", body: { revision, citekey: key },
  }).then(normalizePaper);
}

interface ExportResult { saved?: boolean; browser_download?: boolean; text?: string }

function finishExport(result: ExportResult, format: PreviewFormat, text = result.text) {
  if (result.saved === true) return "saved";
  if (result.saved === false) return "cancelled";
  if (result.browser_download !== true || !text) throw new Error("Missing export data");
  const ext = format === "bibtex" || format === "original" ? "bib" : format === "ris" ? "ris" : "txt";
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  link.href = url;
  link.download = "references." + ext;
  document.body.append(link);
  try { link.click(); } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return "download";
}

export async function saveCitation(id: string, preview: CitationPreview, format: PreviewFormat, signal: AbortSignal) {
  const text = preview.formats[format];
  const confirmation = preview.confirmations[format];
  if (!text || !confirmation) throw new Error("Missing citation preview");
  const result = await requestJSON<ExportResult>(paperPath(id) + "/citation/save", {
    method: "POST", body: { revision: preview.revision, format, text, confirmation }, signal,
  });
  return signal.aborted ? "cancelled" : finishExport(result, format, text);
}

export async function exportCitations(papers: readonly ResearchPaper[], format: CitationFormat, signal: AbortSignal) {
  const result = await requestJSON<ExportResult>("/api/research/papers/citations/export", {
    method: "POST", body: { papers: papers.map(({ id, revision }) => ({ id, revision })), format }, signal,
  });
  return signal.aborted ? "cancelled" : finishExport(result, format);
}
