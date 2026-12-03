import {RoundtableIcons} from "../shared/ui-icons.js";
import {byId, text, local, projectBadge} from "./workspace-state.js";

const icon = key => RoundtableIcons.iconNode(key);

let toastTimer, modalCleanup = null, modalCanDismiss = null;

export function toast(msg) {
  const el = byId("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.hidden = true, 3300);
}

// Children are nodes or literal text, including arrays of rows and controls.
function appendContent(parent, children) {
  for (const child of children) {
    if (Array.isArray(child)) appendContent(parent, child);
    else if (child != null && child !== false && child !== "") parent.append(child);
  }
  return parent;
}

export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs || {})) {
    if (value != null && value !== false) node.setAttribute(name, value === true ? "" : String(value));
  }
  return appendContent(node, children);
}

export function fragment(...children) {
  return appendContent(document.createDocumentFragment(), children);
}

export function dialog(title, content, {
  wide = false,
  cleanup = null,
  canDismiss = null,
  leading = null,
  trailing = null
} = {}) {
  if (modalCleanup) modalCleanup();
  modalCleanup = cleanup;
  modalCanDismiss = canDismiss;
  byId("dialog-title").textContent = title;
  const modal = byId("modal");
  const host = byId("dialog-content");
  const footer = byId("dialog-default-footer");
  const hasForm = content?.localName === "form";
  host.classList.toggle("dialog-shell", hasForm);
  host.classList.toggle("dialog-body", !hasForm);
  host.replaceChildren(fragment(content));
  footer.hidden = hasForm;
  footer.replaceChildren();
  if (!hasForm) {
    appendContent(footer, [
      leading && el("div", {class: "dialog-footer-leading"}, leading),
      el("div", {class: "dialog-footer-trailing"}, trailing ||
        button(local("close", "关闭", "Close"), "close-dialog"))
    ]);
  }
  modal.classList.toggle("wide", wide);
  if (!modal.open) modal.showModal();
  else (modal.querySelector("[autofocus]") || byId("modal-close")).focus();
}

export function close() {
  if (!byId("modal").open) return true;
  if (modalCanDismiss && !modalCanDismiss()) return false;
  byId("modal").close();
  return true;
}
byId("modal").addEventListener("cancel", ev => {
  if (modalCanDismiss && !modalCanDismiss()) ev.preventDefault();
});
byId("modal").addEventListener("close", () => {
  // A queued close event can arrive after another workflow opens this dialog.
  if (byId("modal").open) return;
  if (modalCleanup) modalCleanup();
  modalCleanup = null;
  modalCanDismiss = null;
  byId("dialog-content").replaceChildren();
  byId("dialog-default-footer").replaceChildren();
});

export function button(label, action, options = {}) {
  const {id = "", kind = "button secondary", glyph, title, pressed, iconOnly} = options;
  return el("button", {
    type: "button", class: kind, "data-action": action, "data-id": id,
    title: title || (iconOnly ? label : null),
    "aria-label": iconOnly ? title || label : null,
    "aria-pressed": pressed == null ? null : String(pressed)
  }, glyph && icon(glyph), !iconOnly && label);
}

export function link(label, href, kind = "button secondary", glyph = "") {
  return el("a", {class: kind, href}, glyph && icon(glyph), label);
}

export function empty(title, description = "", action = null) {
  return el("div", {class: "empty"}, el("h3", {}, title),
    description && el("p", {}, description), action && el("div", {class: "actions"}, action));
}

export function panel(title, body, action = null) {
  return el("section", {class: "panel"}, el("div", {class: "panel-header"}, el("h2", {}, title), action), body);
}

export function list(rows) {
  return el("div", {class: "list"}, rows);
}

export function heading(title, sub = "", actions = null, project = null) {
  return el("div", {class: "page-head workspace-page-heading"},
    el("div", {}, el("h1", {}, project && projectBadge(project), title), sub && el("p", {}, sub)),
    el("div", {class: "head-actions"}, actions));
}

export function moreActions(actions) {
  const title = local("toolbarMoreActions", "更多操作", "More actions");
  return el("details", {class: "more-actions"}, el("summary", {class: "icon", title, "aria-label": title}, icon("more")),
    el("div", {class: "more-action-items"}, actions));
}

export function row(glyph, title, meta, control, tag = "", more = null, project = null) {
  control.classList.add("row-main");
  appendContent(control, [el("span", {class: "title"}, title), meta && el("span", {class: "meta"}, meta)]);
  return el("div", {class: "row"}, el("div", {class: "glyph"}, project ? projectBadge(project) : icon(glyph)), control,
    tag && el("span", {class: "tag status-tag"}, tag), more);
}

export function rowAction(action, id) {
  return el("button", {type: "button", class: "button ghost", "data-action": action, "data-id": id});
}

export function detailButton(kind, object) {
  const label = text("查看详情", "View details") + " · " + object.title;
  return el("button", {type: "button", class: "btn-icon", "data-inspect-object": kind, "data-id": object.id,
    "aria-label": label, title: label, "aria-pressed": "false"}, icon("sidebar"));
}
