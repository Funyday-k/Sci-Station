import {RoundtableIcons} from "../shared/ui-icons.js";
import {navigation, text as t} from "./workspace-state.js";
import {el} from "./workspace-ui.js";
import {claimOriginLabel, claimParts, isClaim, unavailableVerifiedPassage} from "./knowledge-labels.js";

export const recordId = entry => entry?.record?.fields?.id?.toLowerCase();
export {isClaim};
export const categoryOf = entry => entry.status === "archived" ? "archived" : isClaim(entry) ? "claims" : "relations";

export function control(label, click, {kind = "button secondary", glyph, focus, disabled, iconOnly = false} = {}) {
  const button = el("button", {
    type: "button", class: kind, "data-knowledge-focus": focus, disabled,
    "aria-label": iconOnly ? label : null, title: iconOnly ? label : null
  }, glyph && RoundtableIcons.iconNode(glyph), !iconOnly && label);
  button.addEventListener("click", click);
  return button;
}

export function field(label, input, help = "") {
  return el("label", {class: "knowledge-field"}, el("span", {}, label), input,
    help && el("small", {class: "knowledge-muted"}, help));
}

export function emptyRow(message) {
  return el("p", {class: "empty-row"}, message);
}

export function badge(label, tone) {
  return el("span", {class: tone ? "status-badge status-badge--" + tone : "badge"}, label);
}

export const relationName = type => type === "supports" ? t("支持", "Supports") : t("相关", "Related");

export function statusBadge(status) {
  switch (status) {
    case "accepted": return badge(t("已接受", "Accepted"), "success");
    case "needs_re_review": return badge(t("待复审", "Re-review required"), "warning");
    case "archived": return badge(t("已归档", "Archived"));
    default: return badge(t("草稿", "Draft"), "accent");
  }
}

export function healthBadge(status) {
  switch (status) {
    case "fresh": return badge(t("来源有效", "Fresh"), "success");
    case "changed": return badge(t("来源已变化", "Source changed"), "warning");
    case "missing": return badge(t("来源缺失", "Source missing"), "danger");
    case "unreadable": return badge(t("来源不可读", "Source unreadable"), "danger");
    case "invalidLocator": return badge(t("定位无效", "Invalid locator"), "warning");
    default: return badge(t("未检查", "Unchecked"));
  }
}

export function originBadge(record, claim) {
  return badge(claim ? claimOriginLabel(record.fields, t) : relationName(record.fields.type));
}

export function recordTitle(entry, records) {
  const fields = entry.record.fields;
  if (isClaim(entry)) return fields.title;
  return ["source", "target"].map(key => {
    const id = fields[key]?.id?.toLowerCase();
    return records.find(candidate => recordId(candidate) === id)?.record.fields.title || id;
  }).join(" → ");
}

export function claimBody(record) {
  const {statement, conditions} = claimParts(record.body);
  return [
    section(t("声明", "Statement"), el("p", {class: "knowledge-prose"}, statement)),
    section(t("适用条件", "Conditions"), conditions
      ? el("p", {class: "knowledge-prose"}, conditions)
      : el("p", {class: "knowledge-muted"}, t("未填写独立条件。", "No separate conditions specified.")))
  ];
}

export function section(title, ...content) {
  return el("section", {class: "knowledge-section"}, el("h3", {}, title), content);
}

function locatorLabel(source) {
  const loc = source.locator ?? {};
  if (source.representation === "pdf") {
    return t("PDF 物理页 ", "PDF physical page ") + loc.page + (loc.label ? " · " + loc.label : "");
  }
  return t("Markdown 行 ", "Markdown lines ") + loc.start_line + "–" + loc.end_line + (loc.heading ? " · " + loc.heading : "");
}

export function passageMarkup(result) {
  return [
    result.text && el("blockquote", {class: "knowledge-passage"}, result.text),
    result.truncated && el("p", {class: "knowledge-muted"}, t("仅显示该位置的开头。", "Showing the beginning of this location.")),
    result.health === "fresh" && !result.text && el("p", {class: "knowledge-muted"},
      t("当前定位有效，但无可预览的文本。", "The location is valid. Text preview is unavailable."))
  ];
}

function readerLink(source, project) {
  if (source.representation !== "pdf") return null;
  const id = source.paper_id || /^library\/pdf\/([A-Za-z0-9]+)\.pdf$/.exec(source.path)?.[1];
  if (!id) return null;
  return el("a", {class: "action-link", href: navigation.route("/reader", {
    project, paper: id, page: source.locator.page, fingerprint: source.sha256
  })}, t("打开 PDF 对应页", "Open PDF page"));
}

