// Arrange the shared Studio controls before mounting their event handlers. Moving the
// original nodes keeps the form, draft, accessibility and handoff IDs intact.
import { setIcon } from "./dom.js";

function caption(node, zh, en) {
  node.textContent = zh;
  node.dataset.en = en;
}

export function assembleSetup($) {
  const parts = $("studio-setup-layout").content;
  const topic = parts.querySelector(".studio-topic-grid");
  const modes = parts.querySelector(".studio-round-modes");
  const emptyModels = parts.querySelector("#setup-empty-models");
  const footer = parts.querySelector("footer");
  const extra = $("studio-setup-controls");
  const column = extra.parentElement;
  const method = $("preset-options").closest("fieldset");
  const seats = $("seats-section");
  const composer = $("create-composer");
  const advanced = $("setup-advanced");

  column.append(parts);
  topic.querySelector(".studio-topic-field").append(composer);
  topic.append($("create-project").closest(".setup-project"));
  composer.querySelector('label[for="new-topic"]').remove();
  $("new-topic").rows = 1;
  caption(method.querySelector("legend"), "讨论方法与轮次模式", "Discussion method and rounds");
  caption($("member-title"), "参会席位", "Participant seats");
  caption($("member-picker").querySelector("span"), "添加席位", "Add seat");
  const continuous = $("create-continuous-enabled");
  continuous.type = "radio";
  continuous.name = "studio-round-mode";
  continuous.removeAttribute("role");
  const continuousLabel = continuous.closest("label");
  caption(continuousLabel.querySelector("span"), "持续推进", "Continuous progress");
  modes.append($("create-continuous"), advanced);
  advanced.querySelector(".setup-advanced-body").append($("create-continuous-options"));

  $("create-continuous-options").querySelector("details").open = false;
  method.append(modes);
  seats.querySelector(".setup-section-heading").after(emptyModels);
  $("chosen-members").classList.add("studio-seat-grid");
  const plan = document.createElement("details");
  plan.className = "studio-seating-diagram";
  const summary = document.createElement("summary");
  caption(summary, "席位图", "Seating plan");
  plan.append(summary, $("seating-plan"));
  $("seating-workspace").append(plan);

  caption(extra.querySelector("summary"), "更多选项", "More options");
  const submit = $("create-submit");
  submit.className = "button primary";
  submit.removeAttribute("aria-label");
  submit.removeAttribute("data-en-aria-label");
  caption(submit, "确认并开始圆桌", "Confirm and start roundtable");
  footer.append(extra, submit);
  column.append(topic, method, seats, footer);
  $("seating-left").dataset.enAriaLabel = "View seats to the left";
  $("seating-right").dataset.enAriaLabel = "View seats to the right";
}

export function assembleRoom($) {
  const tools = $("studio-room-tools").content;
  const files = $("run-commands");
  files.setAttribute("aria-label", "文件");
  files.dataset.enAriaLabel = "Files";
  files.title = "文件";
  setIcon(files, "paperclip");
  const plugins = tools.querySelector("#run-plugins");
  setIcon(plugins, "pluginsGrid");
  files.after(plugins);
  $("run-form").querySelector(".composer-surface").before(tools.querySelector("#run-empty-models"));
  $("close-changes").dataset.enAriaLabel = "Close changes panel";
  $("run-submit").dataset.enAriaLabel = "Start";
  caption($("studio-room-controls").querySelector("summary"), "会议视图", "Meeting views");
  $("meeting-actions-panel").prepend($("participants-toggle"), $("participants-panel"), $("round-settings"));
}

export function placeMeetingActions($, inComposer) {
  const actions = $("meeting-actions");
  const plugins = $("run-plugins");
  const target = inComposer ? plugins.parentElement : $("chat-toolbar");
  if (actions.parentElement === target) return;
  if (inComposer) plugins.after(actions);
  else target.append(actions);
}
