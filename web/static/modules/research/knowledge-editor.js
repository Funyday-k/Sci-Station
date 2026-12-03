import {text as t} from "./workspace-state.js";
import {el} from "./workspace-ui.js";
import {claimAttributionChoices, claimParts, draftProvenance} from "./knowledge-labels.js";
import {control, disclosure, field, healthBadge, isClaim, passageMarkup, recordId, relationName} from "./knowledge-content.js";

const option = (value, label) => el("option", {value}, label);
const input = (value = "", attrs = {}) => el("input", {value, ...attrs});
const area = (value = "", attrs = {}) => el("textarea", {rows: 3, ...attrs}, value);

function choice(options, value) {
  const select = el("select", {}, options.map(([key, label]) => option(key, label)));
  select.value = value;
  return select;
}

function sourceFields(source, opts, remove) {
  const representation = choice([["pdf", "PDF"], ["markdown", "Markdown"]], source.representation || "pdf");
  const filePath = input(source.path, {required: true, placeholder: "library/pdf/…"});
  const digest = input(source.sha256, {required: true, pattern: "[0-9a-f]{64}", spellcheck: "false"});
  const paper = input(source.paper_id);
  const quote = area(source.quote, {rows: 2});
  const page = input(source.locator?.page, {type: "number", min: "1", step: "1", required: true});
  const label = input(source.locator?.label);
  const line = value => input(value, {type: "number", min: "1", step: "1", required: true});
  const lineStart = line(source.locator?.start_line);
  const lineEnd = line(source.locator?.end_line);
  const heading = input(source.locator?.heading);
  const pdf = el("div", {class: "knowledge-pair"},
    field(t("物理页码", "Physical page"), page), field(t("页码标签（可选）", "Printed page label (optional)"), label));
  const markdown = el("div", {class: "knowledge-stack"}, el("div", {class: "knowledge-pair"},
    field(t("起始行", "First line"), lineStart), field(t("结束行（含）", "Last line (inclusive)"), lineEnd)),
    field(t("标题（可选）", "Heading (optional)"), heading));
  const output = el("div", {class: "knowledge-stack", role: "status"});
  const pdfLocator = () => ({page: Number(page.value), ...(label.value && {label: label.value})});
  const mdLocator = () => ({
    start_line: Number(lineStart.value), end_line: Number(lineEnd.value), ...(heading.value && {heading: heading.value})
  });
  function read() {
    const pdfSource = representation.value === "pdf";
    const locator = {...source.locator, ...(pdfSource ? pdfLocator() : mdLocator())};
    for (const key of pdfSource ? ["start_line", "end_line", "heading"] : ["page", "label"]) delete locator[key];
    if (!label.value) delete locator.label;
    if (!heading.value) delete locator.heading;
    const value = {...source, representation: representation.value, path: filePath.value.trim(),
      sha256: digest.value.trim(), locator};
    if (paper.value.trim()) value.paper_id = paper.value.trim();
    else delete value.paper_id;
    if (quote.value) value.quote = quote.value === initialQuote ? source.quote : quote.value;
    else delete value.quote;
    return value;
  }
  const initialQuote = quote.value;
  let revision = 0;
  function changed() {
    revision++;
    bind.disabled = false;
    output.replaceChildren();
  }
  function updateLocator() {
    const pdfSource = representation.value === "pdf";
    pdf.hidden = !pdfSource;
    markdown.hidden = pdfSource;
    page.disabled = !pdfSource;
    label.disabled = !pdfSource;
    lineStart.disabled = pdfSource;
    lineEnd.disabled = pdfSource;
    heading.disabled = pdfSource;
    filePath.placeholder = pdfSource ? "library/pdf/…" : "workspaces/…";
  }
  const bind = control(t("读取定位并获取文件摘要", "Read location and capture digest"), async () => {
    const fields = representation.value === "pdf" ? [filePath, page] : [filePath, lineStart, lineEnd];
    if (!fields.every(control => control.reportValidity())) return;
    const candidate = read();
    delete candidate.sha256;
    if (candidate.representation === "markdown" && candidate.locator.start_line > candidate.locator.end_line) {
      output.textContent = t("结束行必须大于或等于起始行。", "The last line must be at or after the first line.");
      return;
    }
    const ticket = ++revision;
    bind.disabled = true;
    output.textContent = t("正在读取已授权的本地来源…", "Reading the authorized local source…");
    try {
      const result = await opts.previewSource(candidate);
      if (!result || !output.isConnected || ticket !== revision) return;
      if (result.sha256 && result.health === "fresh") digest.value = result.sha256;
      output.replaceChildren(healthBadge(result.health), ...passageMarkup(result).filter(Boolean));
    } catch (error) {
      if (output.isConnected && ticket === revision) output.textContent = error.message;
    } finally {
      if (ticket === revision) bind.disabled = false;
    }
  }, {kind: "button secondary small"});
  const pick = choice([["", t("选择项目论文的 PDF", "Select a project paper PDF")],
    ...opts.papers.filter(item => item.has_pdf).map(item => [item.id, item.title])], "");
  pick.onchange = () => {
    if (!pick.value) return;
    const selected = opts.papers.find(item => item.id === pick.value);
    representation.value = "pdf";
    filePath.value = "library/pdf/" + selected.id + ".pdf";
    paper.value = selected.id;
    digest.value = selected.file_sha256 || "";
    page.value = "";
    label.value = "";
    quote.value = "";
    updateLocator();
    changed();
    page.focus();
  };
  const root = el("fieldset", {class: "knowledge-source-editor knowledge-stack"},
    el("legend", {}, t("本地来源定位", "Local source locator")),
    pick.options.length > 1 && field(t("项目论文", "Project paper"), pick),
    el("div", {class: "knowledge-pair"}, field(t("文件类型", "File type"), representation),
      field(t("论文编号（可选）", "Paper ID (optional)"), paper)),
    field(t("相对研究根目录的文件路径", "Path relative to the Research Root"), filePath),
    pdf, markdown,
    field(t("选段引文（可选）", "Quotation (optional)"), quote),
    field(t("文件 SHA-256", "File SHA-256"), digest),
    el("div", {class: "knowledge-inline"}, bind, control(t("移除来源", "Remove source"), remove, {kind: "button ghost small"})),
    output);
  root.addEventListener("input", changed);
  representation.addEventListener("change", updateLocator);
  updateLocator();
  return {root, read};
}

