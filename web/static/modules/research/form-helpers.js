export function createFormHelpers(E) {
  const {$, el, fragment, button, close} = E;
  const copy = (zh, en) => E.text?.(zh, en) ?? zh;
  const local = (key, zh, en) => E.local?.(key, zh, en) ?? copy(zh, en);
  const field = (label, content) => el("label", {class: "field"}, el("span", {}, label), content);

  function input(name, value = "", options = {}) {
    return el("input", {name, value: value ?? "", ...options});
  }

  function area(name, value = "", options = {}) {
    return el("textarea", {name, ...options}, value ?? "");
  }

  function option(value, label, current) {
    return el("option", {value, selected: String(value) === String(current)}, label);
  }

  function select(name, items, current, label = "", disabled = false) {
    return el("select", {name, "aria-label": label || null, disabled},
      items.map(([value, title]) => option(value, title, current)));
  }

  function split(s) {
    return String(s || "").split(/[,，;；\n]+/).map(s => s.trim()).filter(Boolean);
  }

  const value = (f, name) => String(f.elements.namedItem(name)?.value || "").trim();
  const chosen = (f, name) => [...f.querySelectorAll('input[name="' + name + '"]:checked')].map(i => i.value);
  const formStatus = () => fragment(el("p", {class: "error", "data-error": true, role: "alert"}),
    el("p", {class: "status", "data-status": true, role: "status"}));

  function formFooter(label, deletion = "") {
    let removeButton = null;
    if (deletion) {
      let title = copy("删除", "Delete");
      if (deletion.startsWith("project:")) title = local("projectArchiveAction", "归档项目", "Archive Project");
      if (deletion.startsWith("paper:")) title = copy("从共享文献库删除", "Delete from Shared Library");
      removeButton = button(title, "confirm-delete", {id: deletion, kind: "bare danger"});
    }
    return fragment(formStatus(), el("div", {class: "form-foot"}, removeButton,
      el("button", {type: "button", class: "button", "data-action": "close-dialog"}, local("appCancel", "取消", "Cancel")),
      el("button", {type: "submit", class: "button primary"}, label)));
  }

  let formEpoch = 0;

  function bindForm(onSubmit) {
    const f = $("dialog-content").querySelector("form");
    const token = ++formEpoch;
    f.addEventListener("submit", async e => {
      e.preventDefault();
      if (f.dataset.pending || !f.reportValidity()) return;
      f.dataset.pending = "true";
      const submit = e.submitter || f.querySelector("[type=submit]");
      submit.disabled = true;
      const error = f.querySelector("[data-error]"),
        status = f.querySelector("[data-status]");
      error.textContent = "";
      status.textContent = copy("正在保存…", "Saving…");
      try {
        await onSubmit(f, token, submit);
      } catch (err) {
        error.textContent = err.message;
        status.textContent = "";
      } finally {
        delete f.dataset.pending;
        submit.disabled = false;
      }
    });
    return f;
  }

  function done(token) {
    if (token === formEpoch) close();
  }

  return {
    copy,
    local,
    field,
    input,
    area,
    option,
    select,
    split,
    value,
    chosen,
    formStatus,
    formFooter,
    bindForm,
    done,
    getFormEpoch: () => formEpoch,
  };
}
