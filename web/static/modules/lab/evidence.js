import {SciStationI18n} from "../shared/interface-language.js";
import {bindClaimAction, knowledgeClaim, markdownKnowledgeSource, pdfKnowledgeSource, sourceBindingHint, startKnowledgeHandoff} from "../shared/knowledge-entry.js";
import {SciEvidence} from "../shared/research-evidence.js";

const {text} = SciStationI18n;

const sourceStatus = {
  located: "原文与位置已核对", unavailable: "当前无法读取来源", shortened: "运行输入中的摘录已缩短",
  invalid_locator: "原文定位无效", stale: "原文版本或选段已改变", invalid_quote: "原文与记录选段不符"
};
const claimStatus = {located: "引用已定位", missing_reference: "缺少原文引用", incomplete: "部分引用无法核对", unresolved: "引用无法核对"};
const warnings = {strong_wording: "含强措辞，请复核其适用条件", reused_source: "同一选段用于四项或更多声明，请逐项核对"};
const quality = {
  missing_direct_answer: "没有可核对的直接回答。",
  missing_evidence: "问题涉及论文正文，当前缺少可核对的论文选段。",
  missing_content_explanation: "回答未说明哪些正文或公式尚未读取。",
  missing_display_math: "公式问题的回答缺少独立显示的公式。",
  missing_source: "回答没有引用已核对的论文选段。"
};

function element(tag, content = "") {
  const node = document.createElement(tag);
  node.textContent = content;
  return node;
}

export function sourceLocation(evidence) {
  if (evidence.source) return "字符 " + (evidence.source.offset + 1) + "–" + evidence.source.end;
  if (evidence.page) return "第 " + evidence.page + " 页" + (Number.isInteger(evidence.selectionStart) && Number.isInteger(evidence.selectionEnd)
    ? " · 页内位置 " + evidence.selectionStart + "–" + evidence.selectionEnd : "");
  return "";
}

const sourceAnchor = (prefix, id) => prefix + "-" + id;

export async function labClaimDraft(project, claim, result, model, request) {
  const references = [...new Set(claim.references || [])];
  const verified = new Map((result.sources || []).filter(ref => ref.status === "located").map(ref => [ref.id, ref.evidence]));
  const resolved = await Promise.allSettled(references.map(id => {
    const evidence = verified.get(id);
    if (evidence?.source?.kind === "paper-markdown") return markdownKnowledgeSource(project, evidence, request);
    return evidence?.source ? null : pdfKnowledgeSource(project, evidence, request);
  }));
  const sources = resolved.flatMap(result => result.status === "fulfilled" && result.value ? [result.value] : []);
  return knowledgeClaim({statement: claim.text, origin: "model", tool: "ai-lab", model, sources,
    sourceHint: !sources.length || sources.length < references.length ? sourceBindingHint() : undefined});
}

export function linkRecordedSources(host, sources, round) {
  if (!sources.size) return;
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT, {
    acceptNode: node => node.parentElement.closest("a, button, code, pre, .katex, .scientific-equation, .scientific-inline-math")
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
  });
  const replacements = [], occurrences = new Map();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const value = node.nodeValue;
    let start = 0, fragment;
    for (const match of value.matchAll(/\[(S[1-9]\d*)\]/g)) {
      const source = sources.get(match[1]);
      if (!source || source.round > round) continue;
      fragment ||= document.createDocumentFragment();
      fragment.append(value.slice(start, match.index));
      const link = element("a", match[0]);
      const occurrence = (occurrences.get(source.id) || 0) + 1;
      occurrences.set(source.id, occurrence);
      link.className = "provenance-link";
      link.dataset.labFocusKey = `cite-${round}-${source.id}-${occurrence}`;
      link.href = "#" + sourceAnchor("lab-source", source.id);
      link.setAttribute("aria-label", `${match[0]} · ${source.title}`);
      link.addEventListener("click", event => {
        const target = document.getElementById(sourceAnchor("lab-source", source.id));
        const details = target?.closest("details");
        if (!details) return;
        event.preventDefault();
        details.open = true;
        target.focus();
        target.scrollIntoView({block: "nearest"});
      });
      fragment.append(link);
      start = match.index + match[0].length;
    }
    if (fragment) {
      fragment.append(value.slice(start));
      replacements.push([node, fragment]);
    }
  }
  for (const [node, fragment] of replacements) node.replaceWith(fragment);
}

