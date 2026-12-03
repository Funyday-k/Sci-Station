import {SciStationI18n} from "./interface-language.js";

const {text} = SciStationI18n;
/** @type {Array<[string, string, string]>} */
const fields = [
  ["prompt_tokens", "输入", "Input"],
  ["cache_read_tokens", "缓存读取", "Cache read"],
  ["cache_write_tokens", "缓存写入", "Cache write"],
  ["reasoning_tokens", "推理", "Reasoning"],
  ["output_tokens", "输出", "Output"],
];
const sessionFields = [
  ["readable_sessions", "可读取会话", "Readable sessions"],
  ["sessions_with_usage", "含用量记录的会话", "Sessions with usage"],
  ["unreadable_sessions", "无法读取的会话", "Unreadable sessions"],
];

const nonnegativeCount = value => Number.isInteger(value) && value >= 0;
const nonnegativeAmount = value => Number.isFinite(value) && value >= 0;
const hasCurrency = value => typeof value === "string" && /^[A-Z]{3}$/.test(value);
const number = value => value.toLocaleString(SciStationI18n.language);

function tokenMetric(id, label, value, overflow, detail = "") {
  if (overflow || !Number.isSafeInteger(value)) {
    const limit = number(Number.MAX_SAFE_INTEGER);
    return {id, label, value: `>${limit}`, detail: text("计数超出精确显示范围。", "Token count exceeds display precision.")};
  }
  return {id, label, value: number(value), detail};
}

function formatSubtotal(summary, [id, zh, en]) {
  const subtotal = summary[id];
  if (!(subtotal?.covered_attempts > 0) || !nonnegativeCount(subtotal.tokens)) return null;
  const coverage = number(subtotal.covered_attempts);
  const detail = subtotal.covered_attempts < summary.attempt_count
    ? text(`${number(summary.attempt_count)} 次调用中有 ${coverage} 次记录了此项。`,
      `Recorded on ${coverage} of ${number(summary.attempt_count)} attempts.`)
    : "";
  const preliminary = subtotal.preliminary_attempts > 0;
  const label = preliminary ? text(`${zh}（暂计）`, `${en} (provisional)`) : text(zh, en);
  return tokenMetric(id, label, subtotal.tokens, subtotal.overflow, detail);
}

function formatAmount(value, currency) {
  const formatter = new Intl.NumberFormat(SciStationI18n.language, {
    style: "currency", currency, currencyDisplay: "code", maximumFractionDigits: 6,
  });
  return value > 0 && value < 0.000001 ? `<${formatter.format(0.000001)}` : formatter.format(value);
}

function estimatedDetail(row, fallback) {
  const revisions = [...new Set([
    ...(row.estimated_rate_revisions || []), ...(fallback[row.currency] || []),
  ].filter(value => typeof value === "string" && value.trim()))].sort();
  return revisions.length
    ? text(`离线费率版本 ${revisions.join("、")}`, `Offline rate revision ${revisions.join(", ")}`)
    : text("离线费率版本未知", "Offline rate revision unavailable");
}

function formatCost(row, source, rateRevisions) {
  const amount = row[`${source}_amount`];
  if (!(row[`${source}_attempts`] > 0) || !nonnegativeAmount(amount)) return null;
  const estimated = source === "estimated";
  const label = estimated ? text("离线估算", "Offline estimate") : text("服务商报告", "Provider-reported");
  const value = row[`${source}_overflow`]
    ? text(`${row.currency} 金额超出显示范围`, `${row.currency} total exceeds display range`)
    : formatAmount(amount, row.currency);
  return {id: `${source}-${row.currency}`, label, value, detail: estimated ? estimatedDetail(row, rateRevisions) : ""};
}

function missingUsage() {
  return {id: "missing", label: text("无用量记录", "Usage not recorded")};
}

const calls = count => count === 1 ? "call" : "calls";

export function formatUsageSummary(summary, {rateRevisions = {}} = {}) {
  const total = summary?.token_covered_attempts > 0 && nonnegativeCount(summary.total_tokens)
    ? tokenMetric("total", text("已记录 Token", "Recorded tokens"), summary.total_tokens, summary.total_tokens_overflow)
    : null;
  const tokens = fields.map(field => formatSubtotal(summary || {}, field)).filter(Boolean);
  const costs = [];
  const status = [];
  let reportedWithCurrency = 0;
  for (const row of summary?.costs || []) {
    if (!hasCurrency(row?.currency)) continue;
    for (const source of ["reported", "estimated"]) {
      const metric = formatCost(row, source, rateRevisions);
      if (metric) costs.push(metric);
    }
    if (row.reported_attempts > 0) reportedWithCurrency += row.reported_attempts;
  }
  if (summary?.token_coverage_gaps > 0) {
    status.push({id: "partial", label: text("Token 记录不完整", "Incomplete token coverage")});
  }
  const unknownCurrency = summary?.reported_cost_attempts - reportedWithCurrency;
  if (unknownCurrency > 0) {
    status.push({id: "unknown-currency", label: text(`${number(unknownCurrency)} 次调用的报告费用未注明币种`,
      `${number(unknownCurrency)} ${calls(unknownCurrency)} with reported cost and no currency`)});
  }
  if (summary?.unpriced_attempts > 0) {
    const count = summary.unpriced_attempts;
    status.push({id: "unpriced", label: text(`${number(count)} 次调用未定价`, `${number(count)} unpriced ${calls(count)}`)});
  }
  if (!total && !tokens.length && !costs.length && !status.length) status.push(missingUsage());
  return {total, tokens, costs, status};
}

