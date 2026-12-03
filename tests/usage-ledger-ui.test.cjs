"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {loadESMInContext} = require("./lib/esm-vm-loader.cjs");
const {createTestDocument, serialize} = require("./lib/research-dom-fixture.cjs");

function fixture(language = "en") {
  const SciStationI18n = {language, text: (zh, en) => SciStationI18n.language === "en" ? en : zh};
  return loadESMInContext("modules/shared/usage-format.js", {}, {
    mocks: {"modules/shared/interface-language.js": {SciStationI18n}},
  });
}

const breakdown = (tokens, covered_attempts = 1) => ({tokens, covered_attempts});
const knownUsage = Object.freeze({
  attempt_count: 1,
  total_tokens: 1850,
  token_covered_attempts: 1,
  prompt_tokens: breakdown(1450),
  cache_read_tokens: breakdown(200),
  cache_write_tokens: breakdown(100),
  reasoning_tokens: breakdown(80),
  output_tokens: breakdown(400),
  reported_cost_attempts: 1,
  estimated_cost_attempts: 0,
  unpriced_attempts: 0,
  token_coverage_gaps: 0,
  costs: [{currency: "USD", reported_amount: 0.012, reported_attempts: 1, estimated_amount: 0, estimated_attempts: 0}],
});

test("uses coverage evidence and displays recorded token subsets without adding them again", () => {
  const usage = fixture().formatUsageSummary(knownUsage);
  assert.equal(usage.total.value, "1,850");
  assert.equal(usage.total.label, "Recorded tokens");
  assert.deepEqual(Array.from(usage.tokens, entry => [entry.label, entry.value]), [
    ["Input", "1,450"], ["Cache read", "200"], ["Cache write", "100"], ["Reasoning", "80"], ["Output", "400"],
  ]);
  assert.deepEqual(Array.from(usage.costs, entry => [entry.label, entry.value.replace(/\s+/g, " ")]), [
    ["Provider-reported", "USD 0.012"],
  ]);
  assert.equal(usage.status.length, 0);
});

test("leaves legacy usage and unobserved zero-valued rollup fields absent", () => {
  const {formatUsageSummary} = fixture();
  for (const raw of [null, undefined, {}, {
    attempt_count: 0, token_covered_attempts: 0, total_tokens: 0,
    output_tokens: breakdown(0, 0), costs: [{currency: "USD", reported_attempts: 0, reported_amount: 0}],
  }]) {
    const usage = formatUsageSummary(raw);
    assert.equal(usage.total, null);
    assert.equal(usage.tokens.length, 0);
    assert.equal(usage.costs.length, 0);
    assert.deepEqual(Array.from(usage.status, row => row.label), ["Usage not recorded"]);
  }
});

test("preserves measured zero and distinguishes zero from unavailable", () => {
  const {formatUsageSummary} = fixture("zh-Hans");
  const zero = formatUsageSummary({
    attempt_count: 1, token_covered_attempts: 1, total_tokens: 0,
    prompt_tokens: breakdown(0), cache_read_tokens: breakdown(0, 0),
    costs: [{currency: "USD", reported_attempts: 1, reported_amount: 0}],
    reported_cost_attempts: 1,
  });
  assert.equal(zero.total.label, "已记录 Token");
  assert.equal(zero.total.value, "0");
  assert.deepEqual(Array.from(zero.tokens, row => [row.label, row.value]), [["输入", "0"]]);
  assert.match(zero.costs[0].value, /USD\s+0\.00$/);
});

