import {SciStationI18n} from "../shared/interface-language.js";
import {projectBadgeColor} from "../shell/project-badge.js";
import {threadTitle, threadDetails} from "./lab-run.js";

const {text} = SciStationI18n;

export function createThreadCard(room, project, current, open) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button ghost small";
  button.dataset.labThread = room.id;
  button.setAttribute("aria-current", String(current));

  const heading = document.createElement("span");
  heading.className = "lab-thread-heading";
  const title = document.createElement("span");
  title.className = "lab-thread-title";
  title.textContent = button.title = threadTitle(room);
  const kind = document.createElement("span");
  kind.className = "badge lab-thread-kind";
  kind.textContent = room.conversation_mode === "roundtable" ? text("圆桌", "Roundtable") : "Chat";
  heading.append(title, kind);

  const detail = document.createElement("span");
  detail.className = "lab-thread-detail";
  const tag = document.createElement("span");
  tag.className = "session-project-tag";
  tag.textContent = tag.title = project?.name || text("通用对话", "General chat");
  if (project) tag.style.setProperty("--project-color", projectBadgeColor(project.colorHex));
  const meta = document.createElement("span");
  meta.className = "lab-thread-meta";
  meta.textContent = (room.lab_thread?.archived_at ? text("已归档 · ", "Archived · ") : "") + threadDetails(room);
  detail.append(tag, meta);

  button.append(heading, detail);
  item.append(button);
  button.onclick = open;
  return item;
}
