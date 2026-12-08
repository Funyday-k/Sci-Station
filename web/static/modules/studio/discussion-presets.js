export const discussionPresets = {
  work: { label: "项目协作", phases: { work: "项目协作" } },
  review: { label: "方案评审", phases: { proposal: "独立提案", challenge: "检验异议", synthesis: "汇总建议" } },
  prioritize: { label: "优先级排序", phases: { proposal: "独立排序", challenge: "核对标准", synthesis: "汇总排序" } },
  forum: { label: "多方权衡", phases: { proposal: "独立立场", challenge: "比较取舍", synthesis: "汇总分歧" } },
};

export function roundDiscussion(round) {
  const preset = Object.hasOwn(discussionPresets, round?.preset) ? round.preset : "work";
  const phase = preset === "work"
    ? "work"
    : Object.hasOwn(discussionPresets[preset].phases, round?.phase) ? round.phase : "proposal";
  return { preset, phase };
}

export function activeItem(session) {
  return session?.agenda?.find((item) => item.id === session.active_agenda_id);
}

export function itemDiscussion(item, preset) {
  if (item.kind === "implementation") return roundDiscussion({ preset: "work" });
  const chosen = item.preset || preset;
  return roundDiscussion({ preset: chosen && chosen !== "work" ? chosen : "review", phase: item.phase });
}