test("labels preliminary subtotals and preserves token coverage gaps separately", () => {
  const {formatUsageSummary} = fixture();
  const usage = formatUsageSummary({
    attempt_count: 2, token_covered_attempts: 0, total_tokens: 0, token_coverage_gaps: 3,
    prompt_tokens: {...breakdown(900), preliminary_attempts: 1},
    output_tokens: breakdown(10),
    unpriced_attempts: 2,
  });
  assert.equal(usage.total, null);
  assert.equal(usage.tokens[0].label, "Input (provisional)");
  assert.equal(usage.tokens[0].detail, "Recorded on 1 of 2 attempts.");
  assert.equal(usage.tokens[1].value, "10");
  assert.ok(usage.status.some(row => row.label === "Incomplete token coverage"));
  assert.ok(usage.status.some(row => row.label === "2 unpriced calls"));
});

test("separates currencies, pricing provenance and provider amounts with unknown currency", () => {
  const {formatUsageSummary} = fixture();
  const usage = formatUsageSummary({
    attempt_count: 6,
    token_covered_attempts: 0, total_tokens: 0, token_coverage_gaps: 6,
    reported_cost_attempts: 3, estimated_cost_attempts: 2, unpriced_attempts: 1,
    costs: [
      {currency: "EUR", reported_amount: 0.05, reported_attempts: 1, estimated_attempts: 0, estimated_amount: 0},
      {currency: "USD", reported_amount: 0.018, reported_attempts: 1,
        estimated_amount: 0.072, estimated_attempts: 2, estimated_rate_revisions: ["2026-12-03.1", "2026-09-10.2"]},
    ],
  });
  assert.deepEqual(Array.from(usage.costs, row => row.id), ["reported-EUR", "reported-USD", "estimated-USD"]);
  assert.equal(usage.costs[2].label, "Offline estimate");
  assert.equal(usage.costs[2].detail, "Offline rate revision 2026-09-10.2, 2026-12-03.1");
  assert.match(usage.costs[2].value, /USD\s+0\.072$/);
  assert.ok(usage.status.some(row => row.label === "1 unpriced call"));
  assert.ok(usage.status.some(row => row.label === "1 call with reported cost and no currency"));
});

test("shows when estimate revisions are unavailable and prevents tiny costs from rounding to zero", () => {
  const {formatUsageSummary} = fixture();
  const summary = {costs: [{currency: "USD", estimated_amount: 0.0000001, estimated_attempts: 1}]};
  const {costs: [estimate]} = formatUsageSummary(summary);
  assert.equal(estimate.detail, "Offline rate revision unavailable");
  assert.match(estimate.value, /^<USD\s+0\.000001$/);
});

const estimated = (id, rate_revision, extras) => ({
  attempt_id: id, cost: {provenance: "estimated", currency: "USD", amount: 0.02, rate_revision, ...extras},
});
const record = (seat, ...attempts) => ({schema_version: 1, calls: [{seat, attempts}]});

test("looks up actual saved rate revisions from each owning scope and seat", () => {
  const {usageRateRevisions, formatUsageSummary} = fixture();
  const round = {
    usage: record("chair", estimated("review", "v-review")),
    turns: [
      {seat: "chair", usage: record("chair", estimated("turn", "v-turn"), estimated("review", "duplicate"))},
      {seat: "other", usage: record("other", estimated("open", "preliminary", {preliminary: true})),
        children: [{usage: record("child-seat", estimated("child", "v-child", {currency: "EUR"}))}]},
    ],
  };
  const session = {
    usage: record("chair", estimated("agenda", "v-agenda")),
    rounds: [round], report: {usage: record("other", estimated("report", "v-report"))},
  };
  const choice = usageRateRevisions(session);
  assert.deepEqual(Array.from(choice.USD), ["v-agenda", "v-report", "v-review", "v-turn"]);
  assert.deepEqual(Array.from(choice.EUR), ["v-child"]);
  assert.deepEqual(Array.from(usageRateRevisions(round, {seat: "chair"}).USD), ["v-review", "v-turn"]);
  assert.deepEqual(Array.from(usageRateRevisions(session, {seat: "other"}).USD), ["v-report"]);
  assert.deepEqual(Array.from(usageRateRevisions(session, {seat: "other"}).EUR), ["v-child"]);
  assert.equal(usageRateRevisions({usage: {...session.usage, schema_version: 2}}).USD, undefined);
  const summary = {costs: [{currency: "EUR", estimated_amount: 0.02, estimated_attempts: 1}]};
  assert.equal(formatUsageSummary(summary, {rateRevisions: choice}).costs[0].detail, "Offline rate revision v-child");
  assert.deepEqual(Object.keys(usageRateRevisions(session, {summary})), ["EUR"]);
  const modern = {costs: [{...summary.costs[0], estimated_rate_revisions: ["v-child"]}]};
  assert.deepEqual(Object.keys(usageRateRevisions(session, {summary: modern})), []);
  assert.deepEqual(Object.keys(usageRateRevisions(session, {summary: null})), []);
});

