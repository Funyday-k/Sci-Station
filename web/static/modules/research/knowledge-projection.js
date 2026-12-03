import {SciStationI18n} from "../shared/interface-language.js";

const healthCopy = {
  changed: ["来源已变更", "Source changed"],
  missing: ["来源缺失", "Source missing"],
  unreadable: ["来源不可读", "Source unreadable"],
  invalidLocator: ["定位无效", "Invalid locator"]
};

export function isReviewedClaim(node) {
  return node?.kind === "claim" && node.knowledge?.status === "accepted";
}

export function claimSourceIssues(node) {
  if (!isReviewedClaim(node)) return [];
  const health = new Set((node.knowledge.sources || []).map(source => source.health));
  return Object.keys(healthCopy).filter(status => health.has(status));
}

export function relationSourceIssues(edge, nodes) {
  if (edge.knowledge?.status !== "accepted") return [];
  // A projected relation carries the reviewed endpoint revisions. The current
  // health is reported by those endpoints, independently of their approval.
  const source = claimSourceIssues(nodes.get(edge.source));
  const target = claimSourceIssues(nodes.get(edge.target));
  return [...new Set([...source, ...target])];
}

export function issueLabel(health) {
  return SciStationI18n.text(...healthCopy[health]);
}

export function issueBadges(issues, el) {
  return issues.map(health => el("span", {
    class: "status-badge status-badge--warning", "data-knowledge-source-health": health
  }, issueLabel(health)));
}
