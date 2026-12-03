// Meeting room reveal and reference navigation helpers for Roundtable studio (#45).

import { SciStationNav } from "../shell/workspace-nav.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { formatUsageSummary, renderUsageSummary, usageRateRevisions } from "../shared/usage-format.js";

const paintedUsage = new WeakMap();

export function renderRoomUsage($, session, seatName) {
  const disclosure = $("room-usage");
  disclosure.hidden = !session;
  let view = paintedUsage.get(disclosure);
  if (!view) {
    view = {};
    paintedUsage.set(disclosure, view);
    disclosure.addEventListener("toggle", () => {
      if (disclosure.open && view.session && !view.detailPainted) {
        renderRoomUsageDetails($, view.session, seatName);
        view.detailPainted = true;
      }
    });
  }
  const { language, text } = SciStationI18n;
  if (session === view.session && language === view.language) return;
  if (session?.id !== view.session?.id) disclosure.open = false;
  Object.assign(view, { session, language, detailPainted: false });
  $("room-usage-detail").replaceChildren();
  $("room-seat-usage").replaceChildren();
  if (!session) return;

  const usage = session.usage?.schema_version === 1 ? session.usage : null;
  const { total, status } = formatUsageSummary(usage?.summary);
  const measured = total
    ? text(`${total.value} Token`, `${total.value} tokens`)
    : status.find(item => item.id === "missing")?.label || text("Token 总量未知", "Token total unavailable");
  const coverage = status.find(item => item.id === "partial")?.label;
  $("room-usage-summary").textContent = [text("会话用量", "Session usage"), measured, coverage].filter(Boolean).join(" · ");
  if (disclosure.open) {
    renderRoomUsageDetails($, session, seatName);
    view.detailPainted = true;
  }
}

function renderRoomUsageDetails($, session, seatName) {
  const usage = session.usage?.schema_version === 1 ? session.usage : null;
  const summary = usage?.summary;
  renderUsageSummary($("room-usage-detail"), summary, {
    compact: true,
    rateRevisions: summary ? usageRateRevisions(session, { summary }) : undefined,
  });

  const list = $("room-seat-usage");
  const rows = [];
  const bySeat = usage?.by_seat || {};
  for (const seat of session.seats || []) {
    if (!Object.hasOwn(bySeat, seat)) continue;
    const row = list.ownerDocument.createElement("li");
    const name = list.ownerDocument.createElement("strong");
    name.textContent = seatName(seat, session);
    const detail = list.ownerDocument.createElement("div");
    const summary = bySeat[seat];
    renderUsageSummary(detail, summary, {
      compact: true, totalsOnly: true, rateRevisions: summary ? usageRateRevisions(session, { seat, summary }) : undefined,
    });
    row.append(name, detail);
    rows.push(row);
  }
  list.replaceChildren(...rows);
  list.hidden = !rows.length;
}

export function revealRoomTarget(
  target,
  agenda,
  {
    $,
    state,
    switchView,
    showRoomDrawer,
    openRoomTab,
    scrollToMessage,
    locationObj = location,
  },
) {
  if (state.view !== "table") switchView("table");
  if (agenda) {
    showRoomDrawer("agenda-toggle");
  } else {
    openRoomTab("chat");
  }
  requestAnimationFrame(() => {
    if (!target.isConnected) return;
    if (agenda) target.scrollIntoView({ block: "nearest" });
    else {
      const url = new URL(locationObj.href);
      url.hash = target.id;
      SciStationNav.commitURL(url, "replace");
      scrollToMessage(target);
      $("latest-message").hidden = false;
    }
    target.tabIndex = -1;
    target.classList.add("meeting-source-focus");
    target.focus({ preventScroll: true });
  });
}
