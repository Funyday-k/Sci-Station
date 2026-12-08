import { SciStationI18n } from "../shared/interface-language.js";
import { SciMarkdown } from "../shared/scientific-markdown.js";
import { renderUsageSummary } from "../shared/usage-format.js";
import { statusText, recordedSource } from "./lab-run.js";
import { projectRows, render as renderArtifacts } from "./artifacts.js";
import { inspection as evidenceInspection, linkRecordedSources } from "./evidence.js";
import { messageHeader, userMessage } from "./transcript.js";

const {text} = SciStationI18n;

function displaySources($, room, project) {
  const entries = [], recorded = new Map();
  for (const [index, material] of (room.materials || []).entries()) {
    const source = recordedSource(material, project?.id, index);
    if (!source) continue;
    recorded.set(source.id, {...source, round: material.added_round || 0});
    const entry = document.createElement("section"), title = document.createElement("h3");
    const quote = document.createElement("blockquote"), link = document.createElement("a");
    entry.className = "ai-source provenance-rail";
    entry.id = "lab-source-" + source.id;
    entry.dataset.labFocusKey = entry.id;
    entry.tabIndex = -1;
    title.textContent = `[${source.id}] · ${source.title}`;
    quote.textContent = source.quote;
    link.href = source.href;
    link.textContent = source.label;
    link.className = "provenance-link";
    link.dataset.labFocusKey = entry.id + "-locator";
    entry.append(title, quote, link);
    entries.push(entry);
  }
  $("lab-citation-items").replaceChildren(...entries);
  $("lab-citations").hidden = !entries.length;
  return recorded;
}

export function renderRunTimeline({$, room, project, sameRoom, scrollOnOpen, audit, req, existingTasks, getSelection}) {
  const rounds = room.rounds || [];
  const timeline = $("lab-timeline");
  const focused = document.activeElement;
  const focusKey = sameRoom && timeline.contains(focused) ? focused.dataset.labFocusKey : "";
  const focusTop = focusKey ? focused.getBoundingClientRect().top : 0;
  const atEnd = scrollOnOpen || timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 80;
  const usage = room.usage?.schema_version === 1 ? room.usage.summary : null;
  const usageFooter = $("lab-thread-usage");
  usageFooter.hidden = !rounds.length && !usage;
  if (!usageFooter.hidden) {
    renderUsageSummary($("lab-thread-usage-summary"), usage, {
      compact: true, totalsOnly: true,
    });
  }
  const recorded = displaySources($, room, project);
  $("lab-no-turns").hidden = Boolean(rounds.length);
  const turns = [];
  const first = userMessage(project, room.topic, room.created_at, true);
  if (first) turns.push(first);
  for (const round of rounds) {
    if (round.note && !round.lab_run?.retry_of_round) {
      const note = userMessage(project, round.note, round.created_at);
      if (note) turns.push(note);
    }
    for (const turn of round.turns || []) {
      const article = document.createElement("article");
      article.className = "ai-message lab-turn-answer";
      const header = messageHeader(turn.model_label || turn.model || turn.seat, turn.finished_at || turn.started_at);
      const meta = [
        turn.status !== "done" ? statusText(turn.status) : "",
        round.lab_run?.retry_of_round ? text(`重试第 ${round.lab_run.retry_of_round} 轮`, `Retry of turn ${round.lab_run.retry_of_round}`) : ""
      ].filter(Boolean);
      if (meta.length) {
        const label = document.createElement("span");
        label.className = "lab-turn-meta";
        label.textContent = meta.join(" · ");
        header.append(label);
      }
      const structured = turn.status === "done" && projectRows(room.topic, turn.text, room.materials || [], round.number, existingTasks, project.id);
      const body = document.createElement(turn.error ? "p" : "div");
      if (turn.error) body.textContent = turn.error;
      else if (turn.text) {
        SciMarkdown.render(body, structured && !structured.error ? structured.narrative : turn.text, {headingShift: 3, cache: turn.status !== "running"});
        linkRecordedSources(body, recorded, round.number);
        header.append(SciMarkdown.copyButton(turn.text));
      }
      article.append(header, body);
      if (structured) article.append(renderArtifacts(structured));
      const timeline = audit.timeline(room, project, round);
      if (timeline) article.append(timeline);
      if (!project.global && room.status !== "running" && turn.status === "done" && !turn.error && turn.text?.trim()) {
        article.append(evidenceInspection({room: room.id, project, model: turn.model,
          output: "round-" + round.number + "-" + turn.seat, req,
          isCurrent: () => {
            const current = getSelection();
            return current.project === project && current.active === room.id;
          }}));
      }
      turns.push(article);
    }
  }
  $("lab-turns").replaceChildren(...turns);
  audit.show(room, project);
  if (focusKey) {
    const target = timeline.querySelector(`[data-lab-focus-key="${CSS.escape(focusKey)}"]`);
    if (target) {
      target.focus({preventScroll: true});
      timeline.scrollTop += target.getBoundingClientRect().top - focusTop;
    }
  } else if (atEnd) {
    const selection = getSelection().selectionEpoch;
    requestAnimationFrame(() => {
      const focused = document.activeElement;
      const current = getSelection();
      if (selection === current.selectionEpoch && current.active === room.id && !(timeline.contains(focused) && focused.dataset.labFocusKey)) {
        timeline.scrollTop = timeline.scrollHeight;
      }
    });
  }
}
