// Seat, speaker, activity-event, and session title resolution for Roundtable studio (#79).

import { cleanTitle, detailText } from "./state.js";

const legacyNames = { codex: "Codex", cursor: "Cursor" };

export function modelByline({ label, model }) {
  return model && model !== label ? `${label} · ${model}` : label;
}

export function createIdentityService({ state, assetFor }) {
  function sessionMembers(session = state.session) {
    if (session?.members?.length) return session.members;
    const resolved = state.legacyRosters.get(session?.id)?.members;
    return (session?.seats || []).map((id) => session.seat_overrides?.[id] || resolved?.find((member) => member.id === id) || ({
      id,
      source: id,
      label: legacyNames[id] || id,
      model: session.rounds?.at(-1)?.settings?.models?.[id] || "",
      effort: "auto",
    }));
  }

  function seatName(id, session = state.session) {
    if (id === "user") return "主持人";
    const members = sessionMembers(session);
    const member = members.find((item) => item.id === id);
    if (!member) return legacyNames[id] || id || "主持人";
    const name = member.label || member.model || member.id;
    if (members.filter((item) => (item.label || item.model || item.id) === name).length === 1) return name;
    return name + " · 席位 " + (members.indexOf(member) + 1);
  }

  function memberAsset(id, session = state.session) {
    const member = sessionMembers(session).find((item) => item.id === id);
    return assetFor(member?.source || (member?.model || "").split("/")[0] || id);
  }

  function turnIdentity(turn, session = state.session, round) {
    const id = turn.seat;
    if (id === "user") return { label: "主持人", model: "", source: "", effort: "" };
    const model = turn.model || round?.settings?.models?.[id] || "";
    const members = sessionMembers(session);
    const index = members.findIndex((member) => member.id === id);
    const current = members[index];
    const source = turn.model_source || (
      model.includes("/")
        ? model.split("/")[0]
        : (current?.model === model ? current.source : "") || (legacyNames[id] ? id : "")
    );
    const savedLabel = turn.model_label || model || legacyNames[id] || (index >= 0 ? `席位 ${index + 1}` : id);
    const matchingTurns = (round?.turns || []).filter((item) => (
      (item.model_label || item.model || round?.settings?.models?.[item.seat]) === savedLabel
    ));
    const label = matchingTurns.length > 1 && index >= 0 ? `${savedLabel} · 席位 ${index + 1}` : savedLabel;
    return { label, model, source, effort: turn.effort || round?.settings?.efforts?.[id] || "", asset: assetFor(source) };
  }

  function sourceIdentity(id, session, roundNumber, source = {}) {
    const round = session?.rounds?.find((item) => item.number === Number(roundNumber));
    const turn = round?.turns?.find((item) => item.seat === id && (!source?.model || item.model === source.model));
    return turnIdentity(turn || { ...source, seat: id }, session, round);
  }

  function activityEvent(event) {
    const owner = event.seat
      ? (event.round ? sourceIdentity(event.seat, state.session, event.round).label : seatName(event.seat))
      : "圆桌";
    const detail = detailText(event.detail);
    const labels = {
      created: "圆桌已建立，等待你发起第一轮。",
      round_started: "新一轮工作已开始。",
      round_finished: event.detail === "partial"
        ? "本轮已结束，部分工作未完成。"
        : "本轮工作已完成，等待下一步。",
      cancel_requested: "正在停止本轮工作。",
      recovered: "已恢复上次记录；中断的工作没有自动重启。",
      seat_started: "正在处理任务。",
      seat_done: "已完成本轮工作并记录发言。",
      child_done: "子代理已完成工作，结果已交回所属主 agent。",
      write: "已更新项目文件",
      read: "正在读取项目文件",
      child_read: "子代理正在读取项目文件",
      child_started: "已派出子代理",
      seat_error: "本轮工作未完成",
      child_error: "子代理工作未完成",
      action_error: "操作未完成",
      round_error: "本轮工作遇到问题",
    };
    let text = labels[event.type] || "工作记录已更新。";
    if (
      [
        "write",
        "read",
        "child_read",
        "child_started",
        "seat_error",
        "child_error",
        "action_error",
        "round_error",
      ].includes(event.type) &&
      detail
    ) {
      text += `：${detail}`;
    }
    if (event.type === "round_started" && detail) text += ` ${detail}`;
    return { owner, text };
  }

  function sessionTitle(session) {
    if (session?.board?.source_seat && session.board.title) return session.board.title;
    if (session?.status === "closed" && !cleanTitle(session.title)) {
      const topic = Array.from(cleanTitle(session.topic));
      return topic.slice(0, 54).join("") + (topic.length > 54 ? "…" : "") || "已结束的圆桌";
    }
    return (
      state.titles.get(session?.id) ||
      cleanTitle(session?.title) ||
      (state.titleJobs.get(session?.id)?.pending
        ? "正在命名…"
        : state.titleErrors.has(session?.id)
          ? "标题待重试"
          : cleanTitle(session?.topic).slice(0, 54) || "未命名圆桌")
    );
  }

  function currentSummary() {
    return state.session?.id === state.selected
      ? state.session
      : state.sessions.find((item) => item.id === state.selected);
  }

  return {
    sessionMembers,
    seatName,
    memberAsset,
    turnIdentity,
    sourceIdentity,
    modelByline,
    activityEvent,
    sessionTitle,
    currentSummary,
  };
}

export function installGlobalIdentity(identity) {
  if (typeof window === "undefined") return;
  window.RoundtableIdentity = Object.freeze({
    seatName: identity.seatName,
    memberAsset: identity.memberAsset,
    turnIdentity: identity.turnIdentity,
    sourceIdentity: identity.sourceIdentity,
    modelByline: identity.modelByline,
  });
}
