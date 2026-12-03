import {SciStationI18n} from "../shared/interface-language.js";

const {text} = SciStationI18n;
let nextReview = 0;
let activeReview = false;

function button(label, className) {
  const control = document.createElement("button");
  control.type = "button";
  control.className = className;
  control.textContent = label;
  return control;
}

function excerpt(source) {
  const article = document.createElement("article"), title = document.createElement("h3");
  const location = document.createElement("p"), quote = document.createElement("blockquote");
  article.className = "ai-source";
  title.textContent = source.title;
  const lines = "L" + source.line + (source.endLine !== source.line ? "–" + source.endLine : "");
  location.textContent = [source.heading, lines].filter(Boolean).join(" · ");
  quote.textContent = source.quote;
  article.append(title, location, quote);
  return article;
}

function canFocus(target) {
  return target?.isConnected && !target.matches(':disabled, [aria-disabled="true"]') && !target.closest("[hidden], [inert]");
}

function restoreFocus(trigger, focusFallback, signal) {
  const previous = document.activeElement;
  requestAnimationFrame(() => {
    if (document.activeElement !== previous || document.querySelector("dialog[open]")) return;
    if (signal?.aborted && previous !== document.body && canFocus(previous)) return;
    for (const target of [signal?.aborted ? null : trigger, ...(focusFallback?.() || [])]) {
      if (!canFocus(target)) continue;
      target.focus({preventScroll: true});
      if (document.activeElement === target) return;
    }
  });
}

export function confirmSourceExcerpts(sources, {signal, trigger, focusFallback}) {
  if (signal?.aborted || activeReview) return Promise.resolve(false);

  const dialog = document.createElement("dialog"), head = document.createElement("header");
  const title = document.createElement("h2"), description = document.createElement("p");
  const body = document.createElement("div"), footer = document.createElement("footer");
  const actions = document.createElement("div");
  dialog.className = "source-consent";
  title.id = "source-consent-title-" + ++nextReview;
  description.id = title.id + "-description";
  dialog.setAttribute("aria-labelledby", title.id);
  dialog.setAttribute("aria-describedby", description.id);
  head.className = "dialog-head";
  title.textContent = text("将这些摘录随问题发送给所选模型？", "Send these excerpts to the selected model?");
  const close = button("×", "btn-icon");
  close.setAttribute("aria-label", text("关闭对话框", "Close dialog"));
  head.append(title, close);
  body.className = "dialog-body";
  description.textContent = text("以下原文将仅随本次问题发送。", "These passages will accompany this question once.");
  body.append(description, ...sources.map(excerpt));
  footer.className = "dialog-footer";
  actions.className = "dialog-footer-trailing";
  const cancel = button(text("取消", "Cancel"), "button secondary");
  const approve = button(text("随问题发送摘录", "Send with excerpts"), "button primary");
  cancel.autofocus = true;
  actions.append(cancel, approve);
  footer.append(actions);
  dialog.append(head, body, footer);

  return new Promise(resolve => {
    activeReview = true;
    let settled = false;
    function finish(approved, restore = true) {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", dismiss);
      if (dialog.open) dialog.close();
      dialog.remove();
      activeReview = false;
      if (restore) restoreFocus(trigger, focusFallback, signal);
      resolve(approved === true && !signal?.aborted);
    }
    const dismiss = () => finish(false);
    close.onclick = cancel.onclick = dismiss;
    approve.onclick = () => finish(dialog.open);
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      dismiss();
    });
    dialog.addEventListener("close", dismiss);
    signal?.addEventListener("abort", dismiss, {once: true});
    try {
      document.body.append(dialog);
      dialog.showModal();
    } catch {
      finish(false, false);
    }
  });
}
