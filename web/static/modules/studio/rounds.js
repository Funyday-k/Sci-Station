import { SciModelEffort } from "../shared/model-effort.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { isBudgetPaused } from "./continuous.js";
import { setIcon, setSeatChildrenButtonContent } from "./dom.js";
import { renderRoomUsage } from "./room.js";
import { sessionWorking, statusText } from "./state.js";
import { discussionPresets, roundDiscussion, activeItem, itemDiscussion } from "./discussion-presets.js";
import { createRoundTranscript } from "./round-transcript.js";

export { discussionPresets, roundDiscussion, activeItem, itemDiscussion };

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

  const { renderMessageBody, hostMessage, renderRounds } = createRoundTranscript(deps, openChildren, allChanges);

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
