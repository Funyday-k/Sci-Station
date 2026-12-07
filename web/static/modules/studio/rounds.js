// Seats, rounds transcript, file-change catalog, and discussion controls for Roundtable studio (#79).

import { SciMarkdown } from "../shared/scientific-markdown.js";
import { SciModelEffort } from "../shared/model-effort.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { isBudgetPaused } from "./continuous.js";
import {
  buildHostMessageArticle,
  buildTurnMessageArticle,
  setIcon,
  setSeatChildrenButtonContent,
  setTurnChildrenButtonContent,
} from "./dom.js";
import { renderRoomUsage } from "./room.js";
import { decodeReference, paperHref } from "./science-meeting.js";
import { detailText, sessionWorking, statusText } from "./state.js";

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

export function modelChanges(session) {
  const changes = [];
  for (const round of session?.rounds || []) {
    for (const turn of round.turns || []) {
      for (const [index, change] of (turn.changes || []).entries()) {
        changes.push({
          ...change,
          round: round.number,
          seat: turn.seat,
          revision: `${round.number}:${turn.seat}:${index}`,
          at: turn.finished_at || round.created_at,
        });
      }
    }
  }
  return changes;
}

const closedFileCatalogs = new WeakMap();

export function closedFileCatalog(session) {
  if (closedFileCatalogs.has(session)) return closedFileCatalogs.get(session);
  const applied = new Map();
  const changeKey = (seat, change) => JSON.stringify([seat, change.path, change.before, change.after]);
  const eventTimes = new Map(
    (session.events || [])
      .filter((event) => event.operation_id && ["write", "user_write"].includes(event.type))
      .map((event) => [event.operation_id, event.at]),
  );
  for (const [index, operation] of (session.operations || []).entries()) {
    if (operation.status !== "applied" || !operation.change) continue;
    const key = changeKey(operation.seat, operation.change);
    const list = applied.get(key) || [];
    list.push({ index, round: operation.round, at: eventTimes.get(operation.id) });
    applied.set(key, list);
  }
  // Report IDs enumerate model changes in round order, followed by host saves.
  const cited = [
    ...modelChanges(session),
    ...(session.user_changes || []).map(({ change, at }, index) => ({
      ...change,
      at,
      seat: "user",
      revision: `user:${index}`,
    })),
  ];
  for (const change of cited) {
    const operation = applied.get(changeKey(change.seat, change))?.shift();
    if (!operation) continue;
    if (change.seat === "user") change.round = operation.round;
    change.operationIndex = operation.index;
    change.at = operation.at || change.at;
  }
  const reviewable = cited.filter((change) => change.path);
  const orderedByWrite = reviewable.every((change) => Number.isInteger(change.operationIndex));
  const orderedByTime = reviewable.every((change) => Number.isFinite(Date.parse(change.at)));
  if (orderedByWrite) reviewable.sort((a, b) => a.operationIndex - b.operationIndex);
  else if (orderedByTime) reviewable.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const catalog = { cited, reviewable, hasChronology: orderedByWrite || orderedByTime };
  closedFileCatalogs.set(session, catalog);
  return catalog;
}

export function bindDiscussionPresetListeners({ $, discussionChoice, paintDiscussionControls }) {
  $("run-preset").addEventListener("change", () => {
    const choice = discussionChoice();
    choice.preset = $("run-preset").value;
    paintDiscussionControls();
  });
  $("run-phase").addEventListener("change", () => {
    const choice = discussionChoice();
    choice.phases[choice.preset] = $("run-phase").value;
    paintDiscussionControls();
  });
}

