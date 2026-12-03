import { RoundtableIcons } from "../shared/ui-icons.js";
import { SciStationI18n } from "../shared/interface-language.js";

export function mountChildrenPanel(identity) {
  const state = { session: null, seat: null, round: null, selected: "", opener: null, openerID: "", visible: false, items: [], signature: "", detailSignature: "", scroll: new Map() };
  let panel, list, detail, title, count, closeButton;

  const {text} = SciStationI18n;
  const labels = {
    pending: ["等待执行", "Waiting"],
    active: ["正在执行", "Running"],
    complete: ["已完成", "Completed"],
    failed: ["执行失败", "Failed"],
    interrupted: ["已中断", "Interrupted"],
    unknown: ["状态未记录", "Unknown"],
  };
  const roundLabel = round => text(`第 ${round} 轮`, `Round ${round}`);
  const taskLabel = task => task || text("未记录任务内容", "Task not recorded");

  const seatName = (seat) => identity.seatName(seat, state.session);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  };

  function errorText(child) {
    return typeof child.error === "string" ? child.error.trim() : String(child.error?.message || "").trim();
  }

  function statusOf(child) {
    switch (child.status) {
    case "pending": return "pending";
    case "running": return "active";
    case "done": return "complete";
    case "cancelled":
    case "canceled":
    case "interrupted": return "interrupted";
    case "error":
      // Earlier archives store project shutdown and user cancellation as errors.
      return /(?:^|:\s*)(?:child interrupted|context cancel(?:l)?ed|cancel(?:l)?ed by user)\.?$/i.test(errorText(child))
        ? "interrupted" : "failed";
    default: return "unknown";
    }
  }

  function summary(children = []) {
    const counts = new Map();
    for (const child of children) {
      const status = statusOf(child);
      counts.set(status, (counts.get(status) || 0) + 1);
    }
    const label = ["active", "pending", "complete", "failed", "interrupted", "unknown"]
      .filter(status => counts.has(status))
      .map(status => {
        const count = counts.get(status), [zh, en] = labels[status];
        return text(`${count} 个${zh}`, `${count} ${en.toLowerCase()}`);
      }).join(" · ");
    const state = ["active", "pending", "failed", "interrupted", "unknown", "complete"]
      .find(status => counts.has(status)) || "empty";
    return { label, state };
  }

  function displayName(child) {
    return [child.name, child.nickname, child.display_name]
      .find(value => typeof value === "string" && value.trim()) || text("子代理", "Child agent");
  }

  function avatar(child) {
    const node = el("span", "children-avatar");
    const source = String(child.model || "").split(/[/:]/, 1)[0];
    const mark = RoundtableIcons.sourceMark(source);
    node.setAttribute("aria-hidden", "true");
    if (mark) {
      const image = el("img");
      image.src = mark;
      image.alt = "";
      node.append(image);
    } else {
      node.classList.add("children-avatar-neutral");
      const svg = RoundtableIcons.iconNode("subagent"); if (svg) node.replaceChildren(svg);
    }
    return node;
  }

  function statusBadge(child) {
    const badge = el("span", "children-status", text(...labels[child.displayStatus]));
    badge.dataset.childStatus = child.displayStatus;
    return badge;
  }

  function ensurePanel() {
    if (panel?.isConnected) return true;
    const host = document.getElementById("table-view");
    if (!host) return false;
    panel = el("aside", "children-panel"); panel.id = "children-panel"; panel.hidden = true;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-labelledby", "children-panel-title");
    const header = el("header", "children-panel-heading");
    const heading = el("div", "children-panel-heading-copy");
    title = el("h2"); title.id = "children-panel-title";
    count = el("span", "children-panel-count"); count.setAttribute("aria-live", "polite");
    heading.append(title, count);
    closeButton = el("button", "btn-icon children-panel-close"); closeButton.type = "button";
    const closeSvg = RoundtableIcons.iconNode("close"); if (closeSvg) closeButton.replaceChildren(closeSvg);
    closeButton.addEventListener("click", () => close()); header.append(heading, closeButton);
    list = el("nav", "children-task-list");
    detail = el("section", "children-task-detail"); detail.id = "children-task-detail";
    detail.tabIndex = 0;
    panel.append(header, list, detail); host.append(panel);
    list.addEventListener("keydown", (event) => {
      const buttons = [...list.querySelectorAll("button[data-child-key]")];
      const index = buttons.indexOf(document.activeElement); if (index < 0) return;
      let next; if (event.key === "ArrowDown") next = Math.min(buttons.length - 1, index + 1);
      else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
      else if (event.key === "Home") next = 0; else if (event.key === "End") next = buttons.length - 1; else return;
      event.preventDefault(); buttons[next].focus(); buttons[next].click();
    });
    return true;
  }

  function children(session) {
    const result = [];
    for (const round of session?.rounds || []) {
      if (state.round !== null && Number(round.number) !== state.round) continue;
      for (const turn of round.turns || []) {
        if (state.seat && turn.seat !== state.seat) continue;
        const owner = identity.sourceIdentity?.(turn.seat, session, round.number)?.label || seatName(turn.seat);
        for (const [index, child] of (turn.children || []).entries()) {
          result.push({
            ...child, seat: turn.seat, round: round.number, owner,
            key: String(child.id || `${round.number}:${turn.seat}:${index}`),
            name: displayName(child),
            displayStatus: statusOf(child),
          });
        }
      }
    }
    return result;
  }

  function saveScroll() {
    if (detail && state.selected) state.scroll.set(state.selected, detail.scrollTop);
  }

  function select(key) {
    if (state.selected !== key) { saveScroll(); state.selected = key; state.detailSignature = ""; }
    for (const button of list.querySelectorAll("button[data-child-key]")) {
      const selected = button.dataset.childKey === key;
      button.classList.toggle("selected", selected); button.setAttribute("aria-pressed", String(selected));
    }
    renderDetail();
  }

  function missingReport(child) {
    if (child.displayStatus === "complete") return text("这项任务没有保存报告正文。", "No report was saved for this task.");
    if (child.displayStatus === "interrupted") return text("任务中断，未收到完整报告。", "The task was interrupted before the report was complete.");
    if (child.displayStatus === "failed") return text("任务失败，未收到完整报告。", "The task failed before the report was complete.");
    return text("报告将在任务完成后显示。", "The report will appear when the task finishes.");
  }

  function renderDetail() {
    const child = state.items.find((item) => item.key === state.selected);
    const signature = JSON.stringify([SciStationI18n.language, child || null]); if (signature === state.detailSignature) return;
    const sameSelection = detail.dataset.childKey === state.selected;
    const oldScroll = sameSelection ? detail.scrollTop : state.scroll.get(state.selected) || 0;
    state.detailSignature = signature; detail.dataset.childKey = state.selected; detail.replaceChildren();
    if (!child) { detail.append(el("p", "children-empty", text("这个范围内暂无子代理。", "No child agents in this selection."))); return; }
    const byline = el("div", "children-detail-byline");
    byline.dataset.childStatus = child.displayStatus;
    const identity = el("div", "children-detail-identity");
    const model = el("span", "children-model", child.model || text("未记录型号", "Model not recorded"));
    identity.append(el("strong", "", child.name), model);
    byline.append(avatar(child), identity, statusBadge(child)); detail.append(byline);
    const meta = el("div", "children-detail-meta", `${child.owner} · ${roundLabel(child.round)}`);
    detail.append(meta, el("h3", "", text("任务", "Task")), el("p", "children-task-text", taskLabel(child.task)));
    detail.append(el("h3", "", text("报告", "Report")));
    detail.append(child.text ? el("div", "children-report", child.text) : el("p", "children-empty", missingReport(child)));
    const reason = errorText(child);
    if (reason) {
      const error = el("div", "children-task-error");
      error.dataset.childStatus = child.displayStatus;
      error.append(el("strong", "", child.displayStatus === "interrupted" ? text("中断原因", "Interruption reason") : text("失败原因", "Failure reason")), el("p", "", reason));
      detail.append(error);
    }
    const timestamp = child.finished_at || child.started_at;
    if (timestamp && !Number.isNaN(new Date(timestamp).getTime())) {
      const label = child.finished_at ? text("结束", "Finished") : text("开始", "Started");
      const date = new Date(timestamp).toLocaleString(SciStationI18n.language, {month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit"});
      const time = el("time", "children-time", `${label} · ${date}`);
      time.dateTime = timestamp; detail.append(time);
    }
    detail.scrollTop = oldScroll;
  }

  function optionFor(child) {
    const button = el("button", "button ghost children-task-option");
    button.type = "button"; button.dataset.childKey = child.key; button.dataset.childStatus = child.displayStatus;
    button.setAttribute("aria-controls", detail.id);
    const identity = el("span", "children-option-identity");
    const copy = el("span", "children-option-name");
    copy.append(el("strong", "", child.name), el("span", "children-option-context",
      state.seat ? roundLabel(child.round) : `${child.owner} · ${roundLabel(child.round)}`));
    identity.append(avatar(child), copy, statusBadge(child));
    const task = el("span", "children-option-task", taskLabel(child.task));
    button.append(identity, task); button.addEventListener("click", () => select(child.key));
    return button;
  }

  function render() {
    if (!state.visible || !ensurePanel()) return;
    const items = children(state.session); state.items = items;
    title.textContent = [state.seat && seatName(state.seat), text("子代理", "Child agents")].filter(Boolean).join(" · ");
    closeButton.setAttribute("aria-label", text("关闭子代理面板", "Close child agents panel"));
    closeButton.title = text("关闭 · Esc", "Close · Esc");
    list.setAttribute("aria-label", text("选择子代理", "Select a child agent"));
    detail.setAttribute("aria-label", text("子代理任务与报告", "Child agent task and report"));
    const active = items.filter(child => child.displayStatus === "active").length;
    const total = text(`${items.length} 个子代理`, `${items.length} child ${items.length === 1 ? "agent" : "agents"}`);
    const countLabel = [state.round !== null ? roundLabel(state.round) : "", total,
      active ? text(`${active} 个正在执行`, `${active} running`) : ""].filter(Boolean).join(" · ");
    if (count.textContent !== countLabel) count.textContent = countLabel;
    const signature = JSON.stringify([SciStationI18n.language, state.seat, items.map(({key, seat, round, owner, name, task, model, displayStatus}) => ({key, seat, round, owner, name, task, model, displayStatus}))]);
    if (state.signature !== signature) {
      const scroll = list.scrollTop, focus = list.contains(document.activeElement) ? document.activeElement.dataset.childKey : "";
      state.signature = signature; list.replaceChildren(...items.map(optionFor)); list.hidden = !items.length;
      list.scrollTop = scroll;
      if (focus) [...list.querySelectorAll("button")].find((button) => button.dataset.childKey === focus)?.focus({ preventScroll: true });
    }
    const next = items.some((child) => child.key === state.selected)
      ? state.selected
      : (items.find((child) => child.displayStatus === "active" || child.displayStatus === "pending") || items[0])?.key || "";
    select(next);
  }

  function currentOpener() {
    return state.opener?.isConnected ? state.opener : state.openerID ? document.getElementById(state.openerID) : null;
  }

  function setOpenerState(expanded) {
    const opener = currentOpener();
    if (opener?.getAttribute("aria-controls") === panel.id) opener.setAttribute("aria-expanded", String(expanded));
  }

  function open({ session, seat = null, round = null, opener = null, childid = null } = {}) {
    if (!session || !ensurePanel()) return false;
    saveScroll();
    if (state.visible) setOpenerState(false);
    if (state.session?.id !== session.id) { state.scroll.clear(); state.selected = ""; }
    state.session = session; state.seat = seat || null; state.round = round === null || round === undefined ? null : Number(round);
    state.opener = opener || (panel.contains(document.activeElement) ? state.opener : document.activeElement);
    state.openerID = state.opener?.id || ""; state.visible = true;
    if (childid !== null) state.selected = String(childid);
    window.dispatchEvent(new CustomEvent("roundtable:sidepanel-open", { detail: "children" }));
    panel.hidden = false; document.body.classList.add("children-panel-open");
    setOpenerState(true); render(); closeButton.focus({ preventScroll: true }); return true;
  }

  function close({ restoreFocus = true } = {}) {
    if (!state.visible) return;
    saveScroll(); state.visible = false; panel.hidden = true; document.body.classList.remove("children-panel-open");
    setOpenerState(false);
    if (restoreFocus) currentOpener()?.focus({ preventScroll: true });
    state.opener = null; state.openerID = "";
  }

  function update(session) {
    if (!state.visible) return;
    if (!session || session.id !== state.session?.id) { close({ restoreFocus: false }); return; }
    state.session = session; setOpenerState(true); render();
  }

  window.addEventListener("roundtable:sidepanel-open", (event) => { if (event.detail === "review" || event.detail === "opinions") close({ restoreFocus: false }); });
  window.addEventListener("sci:language", render);
  document.addEventListener("keydown", (event) => { if (state.visible && event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); close(); } });
  return { open, close, update, summary };
}