function claimEditor(base, seed, opts) {
  const existing = base?.record;
  const record = existing || seed || {fields: {}};
  const fields = record.fields;
  const title = input(fields.title, {required: true, autofocus: true});
  const originLabels = {
    source_statement: t("原文陈述", "Author statement"),
    reader_inference: t("读者推断", "Reader inference"),
    model_inference: t("模型推断", "Model inference")
  };
  const origin = el("select");
  function setAttribution(context) {
    const {values, selected} = claimAttributionChoices(context);
    origin.replaceChildren(...values.map(value => option(value, originLabels[value])));
    origin.value = selected;
  }
  setAttribution(fields);
  const parts = claimParts(record.body);
  const statement = area(parts.statement, {required: true, rows: 5});
  const initialStatement = statement.value;
  const conditions = area(parts.conditions);
  const initialConditions = conditions.value;
  const aliases = area((fields.aliases || []).join("\n"), {rows: 2});
  const initialAliases = aliases.value;
  const sources = [];
  const sourceList = el("div", {class: "knowledge-stack"});
  function addSource(source = {}) {
    const editor = sourceFields(source, opts, () => {
      const index = sources.indexOf(editor);
      sources.splice(index, 1);
      editor.root.remove();
      (sources[index]?.root.querySelector("select") || addButton).focus();
    });
    sources.push(editor);
    sourceList.append(editor.root);
    return editor;
  }
  const addButton = control(t("添加本地来源", "Add local source"), () => {
    addSource().root.querySelector("select").focus();
  }, {kind: "button secondary small", glyph: "plus"});
  for (const source of fields.sources || []) addSource(source);
  const content = [
    field(t("标题", "Title"), title),
    field(t("声明归属", "Attribution"), origin),
    field(t("声明（Markdown）", "Statement (Markdown)"), statement),
    field(t("适用条件（可选）", "Conditions (optional)"), conditions),
    seed?.sourceHint && el("p", {class: "knowledge-muted"}, seed.sourceHint),
    sourceList, el("div", {}, addButton),
    disclosure(t("别名", "Aliases"), field(t("每行一个别名", "One alias per line"), aliases))
  ];
  function collect(nextFields) {
    const provenance = draftProvenance(nextFields.provenance, origin.value);
    const values = {...nextFields, kind: "claim", title: title.value,
      claim_origin: origin.value === "source_statement" ? "source_statement" : "inference",
      provenance, sources: sources.map(source => source.read())};
    if (aliases.value !== initialAliases) values.aliases = aliases.value.split("\n").filter(alias => alias.trim());
    const body = statement.value === initialStatement && conditions.value === initialConditions
      ? record.body || ""
      : statement.value + (conditions.value ? "\n\n## Conditions\n\n" + conditions.value : "");
    return {fields: values, body};
  }
  return {content, collect, rebase: incoming => setAttribution({...incoming,
    claim_origin: origin.value === "source_statement" ? "source_statement" : "inference"})};
}

function relationEditor(base, records) {
  const fields = base?.record.fields || {};
  const type = choice(["related", "supports"].map(key => [key, relationName(key)]), fields.type || "supports");
  const candidates = records.filter(entry => isClaim(entry) && entry.status === "accepted");
  const payloadKey = endpoint => endpoint ? endpoint.id + "@" + endpoint.payload_sha256 : "";
  function endpointSelect(key) {
    const previous = fields[key];
    const ids = [["", t("选择已接受声明", "Select an accepted claim")]];
    for (const entry of candidates) ids.push([payloadKey({id: recordId(entry), payload_sha256: entry.payload_sha256}), entry.record.fields.title]);
    const stored = payloadKey(previous);
    if (stored && !ids.some(([id]) => id === stored)) {
      const title = records.find(entry => recordId(entry) === previous.id.toLowerCase())?.record.fields.title || previous.id;
      ids.push([stored, title + " · " + t("已保存的版本", "Saved revision")]);
    }
    const select = choice(ids, stored);
    select.required = true;
    return select;
  }
  const source = endpointSelect("source"), target = endpointSelect("target");
  const endpointFrom = (select, previous) => {
    const [id, payload_sha256] = select.value.split("@");
    return {...previous, id, payload_sha256};
  };
  return {
    content: [
      field(t("关系类型", "Relation type"), type),
      field(t("起点声明", "Source claim"), source),
      field(t("目标声明", "Target claim"), target),
      !candidates.length && el("p", {class: "knowledge-muted"},
        t("先审核声明，再创建关系。", "Accept claims before adding a relation."))
    ],
    collect: nextFields => ({fields: {...nextFields, type: type.value,
      source: endpointFrom(source, nextFields.source), target: endpointFrom(target, nextFields.target)}})
  };
}

export function knowledgeEditor({base, seed, claim, records, papers, previewSource}) {
  return claim ? claimEditor(base, seed, {papers, previewSource}) : relationEditor(base, records);
}