export function createRoundsController(deps) {
  const { $, state, api, identity, paintTextLimit } = deps;
  const latestRound = () => state.session?.rounds?.at(-1);

  function allChanges() {
    return state.session?.status === "closed"
      ? closedFileCatalog(state.session).reviewable
      : modelChanges(state.session);
  }

  function paintSeatAvailability() {
    const room = deps.getRoom();
    const enabled = !state.writing && room.canEditSeats(state.session);
    for (const button of $("member-seats").querySelectorAll(".seat-edit")) {
      button.disabled = !enabled;
      button.title = enabled ? button.getAttribute("aria-label") : "会议空闲时可更改席位";
    }
    room.seatEditor.update(state.session, state.writing);
  }

  function openChildren({ seat = "", round = null, opener = document.activeElement } = {}) {
    if (!state.session || !deps.getRoom()) return;
    deps.closeChanges(false);
    deps.getRoom().children.open({ session: state.session, seat, round, opener });
  }

  function renderSeats() {
    const members = identity.sessionMembers();
    const session = state.session;
    $("chat-header").hidden = !session;
    if (!session) {
      deps.getRoom()?.seatEditor.update(null, state.writing);
      return;
    }
    const orbit = $("member-orbit");
    const cards = $("member-seats");
    const identities = JSON.stringify([session.id, members]);
    if (cards.dataset.members !== identities) {
      cards.dataset.members = identities;
      const focused = cards.contains(document.activeElement) ? document.activeElement.id : "";
      orbit.replaceChildren();
      cards.replaceChildren();
      for (const [index, member] of members.entries()) {
        const id = member.id;
        const label = identity.seatName(id);
        const src = identity.memberAsset(id);
        const pic = (className) => {
          const node = document.createElement(src ? "img" : "span");
          node.className = className;
          if (src) {
            node.src = src;
            node.alt = "";
          } else {
            node.classList.add("neutral-model");
            node.setAttribute("aria-hidden", "true");
            setIcon(node, "model");
          }
          return node;
        };
        if (index < 3) orbit.append(pic("context-avatar"));
        const card = document.createElement("article");
        card.className = "seat";
        card.id = "seat-" + id;
        card.dataset.memberId = id;
        const identityBox = document.createElement("div");
        identityBox.className = "seat-identity";
        const copy = document.createElement("div");
        copy.className = "seat-copy";
        const primary = document.createElement("div");
        primary.className = "seat-primary";
        const name = document.createElement("strong");
        name.textContent = label;
        name.title = label;
        primary.append(name);
        if (index === 0) {
          const chief = document.createElement("span");
          chief.className = "chief-label";
          chief.textContent = "首席";
          primary.append(chief);
        }
        const model = document.createElement("div");
        model.className = "seat-model";
        model.textContent = [
          member.model && member.model !== member.label ? member.model : "",
          member.effort ? SciModelEffort.label(member.effort) : "",
        ].filter(Boolean).join(" · ");
        model.title = model.textContent;
        copy.append(primary, model);
        identityBox.append(pic("person-avatar"), copy);
        const status = document.createElement("div");
        status.className = "seat-status";
        const indicator = document.createElement("span");
        indicator.className = "seat-indicator";
        indicator.setAttribute("aria-hidden", "true");
        const stateLabel = document.createElement("span");
        stateLabel.id = "status-" + id;
        status.append(indicator, stateLabel);
        const actions = document.createElement("div");
        actions.className = "seat-row-actions";
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "button ghost small seat-edit";
        edit.id = "seat-edit-" + id;
        const editDetail = document.createElement("span");
        editDetail.className = "seat-edit-detail";
        editDetail.textContent = "与思考";
        edit.append("模型", editDetail);
        edit.setAttribute("aria-label", `编辑 ${label} 的模型与思考程度`);
        edit.setAttribute("aria-haspopup", "dialog");
        edit.addEventListener("click", () => deps.getRoom()?.seatEditor.open(state.session, id, edit));
        const children = document.createElement("button");
        children.type = "button";
        children.className = "button secondary small child-entry";
        children.id = `children-open-${id}-all`;
        children.setAttribute("aria-controls", "children-panel");
        children.setAttribute("aria-haspopup", "dialog");
        children.addEventListener("click", () => openChildren({ seat: id, opener: children }));
        actions.append(edit, children);
        card.append(identityBox, status, actions);
        cards.append(card);
      }
      state.seatKeys = {};
      $("seats-label").textContent = "席位 " + members.length;
      if (focused) $(focused)?.focus({ preventScroll: true });
    }
    const round = latestRound();
    const turns = round?.turns || [];
    const running = session.status === "running";
    const drafting = session.agenda_draft_status === "drafting";
    $("table-center-state").dataset.busy = String(drafting || running);
    for (const member of members) {
      const id = member.id;
      const turn = turns.find((item) => item.seat === id);
      const draftingChair = drafting && id === members[0]?.id;
      const active = draftingChair || (running && turn?.status === "running");
      const node = $("seat-" + id);
      const handoff = Boolean(
        member.previous_model &&
        (session.rounds || []).every((item) => (
          item.number <= (member.switched_after_round || 0) ||
          (item.turns || []).every((t) => t.seat !== id)
        )),
      );
      node.classList.toggle("active", active);
      node.classList.toggle("error", !handoff && turn?.status === "error");
      const status = $("status-" + id);
      status.textContent = draftingChair ? "起草中"
        : active ? "工作中"
        : session.status === "closed" ? "已结束"
        : handoff ? "待接续"
        : turn ? statusText(turn.status)
        : round ? "旁听本轮" : "已入席";
      status.title = handoff
        ? `该席由 ${member.previous_model} 更换至 ${member.model}，新模型将在下次发言时接续公开上下文`
        : "";
      const tasks = (session.rounds || []).flatMap((item) => (
        (item.turns || []).filter((t) => t.seat === id).flatMap((t) => t.children || [])
      ));
      const summary = deps.getRoom()?.children.summary(tasks);
      const key = JSON.stringify([SciStationI18n.language, tasks.length, summary]);
      if (state.seatKeys[id] !== key) {
        state.seatKeys[id] = key;
        const button = $(`children-open-${id}-all`);
        setSeatChildrenButtonContent(button, tasks.length);
        button.dataset.childEntryState = summary?.state || (tasks.length ? "complete" : "empty");
        const label = SciStationI18n.text(`${identity.seatName(id)} 的子代理`, `Child agents for ${identity.seatName(id)}`);
        button.setAttribute("aria-label", [label, summary?.label].filter(Boolean).join(" · "));
        button.title = summary?.label || SciStationI18n.text("查看该席位的子代理", "View child agents for this seat");
      }
    }
    paintSeatAvailability();
    const activeSeats = turns.filter((turn) => turn.status === "running").map((turn) => identity.seatName(turn.seat));
    $("table-center-state").textContent = activeSeats.length
      ? activeSeats.join("、") + " 正在工作"
      : session.status === "closed" ? "会议已结束"
      : drafting ? "会前准备中"
      : running ? "正在准备工作"
      : round ? "等待你的下一步" : "等待开始";
  }

  function renderMessageBody(article, source, cache) {
    SciMarkdown.render(article.querySelector(".message-body"), source, { headingShift: 3, cache });
    article.querySelector(".message-header").append(SciMarkdown.copyButton(source));
  }

  function hostMessage(text, at, target = "", round = 0, automatic = false) {
    const recipient = target && (round ? identity.sourceIdentity(target, state.session, round).label : identity.seatName(target));
    const label = automatic ? "持续推进 · 下一轮任务" : recipient ? `→ ${recipient}` : "";
    const article = buildHostMessageArticle({ label, at, automatic });
    if (round) article.id = `round-${round}-host`;
    renderMessageBody(article, text, true);
    for (const item of state.session?.materials || []) {
      if ((item.added_round || 0) !== round) continue;
      const source = decodeReference(item.excerpt);
      if (!source || !source.projectId || source.projectId !== state.session.project_id) continue;
      const cite = document.createElement("div");
      cite.className = "ai-source provenance-rail";
      const link = document.createElement("a");
      link.href = paperHref(source);
      link.className = "provenance-link";
      const page = SciStationI18n.text(`第 ${source.page} 页`, `p. ${source.page}`);
      link.textContent = [source.title, page].filter(Boolean).join(" · ");
      cite.append(link);
      article.querySelector(".message-content").append(cite);
    }
    return article;
  }

  function renderRounds() {
    const session = state.session;
    const rounds = session?.rounds || [];
    $("no-rounds").hidden = rounds.length > 0 || session?.agenda_draft_status === "drafting";
    const singleSeatSubagent = !session?.lab_thread && (state.settings?.max_children ?? 1) >= 1 && identity.sessionMembers(session).length === 1;
    $("no-rounds").textContent = singleSeatSubagent
      ? SciStationI18n.text(
        "点击“开始”启动圆桌；仅 1 位成员时将要求其调用至少 1 个子代理参与讨论。",
        "Click Start to begin; a single-model roundtable requires calling at least one sub-agent.",
      )
      : SciStationI18n.text("点击“开始”，让参与者回应。", "Click Start to invite participants to respond.");
    const key = JSON.stringify([
      session?.topic, session?.members, session?.materials, rounds, session?.events, session?.status === "running",
    ]);
    if (state.roundsKey === key) return;
    const firstRender = state.roundsKey === "";
    state.roundsKey = key;
    const scroll = $("table-scroll");
    const previousTop = scroll.scrollTop;
    const nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 110;
    const openDetails = new Set(
      [...$("rounds").querySelectorAll("details[open]")].map((node) => node.dataset.key),
    );
    $("rounds").replaceChildren();
    if (session?.topic) $("rounds").append(hostMessage(session.topic, session.created_at));
    let currentRound = 0;
    const eventRounds = new Map();
    for (const event of session?.events || []) {
      if (event.type === "round_started") currentRound = event.round || currentRound + 1;
      eventRounds.set(event, event.round || currentRound);
    }
    let latestUseful = null;
    for (const round of rounds) {
      const section = document.createElement("section");
      section.className = "round";
      section.id = `round-${round.number}`;
      const title = document.createElement("h2");
      title.className = "sr-only";
      title.textContent = SciStationI18n.text(`第 ${round.number} 轮`, `Round ${round.number}`);
      section.append(title);
      const actual = roundDiscussion(round);
      const context = document.createElement("details");
      context.className = "round-discussion-context";
      context.dataset.key = "round-info-" + round.number;
      context.open = openDetails.has(context.dataset.key);
      const roundLabel = document.createElement("summary");
      roundLabel.textContent = title.textContent;
      const roundMode = document.createElement("span");
      roundMode.textContent = `${discussionPresets[actual.preset].label}${actual.preset !== "work" ? ` · ${discussionPresets[actual.preset].phases[actual.phase]}` : ""} · 只读`;
      context.append(roundLabel, roundMode);
      if (round.project_rules?.length) {
        const details = document.createElement("details");
        details.className = "round-project-rules";
        details.dataset.key = `${round.number}-project-rules`;
        details.open = openDetails.has(details.dataset.key);
        const summary = document.createElement("summary");
        summary.textContent = `项目规则 · ${round.project_rules.length} 条`;
        const versions = document.createElement("ul");
        for (const rule of round.project_rules) {
          const entry = document.createElement("li");
          const digest = document.createElement("code");
          digest.textContent = rule.digest;
          entry.append(`${rule.path} · `, digest);
          versions.append(entry);
        }
        details.append(summary, versions);
        context.append(details);
      }
      if (round.plugin_guidance?.length) {
        const details = document.createElement("details");
        details.className = "round-project-rules round-plugin-guidance";
        details.dataset.key = round.number + "-plugin-guidance";
        details.open = openDetails.has(details.dataset.key);
        const summary = document.createElement("summary");
        summary.textContent = "本轮插件 · " + round.plugin_guidance.length + " 个";
        const items = document.createElement("ul");
        for (const plugin of round.plugin_guidance) {
          const entry = document.createElement("li");
          const name = document.createElement("strong");
          name.textContent = (plugin.name || plugin.id) + " · " + plugin.version;
          const guidance = document.createElement("p");
          guidance.textContent = plugin.round_guidance;
          entry.append(name, guidance);
          items.append(entry);
        }
        details.append(summary, items);
        context.append(details);
      }
      section.append(context);
      if (round.note || session.materials?.some((item) => item.added_round === round.number && decodeReference(item.excerpt))) {
        section.append(hostMessage(round.note || "", round.created_at, round.target, round.number, round.auto === true));
      }
      const turns = (round.turns || [])
        .map((turn, index) => ({ turn, index }))
        .sort((a, b) => {
          const first = Date.parse(a.turn.started_at);
          const second = Date.parse(b.turn.started_at);
          return Number.isFinite(first) && Number.isFinite(second) ? first - second : a.index - b.index;
        });
      for (const { turn } of turns) {
        const speaker = identity.turnIdentity(turn, session, round);
        const showModel = speaker.model && speaker.model !== speaker.label;
        const progress = turn.status === "running" ? "正在工作…" : turn.status === "error" ? "未完成" : "";
        const article = buildTurnMessageArticle({ speaker, showModel, turn, progress, roundLabel: roundLabel.textContent });
        article.className = "message agent-message ai-message";
        article.id = `round-${round.number}-${turn.seat}`;
        article.dataset.speakerModel = speaker.model;
        article.dataset.speakerEffort = speaker.effort;
        if (turn.text) renderMessageBody(article, turn.text, turn.status !== "running");
        const events = (session.events || []).filter(
          (event) =>
            event.seat === turn.seat &&
            eventRounds.get(event) === round.number &&
            !["seat_started", "seat_done"].includes(event.type) &&
            !event.type.startsWith("child_") &&
            !event.type.startsWith("report_"),
        );
        const children = turn.children || [];
        const changes = turn.changes || [];
        if (children.length) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "button ghost small child-entry";
          setTurnChildrenButtonContent(button, children.length);
          button.id = `children-open-${turn.seat}-${round.number}`;
          const childSummary = deps.getRoom()?.children.summary(children);
          button.setAttribute("aria-controls", "children-panel");
          button.setAttribute("aria-haspopup", "dialog");
          button.setAttribute("aria-expanded", "false");
          if (childSummary) button.dataset.childEntryState = childSummary.state;
          button.title = childSummary?.label || SciStationI18n.text("查看本轮子代理", "View child agents for this turn");
          button.addEventListener("click", () => openChildren({ seat: turn.seat, round: round.number, opener: button }));
          article.querySelector(".message-content").append(button);
        }
        if (changes.length || events.length || turn.error) {
          const details = document.createElement("details");
          details.className = "disclosure disclosure--quiet message-work";
          details.dataset.key = `${round.number}-${turn.seat}-work`;
          details.open = openDetails.has(details.dataset.key);
          const summary = document.createElement("summary");
          summary.textContent = [
            changes.length ? SciStationI18n.text(`${changes.length} 次修改`, `${changes.length} file edits`) : "",
            events.length ? SciStationI18n.text(`工具记录 · ${events.length}`, `Tool timeline · ${events.length}`) : "",
            turn.error ? SciStationI18n.text("查看错误", "View error") : "",
          ].filter(Boolean).join(" · ");
          details.append(summary);
          const inner = document.createElement("div");
          inner.className = "message-work-inner";
          if (turn.error) {
            const error = document.createElement("div");
            error.className = "turn-error";
            error.textContent = detailText(turn.error);
            inner.append(error);
          }
          if (events.length) {
            const heading = document.createElement("h4");
            heading.textContent = SciStationI18n.text("工具记录", "Tool events");
            inner.append(heading);
            for (const event of events) {
              const line = document.createElement("div");
              line.className = "tool-event";
              line.textContent = identity.activityEvent(event).text;
              inner.append(line);
            }
          }
          if (changes.length) {
            const heading = document.createElement("h4");
            heading.textContent = SciStationI18n.text("文件改动", "File edits");
            inner.append(heading);
            for (const [changeIndex, change] of changes.entries()) {
              const button = document.createElement("button");
              button.type = "button";
              button.className = "button ghost small turn-change";
              button.textContent = `${change.path} ↗`;
              button.addEventListener("click", () => {
                deps.openChanges(
                  {
                    ...change,
                    round: round.number,
                    seat: turn.seat,
                    revision: `${round.number}:${turn.seat}:${changeIndex}`,
                  },
                  button,
                );
              });
              inner.append(button);
            }
          }
          details.append(inner);
          article.querySelector(".message-content").append(details);
        }
        section.append(article);
        if (turn.text) latestUseful = article;
      }
      const checkpoint = round.checkpoint;
      if (checkpoint?.items?.length) {
        const details = document.createElement("details");
        details.className = "round-checkpoint";
        details.dataset.key = `${round.number}-checkpoint`;
        details.open = openDetails.has(details.dataset.key);
        const summary = document.createElement("summary");
        const through = Number(checkpoint.through_round) || round.number;
        summary.textContent = `阶段摘要 · 截至第 ${through} 轮`;
        const list = document.createElement("ul");
        for (const item of checkpoint.items) {
          const row = document.createElement("li");
          row.append(document.createTextNode(item.text || ""));
          if (item.round && item.seat) {
            const source = document.createElement("button");
            source.type = "button";
            source.className = "button ghost small continuous-source";
            source.textContent = `第 ${item.round} 轮 · ${identity.sourceIdentity(item.seat, session, item.round, item).label}`;
            source.addEventListener("click", () => {
              const navigated = deps.getRoom()?.reportUI.jump(Number(item.round), item.seat, item.model);
              if (!navigated) {
                const target = document.getElementById(`round-${item.round}-${item.seat}`);
                target?.scrollIntoView({ behavior: "smooth", block: "center" });
                target?.focus({ preventScroll: true });
              }
            });
            row.append(document.createTextNode(" "), source);
          }
          list.append(row);
        }
        details.append(summary, list);
        section.append(details);
      }
      $("rounds").append(section);
    }
    deps.getRoom()?.reportUI.linkStatements($("rounds"), session);
    if (state.anchor) {
      state.anchor = "";
      requestAnimationFrame(deps.scrollAnchor);
    } else if (firstRender || nearBottom) {
      requestAnimationFrame(() => {
        if (firstRender && latestUseful) deps.scrollToMessage(latestUseful, "end");
        else scroll.scrollTop = scroll.scrollHeight;
        $("latest-message").hidden = true;
      });
    } else {
      requestAnimationFrame(() => {
        scroll.scrollTop = previousTop;
        $("latest-message").hidden = false;
      });
    }
    const changes = allChanges();
    const count = new Set(changes.map((change) => change.path)).size;
    $("files-toggle").hidden = !count;
    $("change-count").hidden = !count;
    $("change-count").textContent = count;
    const reviewLabel = `查看 ${count} 个文件的改动`;
    $("files-toggle").setAttribute("aria-label", reviewLabel);
    $("files-toggle").title = reviewLabel;
    if (!count) deps.closeChanges(false);
    deps.renderChanges();
  }

  function discussionChoice() {
    const id = state.selected || "new";
    if (!state.discussionChoices.has(id)) {
      const last = latestRound();
      const active = activeItem(state.session);
      const preset = state.session?.preset || state.session?.agenda_preset;
      const previous = active ? itemDiscussion(active, preset) : roundDiscussion(last || { preset });
      state.discussionChoices.set(id, {
        preset: previous.preset,
        phases: { review: "proposal", prioritize: "proposal", forum: "proposal", [previous.preset]: previous.phase },
        observed: 0,
        activeItem: active?.id || "",
      });
    }
    return state.discussionChoices.get(id);
  }

  function syncDiscussionRound(session) {
    const choice = discussionChoice();
    const active = activeItem(session);
    if ((active?.id || "") !== choice.activeItem) {
      choice.activeItem = active?.id || "";
      if (active) {
        const next = itemDiscussion(active, session.preset);
        choice.preset = next.preset;
        choice.phases[next.preset] = next.phase;
      }
    }
    const last = session?.rounds?.at(-1);
    if (!last || sessionWorking(session) || (last.turns || []).some((turn) => ["running", "pending"].includes(turn.status))) return;
    if (last.number <= choice.observed) return;
    choice.observed = last.number;
    // Saved template stages advance only when the server has completed that agenda item.
    if (session.agenda?.some((item) => item.phase && item.id === last.agenda_item_id)) return;
    const actual = roundDiscussion(last);
    const participants = identity.sessionMembers(session).map((member) => member.id);
    const expectedSeats = last.target ? [last.target] : actual.phase === "synthesis" ? participants.slice(0, 1) : participants;
    const complete = last.turns?.length &&
      last.turns.every((turn) => turn.status === "done" && !turn.error) &&
      expectedSeats.every((seat) => last.turns.some((turn) => turn.seat === seat && turn.status === "done"));
    if (complete && actual.preset !== "work" && choice.preset === actual.preset && choice.phases[actual.preset] === actual.phase) {
      choice.phases[actual.preset] = ({ proposal: "challenge", challenge: "synthesis", synthesis: "synthesis" })[actual.phase];
    }
  }

  function budgetContinuationPending() {
    return isBudgetPaused(state.session) && $("run-continuous-enabled").checked;
  }

  function paintDiscussionControls() {
    const choice = discussionChoice();
    const running = sessionWorking(state.session);
    const closed = state.session?.status === "closed";
    const continuous = state.session?.continuous;
    const budgetPaused = budgetContinuationPending();
    const active = continuous?.status === "active" && !continuous.manual;
    const locked = Boolean(state.writing || state.rebinding || running || closed || budgetPaused || active);
    const previous = latestRound();
    const current = (budgetPaused || active) && previous ? roundDiscussion(previous) : null;
    const selectedPreset = current?.preset ?? choice.preset;
    const preset = discussionPresets[selectedPreset];
    const t = SciStationI18n.text;
    const automaticPhase = budgetPaused && selectedPreset !== "work" ? t("由持续推进选择", "Chosen by Continuous Progress") : "";
    const phase = automaticPhase ? "" : selectedPreset === "work" ? "work" : current?.phase ?? choice.phases[selectedPreset];
    $("run-preset").disabled = locked;
    $("run-phase").disabled = locked;
    $("run-preset").value = selectedPreset;
    $("run-phase-field").hidden = selectedPreset === "work";
    const phaseKey = selectedPreset + ":" + phase + ":" + automaticPhase;
    if ($("run-phase").dataset.phaseKey !== phaseKey) {
      const phases = automaticPhase ? [["", automaticPhase]] : Object.entries(preset.phases);
      $("run-phase").replaceChildren(...phases.map(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        return option;
      }));
      $("run-phase").value = phase;
      $("run-phase").dataset.phaseKey = phaseKey;
    }
    const chief = identity.sessionMembers()[0];
    $("run-note").placeholder = phase === "synthesis" && chief
      ? t(`默认由首席 ${identity.seatName(chief.id)} 汇总，输入 @ 可点名其他席位…`, `Chair ${identity.seatName(chief.id)} will summarize. Type @ to choose a different seat…`)
      : t("发送消息，输入 @ 点名席位…", "Write a message. Type @ to mention a seat…");
    const shown = current || ((running || closed) && previous ? roundDiscussion(previous) : choice);
    $("meeting-mode-label").textContent = discussionPresets[shown.preset].label;
    $("meeting-mode-access").textContent = "只读";
    $("round-settings").hidden = Boolean(closed);
  }

  function paintRunSubmit() {
    const runMaterials = deps.getRunMaterials();
    $("run-empty-models").hidden = state.catalogStatus !== "empty";
    $("run-submit").disabled = state.catalogStatus !== "ready" || state.writing || sessionWorking(state.session) || !state.session ||
      state.session.status === "closed" || state.session.agenda_draft_status === "drafting" ||
      budgetContinuationPending() ||
      runMaterials.busy() || runMaterials.failed();
  }

  function updateControls() {
    deps.getSetup()?.setBusy(state.writing);
    if (state.writing) deps.getCreateCommands().close();
    const reportUI = deps.getRoom()?.reportUI;
    if (!reportUI) return;
    const running = sessionWorking(state.session);
    const continuousUI = deps.getContinuousUI();
    const runMaterials = deps.getRunMaterials();
    const runCommands = deps.getRunCommands();
    const seatMention = deps.getSeatMention();
    reportUI.setBusy(state.writing);
    continuousUI.update(state.session);
    continuousUI.setBusy(state.writing || state.rebinding);
    renderRoomUsage($, state.session, identity.seatName);
    paintRunSubmit();
    paintSeatAvailability();
    const runLocked = state.writing || running || !state.session || state.session.status === "closed";
    $("run-commands").disabled = runLocked;
    $("run-plugins").disabled = runLocked;
    if (state.catalogStatus !== "ready") $("run-continuous-resume").disabled = true;
    $("studio-mention-seat").disabled = runLocked;
    runMaterials.setDisabled(runLocked);
    if (runLocked) runCommands.close();
    if (state.writing || running) seatMention.setContext();
    paintDiscussionControls();
    paintTextLimit("run-note");
    $("run-note").disabled = state.writing || running;
    $("cancel-run").hidden = !running || continuousUI.isActive();
    $("cancel-run").disabled = state.writing;
    $("run-submit").hidden = running;
    const continuousStatus = state.session?.continuous?.status;
    const continuousRequest = continuousUI.payload(state.session?.topic);
    const progressButton = $("progress-toggle");
    const progressNames = { configured: "已配置持续推进", active: "持续推进中", paused: "推进已暂停", completed: "本段已完成" };
    progressButton.hidden = !progressNames[continuousStatus];
    progressButton.textContent = state.session?.continuous?.manual ? "推进记录" : progressNames[continuousStatus] || "推进记录";
    if (progressButton.hidden && !$("progress-drawer").hidden) deps.showRoomDrawer();
    const t = SciStationI18n.text;
    const budgetPaused = budgetContinuationPending();
    const label = state.writing ? t("正在发送…", "Sending…") : continuousRequest
      ? continuousStatus === "completed" ? t("再次发起持续推进", "Restart continuous rounds")
        : budgetPaused ? t("请确认继续下一个预算窗口", "Confirm continuation in the next budget window")
        : continuousStatus === "paused" ? t("继续推进", "Resume continuous rounds") : t("开始持续推进", "Start continuous rounds")
      : state.session?.rounds?.length ? t("发送", "Send") : t("开始", "Start");
    $("run-submit").title = label;
    $("run-submit").setAttribute("aria-label", label);
    $("run-hint").textContent = running
      ? continuousUI.isActive() ? "持续推进中，记录会自动更新；可随时暂停" : "本轮进行中，记录会自动更新"
      : continuousRequest ? "持续推进由本机服务按限额执行，可随时暂停" : "每次发起推进一轮";
  }

  function bindRoundControlListeners() {
    bindDiscussionPresetListeners({ $, discussionChoice, paintDiscussionControls });
    window.addEventListener("meeting-agenda-compose", (event) => {
      const { sessionId, title, preset, phase } = event.detail || {};
      if (sessionId !== state.selected || !state.session || state.session.status === "closed" || !Object.hasOwn(discussionPresets, preset)) return;
      const choice = discussionChoice();
      choice.preset = preset;
      if (Object.hasOwn(discussionPresets[preset].phases, phase)) choice.phases[preset] = phase;
      const note = $("run-note");
      if (title) {
        const lines = note.value.split("\n");
        const old = state.agendaNote ? lines.lastIndexOf(state.agendaNote) : -1;
        if (old >= 0) lines.splice(old, 1);
        const entered = lines.includes(title);
        if (!entered) {
          if (!lines.length || (lines.length === 1 && !lines[0])) lines.splice(0, lines.length, title);
          else lines.push(title);
        }
        note.value = lines.join("\n");
        state.agendaNote = entered ? "" : title;
      }
      paintDiscussionControls();
      paintTextLimit("run-note");
      deps.openRoomTab("chat", { focus: true });
    });
    $("latest-message").addEventListener("click", () => {
      $("table-scroll").scrollTop = $("table-scroll").scrollHeight;
      $("latest-message").hidden = true;
    });
    $("table-scroll").addEventListener("scroll", () => {
      if ($("table-scroll").scrollHeight - $("table-scroll").scrollTop - $("table-scroll").clientHeight < 110) {
        $("latest-message").hidden = true;
      }
    });
  }

  return {
    latestRound,
    allChanges,
    paintSeatAvailability,
    renderSeats,
    openChildren,
    renderMessageBody,
    hostMessage,
    renderRounds,
    discussionChoice,
    syncDiscussionRound,
    paintDiscussionControls,
    paintRunSubmit,
    updateControls,
    bindRoundControlListeners,
  };
}