export function sourceRows(record, health, {project, previewSource, onInspection}) {
  const sources = record.fields.sources || [];
  if (!sources.length) return el("p", {class: "knowledge-muted"},
    t("尚未附加本地来源。", "No local source is attached."));
  return sources.map((source, index) => {
    const badgeHost = el("span", {}, healthBadge(health?.[index]));
    const output = el("div", {class: "knowledge-stack", role: "status"});
    const inspect = async () => {
      if (!output.isConnected || preview.disabled) return;
      preview.disabled = true;
      onInspection?.(index, "pending");
      output.replaceChildren(t("正在读取…", "Reading…"));
      try {
        const result = await previewSource(source);
        if (!result || !output.isConnected) return;
        onInspection?.(index, result.health);
        badgeHost.replaceChildren(healthBadge(result.health));
        output.replaceChildren(...passageMarkup(result).filter(Boolean));
        if (result.health !== "fresh") output.textContent = t("当前来源与审核引用不一致或无法读取。", "The reviewed reference is unavailable at this location.");
      } catch (error) {
        if (output.isConnected) {
          if (onInspection && unavailableVerifiedPassage(source, health?.[index], error.status)) {
            onInspection(index, "fresh");
            output.textContent = t(
              "此文件格式无法预览文本。接受审核时会重新核对来源。",
              "Text preview is unavailable for this file format. The source will be checked again on acceptance.");
          } else {
            onInspection?.(index, "error");
            output.textContent = error.message;
          }
        }
      } finally {
        preview.disabled = false;
      }
    };
    const preview = control(t("读取本地选段", "Read local passage"), inspect, {kind: "button ghost small"});
    if (onInspection) queueMicrotask(inspect);
    return el("div", {class: "knowledge-source knowledge-stack"},
      el("div", {class: "knowledge-inline"}, el("code", {}, source.path), badgeHost),
      el("p", {class: "knowledge-muted"}, locatorLabel(source)),
      source.quote && el("div", {class: "knowledge-stack"},
        el("small", {class: "knowledge-muted"}, t("已保存的引文", "Saved quotation")),
        el("blockquote", {class: "knowledge-passage"}, source.quote)),
      el("div", {class: "knowledge-inline"}, preview, readerLink(source, project)), output);
  });
}

export function relationEndpoints(record, records, select = null) {
  return ["source", "target"].map(key => {
    const endpoint = record.fields[key];
    const id = endpoint.id.toLowerCase();
    const matching = records.find(entry => recordId(entry) === id);
    const name = matching?.record.fields.title || endpoint.id;
    return el("div", {class: "knowledge-stack"},
      el("strong", {}, key === "source" ? t("起点声明", "Source claim") : t("目标声明", "Target claim")),
      select && matching ? control(name, () => select(id), {kind: "action-link"}) : el("span", {}, name),
      el("code", {class: "knowledge-muted"}, endpoint.payload_sha256));
  });
}

export function exactText(value) {
  return el("pre", {class: "knowledge-exact"}, value);
}

export function disclosure(label, ...body) {
  return el("details", {class: "disclosure knowledge-disclosure"}, el("summary", {}, label),
    el("div", {class: "knowledge-stack"}, body));
}

const timeText = value => new Date(value).toLocaleString(document.documentElement.lang || undefined);

export function historyRows(history, records, opts) {
  if (!history.length) return el("p", {class: "knowledge-muted"}, t("暂无已接受的版本。", "No accepted revisions yet."));
  return el("ol", {class: "knowledge-history"}, history.map(entry => {
    const {review, revision_id: revision} = entry.record.fields;
    const version = el("span", {class: "knowledge-inline"}, el("time", {datetime: review.at}, timeText(review.at)), statusBadge("accepted"));
    return el("li", {}, disclosure(version,
      el("p", {}, t("审核人", "Reviewer"), " · ", review.reviewer),
      el("code", {}, revision),
      el("code", {}, entry.payload_sha256),
      isClaim(entry) ? [claimBody(entry.record), section(t("当时引用的来源", "Sources cited in this revision"),
        sourceRows(entry.record, entry.health, opts))]
        : relationEndpoints(entry.record, records),
      disclosure(t("查看该版本原文", "View revision text"), exactText(entry.raw))));
  }));
}

function bytesText(value) {
  if (value == null) return t("无文件", "No file");
  return new TextDecoder().decode(Uint8Array.from(atob(value), character => character.charCodeAt(0)));
}

export function recoveryBadge(recovery) {
  switch (recovery.status) {
    case "kept": return badge(t("已保留当前文件", "Current file kept"), "success");
    case "published": return badge(t("写入已完成", "Write published"), "success");
    default: return badge(t("待核对", "Needs reconciliation"), "warning");
  }
}

export function recoveryDetails(recovery) {
  const byteCount = new Intl.NumberFormat(document.documentElement.lang || undefined).format(recovery.disk_bytes);
  return [
    el("div", {class: "knowledge-inline"}, recoveryBadge(recovery), el("code", {}, recovery.target)),
    el("p", {}, t("操作编号", "Operation ID"), " · ", el("code", {}, recovery.op_id)),
    el("p", {}, t("记录编号", "Record ID"), " · ", el("code", {}, recovery.record_id)),
    recovery.revision_id && el("p", {}, t("拟写入审核版本", "Proposed review revision"), " · ", el("code", {}, recovery.revision_id)),
    el("p", {}, t("暂存空间", "Recovery storage"), " · ", byteCount, " B"),
    disclosure(t("当前文件", "Current file"), exactText(bytesText(recovery.current))),
    disclosure(t("暂存副本", "Proposed copy"), exactText(bytesText(recovery.proposed))),
    disclosure(t("写入前的文件", "Original copy"), exactText(bytesText(recovery.observed))),
    recovery.source && disclosure(t("原路径当前文件", "Current file at original path"),
      el("code", {}, recovery.source), exactText(bytesText(recovery.source_current)))
  ];
}