test("does not present saturated or unsafe token counts as exact", () => {
  const {formatUsageSummary} = fixture();
  const usage = formatUsageSummary({
    ...knownUsage,
    total_tokens_overflow: true,
    total_tokens: 9223372036854775807,
    prompt_tokens: breakdown(9007199254740992),
  });
  assert.equal(usage.total.value, ">9,007,199,254,740,991");
  assert.equal(usage.tokens[0].value, ">9,007,199,254,740,991");
});

test("workspace usage separates unreadable, readable and usage-covered sessions", () => {
  const {formatWorkspaceUsage} = fixture();
  const workspace = (readable_sessions, sessions_with_usage, unreadable_sessions, summary) => (
    {schema_version: 1, readable_sessions, sessions_with_usage, unreadable_sessions, summary}
  );
  const covered = formatWorkspaceUsage(workspace(6, 4, 1, knownUsage));
  assert.equal(covered.summary, knownUsage);
  assert.deepEqual(Array.from(covered.sessions, row => row.value), ["6", "4", "1"]);
  assert.deepEqual(Array.from(covered.status, row => row.id), ["legacy", "unreadable"]);
  for (const [raw, expected] of [
    [undefined, ["unavailable"]],
    [workspace(0, 0, 0), ["empty"]],
    [workspace(5, 0, 0), ["legacy"]],
    [workspace(0, 0, 2), ["unreadable"]],
  ]) {
    const usage = formatWorkspaceUsage(raw);
    assert.equal(usage.summary, null);
    assert.deepEqual(Array.from(usage.status, row => row.id), expected);
  }
});

test("renders localized details safely and replaces stale metrics on refresh", () => {
  const {renderUsageSummary} = fixture("zh-Hans");
  const target = createTestDocument().createElement("div");
  const amount = {currency: "USD", estimated_amount: 0.03, estimated_attempts: 1,
    estimated_rate_revisions: ['<img src=x onerror="alert(1)">']};
  renderUsageSummary(target, {...knownUsage, reported_cost_attempts: 0, costs: [amount]}, {compact: true, totalsOnly: true});
  const [list] = target.children;
  assert.equal(list.className, "usage-summary usage-summary--compact");
  assert.equal(list.children.length, 2);
  assert.equal(list.children[0].getAttribute("data-usage-metric"), "total");
  assert.match(list.children[1].getAttribute("title"), /离线费率版本/);
  assert.match(serialize(target), /&lt;img/);
  assert.doesNotMatch(serialize(target), /<img/);
  renderUsageSummary(target, null);
  assert.equal(target.textContent, "无用量记录");
  assert.doesNotMatch(serialize(target), /data-usage-metric/);
});

test("can select cached tokens for the workspace card without hiding costs or total", () => {
  const target = createTestDocument().createElement("div");
  fixture().renderUsageSummary(target, knownUsage, {tokenFields: ["cache_read_tokens"]});
  assert.deepEqual(target.children[0].children.map(row => row.getAttribute("data-usage-metric")), [
    "total", "cache_read_tokens", "reported-USD",
  ]);
});
