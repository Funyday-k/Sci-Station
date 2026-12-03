export function claimOriginLabel(fields, text) {
  if (fields.claim_origin === "source_statement") return text("原文陈述", "Author statement");
  if (fields.claim_origin !== "inference") return "";
  return fields.provenance?.origin === "model" ? text("模型推断", "Model inference") : text("读者推断", "Reader inference");
}

export function claimParts(body = "") {
  // The editor uses this Markdown heading for an explicit conditions section.
  const marker = /\r?\n\r?\n## Conditions\r?\n\r?\n/g;
  const sections = [...body.matchAll(marker)];
  const last = sections.at(-1);
  if (last) {
    const conditions = body.slice(last.index + last[0].length);
    return {statement: body.slice(0, last.index), conditions};
  }
  return {statement: body, conditions: ""};
}

// Primary atoms have a Markdown path. Immutable history uses a YAML
// envelope for both record kinds, and an accepted atom has a nonempty body.
export const isClaim = entry => entry.path.endsWith(".md") || typeof entry.record.body === "string";

export function claimAttributionChoices(fields) {
  const inference = fields.provenance?.origin === "model" ? "model_inference" : "reader_inference";
  return {
    values: ["source_statement", ...(fields.provenance ? [inference] : ["reader_inference", "model_inference"])],
    selected: fields.claim_origin === "source_statement" ? "source_statement" : inference
  };
}

export function draftProvenance(provenance, attribution) {
  return provenance || {origin: attribution === "model_inference" ? "model" : "manual"};
}

export function reviewSources(record) {
  // Relations may have a custom extension named "sources".
  return typeof record.body === "string" && Array.isArray(record.fields.sources) ? record.fields.sources : [];
}

export function unavailableVerifiedPassage(source, snapshotHealth, httpStatus) {
  if (httpStatus !== 400 || snapshotHealth !== "fresh") return false;
  const name = source.path.split("/").at(-1);
  if (source.representation === "pdf") return !/\.pdf$/i.test(name);
  return source.representation === "markdown" && !/\.(?:md|markdown)$/i.test(name);
}