// Compact legacy rollups can lack revisions that are still present in their
// owning session or round. Follow the ledger's scope boundaries and deduplication.
export function usageRateRevisions(scope, {seat = "", summary = undefined} = {}) {
  const missingRates = summary === undefined ? null : new Set((summary?.costs || [])
    .filter(row => row.estimated_attempts > 0 && !row.estimated_rate_revisions?.length)
    .map(row => row.currency));
  if (missingRates?.size === 0) return {};
  const seen = new Set();
  const revisions = new Map();
  function add(usage, owner) {
    if (usage?.schema_version !== 1) return;
    for (const call of usage.calls || []) {
      if (owner && call.seat !== owner) continue;
      for (const {attempt_id: id, cost} of call.attempts || []) {
        if (!id || seen.has(id)) continue;
        seen.add(id);
        if (cost?.provenance !== "estimated" || cost.preliminary ||
            !nonnegativeAmount(cost.amount) || !hasCurrency(cost.currency) || !cost.rate_revision) continue;
        if (missingRates && !missingRates.has(cost.currency)) continue;
        const group = revisions.get(cost.currency) || new Set();
        group.add(cost.rate_revision);
        revisions.set(cost.currency, group);
      }
    }
  }
  function addRound(round) {
    add(round.usage, seat);
    for (const turn of round.turns || []) {
      if (seat && turn.seat !== seat) continue;
      add(turn.usage, "");
      for (const child of turn.children || []) add(child.usage, "");
    }
  }
  if (Array.isArray(scope?.rounds) || scope?.report) {
    add(scope.usage, seat);
    for (const round of scope.rounds || []) addRound(round);
    add(scope.report?.usage, seat);
  } else if (scope) {
    addRound(scope);
  }
  return Object.fromEntries([...revisions].map(([currency, values]) => [currency, [...values].sort()]));
}

export function formatWorkspaceUsage(data) {
  const status = [];
  if (data?.schema_version !== 1 || !sessionFields.every(([key]) => nonnegativeCount(data[key]))) {
    status.push({id: "unavailable", label: text("暂时无法读取工作区用量。", "Workspace usage is unavailable.")});
    return {summary: null, sessions: [], status};
  }
  const sessions = sessionFields.map(([id, zh, en]) => ({id, label: text(zh, en), value: number(data[id])}));
  if (!data.readable_sessions && !data.unreadable_sessions) {
    status.push({id: "empty", label: text("工作区尚无会话。", "There are no workspace sessions yet.")});
  } else if (data.readable_sessions > 0 && !data.sessions_with_usage) {
    status.push({id: "legacy", label: text("可读取的会话暂无用量记录。", "Readable sessions have no usage records.")});
  } else if (data.readable_sessions > data.sessions_with_usage) {
    status.push({id: "legacy", label: text("部分会话暂无用量记录。", "Some sessions have no usage records.")});
  }
  if (data.unreadable_sessions > 0) {
    status.push({id: "unreadable", label: text("有会话存档无法读取。", "Some session archives could not be read.")});
  }
  return {summary: data.summary || null, sessions, status};
}

/** @param {{compact?: boolean, totalsOnly?: boolean, tokenFields?: string[], rateRevisions?: Record<string, string[]>}} options */
export function renderUsageSummary(container, summary, options = {}) {
  const {compact = false, totalsOnly = false, tokenFields, rateRevisions = {}} = options;
  const {total, tokens, costs, status} = formatUsageSummary(summary, {rateRevisions});
  const document = container.ownerDocument;
  const list = document.createElement("ul");
  list.className = compact ? "usage-summary usage-summary--compact" : "usage-summary";
  list.setAttribute("role", "list");
  const subtotals = tokenFields ? tokens.filter(metric => tokenFields.includes(metric.id)) : tokens;
  const metrics = [total, ...(totalsOnly ? [] : subtotals), ...costs].filter(Boolean);
  for (const metric of metrics) {
    const item = document.createElement("li");
    item.className = "usage-summary-metric";
    item.setAttribute("data-usage-metric", metric.id);
    if (metric.detail) {
      item.setAttribute("title", metric.detail);
      item.setAttribute("aria-description", metric.detail);
    }
    const label = document.createElement("span");
    label.className = "usage-summary-label";
    label.textContent = metric.label;
    const value = document.createElement("span");
    value.className = "usage-summary-value";
    value.textContent = metric.value;
    item.append(label, " ", value);
    list.append(item);
  }
  // A compact scope may hide the only recorded subtotals.
  if (!metrics.length && !status.length) status.push({id: "partial", label: text("Token 记录不完整", "Incomplete token coverage")});
  if (status.length) {
    const item = document.createElement("li");
    item.className = "usage-summary-status";
    for (const state of status) {
      const badge = document.createElement("span");
      badge.className = "status-badge";
      badge.setAttribute("data-usage-status", state.id);
      badge.textContent = state.label;
      item.append(badge);
    }
    list.append(item);
  }
  container.replaceChildren(list);
}