export function render({project, prefix, onDraft, reportError}, result) {
  const boundary = element("p", "此检查核对引用、原文版本和文字位置。声明是否得到科学支持，仍需逐条人工判断。");
  const items = [boundary];
  if (result.reviewBlock) {
    const notice = element("p", "申请入库前 · " + result.reviewBlock);
    notice.className = "lab-evidence-warning";
    items.push(notice);
  }
  if (result.truncated) items.push(element("p", "结果只显示前 160 条可识别声明。"));
  if (result.qualityIssues?.length) {
    const issues = element("ul");
    for (const key of result.qualityIssues) issues.append(element("li", quality[key] || key));
    items.push(issues);
  }
  if (result.claims?.length) {
    items.push(element("h4", "逐条声明"));
    const list = element("ol");
    const sourceIDs = new Set((result.sources || []).map(s => s.id));
    for (const claim of result.claims) {
      const entry = element("li");
      entry.append(element("strong", "第 " + claim.line + " 行 · " + (claimStatus[claim.status] || claim.status)));
      entry.append(element("p", claim.text));
      const links = element("div");
      links.className = "lab-evidence-refs";
      for (const id of claim.references || []) {
        if (!sourceIDs.has(id)) {
          links.append(element("span", id + " · 此轮未找到来源"));
          continue;
        }
        const link = element("a", "[" + id + "]");
        link.className = "provenance-link";
        link.href = "#" + sourceAnchor(prefix, id);
        links.append(link);
      }
      if (links.childNodes.length) entry.append(links);
      for (const code of claim.warnings || []) entry.append(element("small", warnings[code] || code));
      if (onDraft) {
        const action = element("button", text("起草声明", "Draft Claim"));
        action.type = "button";
        action.className = "button ghost small";
        bindClaimAction(action, () => onDraft(claim), reportError);
        entry.append(action);
      }
      list.append(entry);
    }
    items.push(list);
  } else items.push(element("p", "此回答未识别到可逐条检查的声明。"));
  if (result.sources?.length) items.push(element("h4", "本轮原文"));
  for (const ref of result.sources || []) {
    const e = ref.evidence;
    const section = element("section");
    section.id = sourceAnchor(prefix, ref.id);
    section.className = "provenance-rail lab-evidence-source";
    section.append(element("h5", ref.id + " · " + (ref.title || "来源")), element("p", sourceStatus[ref.status] || ref.status));
    if (e) {
      section.append(element("blockquote", e.quote), element("p", sourceLocation(e)), element("code", e.sourceHash));
      const href = ref.status === "located" ? SciEvidence.href(project, e) : "";
      if (href) {
        const link = element("a", "打开原文位置");
        link.href = href;
        link.className = "provenance-link";
        section.append(link);
      }
    }
    items.push(section);
  }
  return items;
}

export function inspection({room, project, output, model, req, isCurrent}) {
  const details = element("details");
  details.className = "disclosure disclosure--quiet lab-evidence-inspection";
  const refresh = element("button", text("重新检查", "Check again"));
  refresh.type = "button";
  refresh.className = "button ghost small";
  const message = element("p");
  message.setAttribute("role", "status");
  const body = element("div");
  details.append(element("summary", text("证据检查", "Evidence check")), refresh, message, body);
  let started = false;
  const current = () => details.isConnected && isCurrent();
  async function check() {
    const query = new URLSearchParams({project: project.id, output});
    refresh.disabled = true;
    message.textContent = text("正在核对记录的原文…", "Checking recorded sources…");
    body.replaceChildren();
    try {
      const result = await req("/api/research/lab/evidence/" + encodeURIComponent(room) + "?" + query);
      if (!current() || result.output !== output) return;
      body.replaceChildren(...render({project: project.id, prefix: "lab-" + room + "-" + output,
        onDraft: claim => {
          message.textContent = "";
          return startKnowledgeHandoff({project, isCurrent: current,
            build: (id, request) => labClaimDraft(id, claim, result, model, request)});
        },
        reportError: value => { if (current()) message.textContent = value; },
      }, result));
      message.textContent = "";
    } catch (error) {
      if (current()) message.textContent = error.message;
    } finally {
      refresh.disabled = false;
    }
  }
  refresh.addEventListener("click", check);
  details.addEventListener("toggle", () => {
    if (details.open && !started) {
      started = true;
      check();
    }
  });
  return details;
}
