import {SciStationI18n} from "../shared/interface-language.js";
import {messageText} from "./lab-run.js";

const {text} = SciStationI18n;

export function messageHeader(name, at) {
  const header = document.createElement("header"), heading = document.createElement("h3");
  header.className = "lab-turn-header";
  heading.textContent = name;
  header.append(heading);
  const date = new Date(at || "");
  if (!Number.isNaN(date.getTime())) {
    const timestamp = document.createElement("time");
    timestamp.dateTime = at;
    timestamp.title = date.toLocaleString(SciStationI18n.language);
    timestamp.textContent = date.toLocaleTimeString(SciStationI18n.language, {hour: "2-digit", minute: "2-digit"});
    header.append(timestamp);
  }
  return header;
}

export function userMessage(project, value, at, initial = false) {
  const body = messageText(value, initial);
  if (!body) return null;
  const article = document.createElement("article"), message = document.createElement("p");
  article.className = "ai-message lab-turn-user";
  article.append(messageHeader(text("你", "You"), at), message);
  const origin = body.match(/(?:^|\n)Source Roundtable: (\/studio\?[^\n ]+)\s*$/);
  if (origin) {
    const query = new URL(origin[1], location.origin).searchParams;
    const bound = project.global ? query.get("scope") === "global" && !query.get("project") : query.get("project") === project.id;
    if (bound && /^[a-f0-9]{32}$/.test(query.get("session") || "")) {
      const link = document.createElement("a"); link.href = origin[1]; link.textContent = text("打开来源圆桌", "Open source Roundtable");
      message.textContent = body.slice(0, origin.index).trim(); message.append(document.createElement("br"), link);
      return article;
    }
  }
  message.textContent = body;
  return article;
}
