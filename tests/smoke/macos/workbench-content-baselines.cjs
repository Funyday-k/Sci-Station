"use strict";

const assert = require("node:assert/strict");
const {eventually} = require("./workstation-workflow-smoke.cjs");

const title = "Synthetic scientific reading";
const quote = "The calibrated spectrum shows a smooth excess near the upper band.";
const discussion = "Synthetic scientific discussion";
const question = "Synthetic scientific chat";
const markdown = [
  "# " + title,
  quote + " Compare the recorded interval with the independent background estimate before interpreting the fit.",
  "## Methods",
  "- Keep the instrument response fixed.\n- Preserve the original measurement intervals.",
  "> The fixture illustrates a reading layout. The spectrum and values are synthetic.",
  "$$" + String.raw`\displaystyle \sum_{i=1}^{n}\frac{(d_i-m_i)^2}{\sigma_i^2}` + "$$",
  "| Interval | Background | Scientific data identifier |\n| --- | --- | --- |\n| 14–20 | 2.5 | `" + "synthetic-data-".repeat(12) + "` |",
  "```text\n" + "calibration-check-".repeat(12) + "\n```",
  "<figure><p>Normalized response across the recorded intervals</p><figcaption>Figure 1. Synthetic response by interval.</figcaption></figure>",
].join("\n\n");

const CONTENT_SCREENS = [
  {id: "wiki-reading", label: "Wiki · Scientific Markdown", root: "#note-preview",
    ready: "#note-preview table", content: "#note-preview"},
  {id: "paper-body", label: "Paper Body preview", root: "#bodyRendered",
    trigger: "#existingBody", ready: "#bodyRendered figcaption", content: "#bodyRendered"},
  {id: "lab-thread", label: "AI Lab · Saved conversation", root: "#lab-result",
    ready: "#lab-turns .lab-turn-answer p"},
  {id: "roundtable-discussion", label: "Roundtable · Published turns", root: "#rounds",
    ready: "#rounds [aria-controls=children-panel]"},
  {id: "roundtable-viewpoint", label: "Roundtable · Viewpoints", root: "#meeting-opinions",
    open: "#studio-room-controls > summary", trigger: "#room-tab-opinions", ready: "#meeting-opinions-list summary"},
  {id: "roundtable-report", label: "Roundtable · Report", root: "#meeting-report-content",
    open: "#meeting-actions-toggle", trigger: "#meeting-report", ready: "#meeting-report-content p"},
  {id: "library-content", label: "Library · Saved paper", root: "#paper-results",
    ready: "#paper-results [data-library-selection]"},
  {id: "project-content", label: "Project · Populated overview", root: "#main",
    ready: "#main[aria-busy='false'] h2"},
];

function contentModelResponses() {
  let delegatedInChat = false;
  let delegatedInDiscussion = false;
  const point = "Compare the recorded interval with an independent background estimate.";
  const reason = "I support the comparison because the intervals are recorded.";
  return ({prompt, kind, seat}) => {
    const evidence = [{id: "R1-T1", quote: point}];
    if (prompt.includes('"stage":"reviewing"')) {
      return {accuracy: "Keep the recorded interval.", readability: "State the background comparison first.", evidence};
    }
    if (prompt.includes('"stage":"drafting"') || prompt.includes('"stage":"revising"')) {
      return {outcome: [{text: point, evidence}]};
    }
    if (prompt.startsWith("PRIVATE TASK:")) {
      return {action: "say", text: "The interval can be checked against the independent estimate."};
    }
    if (kind !== "statement") return undefined;
    if (prompt.includes(question)) {
      if (!delegatedInChat) {
        delegatedInChat = true;
        return {action: "delegate", task: "Check the quoted interval independently."};
      }
      return {action: "say", text: quote + " [S1]\n\nThe interval should be interpreted in the context of the background. [S2]"};
    }
    if (!prompt.includes(discussion)) return undefined;
    if (seat === 1 && !delegatedInDiscussion) {
      delegatedInDiscussion = true;
      return {action: "delegate", task: "Review the independent background estimate."};
    }
    return seat === 0
      ? {action: "say", text: point + " " + reason, points: [{text: point, stance: "support", reason}]}
      : {action: "say", text: "The model comparison should preserve the uncertainty in the calibration."};
  };
}

async function seedContentFixtures(host, {project, paper}) {
  const api = host.request;
  const note = await api(`/api/research/projects/${project.id}/notes`, "POST", {title, body: markdown}, 201);
  const upload = new FormData();
  upload.append("revision", String(paper.revision));
  upload.append("file", new Blob([markdown], {type: "text/markdown"}), "scientific-reading.md");
  await api(`/api/research/papers/${paper.id}/body`, "POST", upload, 200);

  const base = "/api/research/lab/sources/";
  const pdf = await api(`/api/research/papers/${paper.id}/pages/2`);
  const pdfQuote = "Capture grows with cross section.";
  const pdfText = pdf.text.replace(/\r\n?/g, "\n");
  const pdfOffset = pdfText.indexOf(pdfQuote);
  assert.ok(pdfOffset >= 0, "the PDF fixture contains the quoted passage");
  const selections = [
    {kind: "paper-markdown", id: paper.id, offset: markdown.indexOf(quote), quote},
    {kind: "paper", id: paper.id, page: 2, offset: Array.from(pdfText.slice(0, pdfOffset)).length, quote: pdfQuote},
  ];
  const sourceContext = {projectId: project.id, workflow: "paper-reading"};
  const citations = [];
  for (const {quote, ...location} of selections) {
    const {hash} = await api(base + "preview", "POST", {...sourceContext, location});
    citations.push({...location, hash, quote});
  }
  const materials = await api(base + "prepare", "POST", {...sourceContext, citations});
  const member = {model: "external-magpie/fixture/first"};
  const chat = await api("/api/studio/sessions", "POST", {
    topic: question, projectId: project.id, members: [member], preset: "work",
    conversation_mode: "single", material_ids: materials.map(item => item.id), start_agenda_draft: false,
  }, 201);
  await api(`/api/studio/sessions/${chat.id}/run`, "POST", {expected_round: 0}, 202);
  await completedDiscussion(api, chat.id, 1);

  const room = await api("/api/studio/sessions", "POST", {
    topic: discussion, projectId: project.id, members: [member, {model: "external-magpie/fixture/second"}],
    preset: "work", start_agenda_draft: true,
  }, 201);
  const roomPath = `/api/studio/sessions/${room.id}`;
  await eventually(async () => (await api(roomPath)).board?.state === "published", "content fixture agenda", 20000);
  await api(roomPath + "/run", "POST", {expected_round: 0}, 202);
  const finished = await completedDiscussion(api, room.id, 2);
  await api(roomPath + "/report", "POST", {
    action: "finish", expected_round: 1, agenda_version: finished.agenda_version || 0,
  }, 202);
  const report = await eventually(async () => {
    const {report} = await api(roomPath);
    return ["ready", "failed"].includes(report?.status) && report;
  }, "content fixture report", 20000);
  assert.equal(report.status, "ready", report.error);
  return {note, chat, room};
}

async function completedDiscussion(api, session, seats) {
  const finished = await eventually(async () => {
    const state = await api(`/api/studio/sessions/${session}`);
    return state.rounds?.length && state.status !== "running" && state;
  }, "content fixture saved turns", 20000);
  const turns = finished.rounds[0].turns;
  assert.equal(turns.length, seats);
  for (const turn of turns) {
    assert.equal(turn.status, "done", turn.error);
    assert.ok(turn.text, "fixture turn must have saved content");
  }
  return finished;
}

function contentRoute(screen, {project, paper, content}) {
  const projectQuery = "project=" + encodeURIComponent(project.id);
  switch (screen) {
    case "wiki-reading": return `/research?view=notes&${projectQuery}&note=${encodeURIComponent(content.note.id)}`;
    case "paper-body": return `/tools?tab=convert&${projectQuery}&paper=${encodeURIComponent(paper.id)}`;
    case "lab-thread": return `/lab?${projectQuery}&run=${encodeURIComponent(content.chat.id)}`;
    case "roundtable-discussion":
    case "roundtable-viewpoint":
    case "roundtable-report": return `/studio?${projectQuery}&session=${encodeURIComponent(content.room.id)}`;
    case "library-content": return `/research?view=papers&${projectQuery}`;
    case "project-content": return `/research?${projectQuery}`;
    default: throw new Error("Unknown content baseline screen: " + screen);
  }
}

async function waitForContent(session, step) {
  const screen = CONTENT_SCREENS.find(screen => screen.id === step.screen);
  const visible = (selector, requireEnabled = false) => session.evaluate(({selector, requireEnabled}) => {
    const element = document.querySelector(selector);
    return Boolean(element?.getClientRects().length && getComputedStyle(element).visibility === "visible" &&
      (!requireEnabled || !element.matches(":disabled, [aria-disabled=true]")));
  }, {selector, requireEnabled});
  const click = async selector => {
    await eventually(() => visible(selector, true), `${step.file}: ${selector}`, 15000);
    await session.evaluate(selector => document.querySelector(selector).click(), selector);
  };
  if (step.screen === "roundtable-discussion" || step.screen === "roundtable-viewpoint") {
    await eventually(() => visible("#board-workspace"), `${step.file}: meeting workspace`, 15000);
    if (await visible("#meeting-board")) await click("#room-chat-toggle");
  }
  if (screen.open) await click(screen.open);
  if (screen.trigger) await click(screen.trigger);
  await eventually(() => visible(screen.ready), `${step.file}: populated content`, 15000);

  if (step.screen === "wiki-reading" || step.screen === "paper-body") {
    await eventually(() => visible(screen.content + " .katex-display"), `${step.file}: display math`, 15000);
  }
  if (step.screen === "roundtable-discussion") {
    await click(screen.ready);
    await eventually(() => visible("#children-panel"), `${step.file}: Child panel`, 15000);
    await session.evaluate(() => document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", {key: "Escape", bubbles: true, cancelable: true})
    ));
    assert.ok(await session.evaluate(selector => document.getElementById("children-panel").hidden &&
      document.activeElement.matches(selector), screen.ready), `${step.file}: closing Child returns focus`);
  }
  if (step.screen === "lab-thread") {
    await click('#lab-turns a[href="#lab-source-S1"]');
    assert.equal(await session.evaluate(() => document.activeElement.id), "lab-source-S1",
      `${step.file}: inline citation focuses the recorded source`);
    await eventually(() => visible('#lab-citation-items a[href^="/tools?"]'), `${step.file}: Markdown line locator`, 15000);
    await eventually(() => visible('#lab-citation-items a[href^="/reader?"]'), `${step.file}: PDF page locator`, 15000);
    const toolTimeline = "#lab-turns .lab-tool-timeline";
    await eventually(() => visible(toolTimeline), `${step.file}: inline tool timeline`, 15000);
    assert.equal(await session.evaluate(selector => document.querySelector(selector).open, toolTimeline), false,
      `${step.file}: tool timeline starts collapsed`);
    await click(toolTimeline + " > summary");
    await eventually(() => visible(toolTimeline + " [data-event-kind=child_done]"),
      `${step.file}: completed tool event`, 15000);
    await click("#lab-run-audit > summary");
    await eventually(() => session.evaluate(() => {
      const event = document.querySelector("#lab-audit-content [data-event-kind]");
      if (!event) return false;
      const disclosure = event.closest("details:not([open])");
      disclosure?.querySelector(":scope > summary")?.click();
      return !disclosure;
    }), `${step.file}: tool timeline`, 15000);
    await checkContentLayout(session, step);
    await session.evaluate(() => {
      document.querySelector("#lab-turns .lab-tool-timeline").open = false;
      document.getElementById("lab-run-audit").open = false;
      document.getElementById("lab-timeline").scrollTop = 0;
    });
  }
  await session.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function checkContentLayout(session, step) {
  const screen = CONTENT_SCREENS.find(screen => screen.id === step.screen);
  const issues = await session.evaluate(rootSelector => {
    const root = document.querySelector(rootSelector);
    const issues = [];
    const describe = element => element.id ? "#" + element.id : element.tagName.toLowerCase();
    const visible = element => element.getClientRects().length &&
      getComputedStyle(element).visibility === "visible";
    const overflow = document.documentElement.scrollWidth - innerWidth;
    if (overflow > 1) issues.push(`document overflows horizontally by ${overflow}px`);
    if (root.clientWidth > 0 && root.scrollWidth > root.clientWidth + 1) {
      issues.push(`content overflows horizontally by ${root.scrollWidth - root.clientWidth}px`);
    }

    const controlSelector = ":is(button, a, summary, select)";
    const controlScopes = [".workspace-bar", ".room-context-bar", "dialog[open]", rootSelector];
    for (const control of document.querySelectorAll(controlScopes.map(scope => scope + " " + controlSelector).join(", "))) {
      if (!visible(control)) continue;
      const bounds = control.getBoundingClientRect();
      let left = 0, right = innerWidth, top = 0, bottom = innerHeight;
      for (let child = control, parent = child.parentElement; parent; child = parent, parent = parent.parentElement) {
        if (getComputedStyle(child).position === "fixed") break;
        const style = getComputedStyle(parent);
        const rect = parent.getBoundingClientRect();
        if (style.overflowX !== "visible") {
          const edge = rect.left + parent.clientLeft;
          left = Math.max(left, edge);
          right = Math.min(right, edge + parent.clientWidth);
        }
        if (style.overflowY !== "visible") {
          const edge = rect.top + parent.clientTop;
          top = Math.max(top, edge);
          bottom = Math.min(bottom, edge + parent.clientHeight);
        }
      }
      // Controls below the vertical scrollport are intentionally reached by scrolling.
      if (top >= bottom || bounds.bottom <= top || bounds.top >= bottom) continue;
      if (bounds.left < left - 1 || bounds.right > right + 1) issues.push(`clipped control ${describe(control)}`);
    }

    const ctx = document.createElement("canvas").getContext("2d", {willReadFrequently: true});
    const pixel = (layers, ink) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = ink;
      ctx.fillRect(0, 0, 1, 1);
      for (const style of layers) {
        ctx.globalCompositeOperation = "destination-over";
        ctx.fillStyle = style.backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        if (Number(style.opacity) < 1) {
          ctx.globalCompositeOperation = "destination-in";
          ctx.fillStyle = `rgba(0, 0, 0, ${style.opacity})`;
          ctx.fillRect(0, 0, 1, 1);
        }
      }
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data;
    };
    const luminance = ([r, g, b]) => [r, g, b].map(channel => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const textSamples = [...root.querySelectorAll("p, strong, small, time, figcaption, summary, blockquote, dt, th, td, a, .meta, .message-meta, .provenance-link")].filter(element =>
      visible(element) && [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim()));
    if (!textSamples.length) issues.push("no rendered text samples for contrast");
    for (const element of textSamples) {
      const layers = [];
      for (let current = element; current; current = current.parentElement) layers.push(getComputedStyle(current));
      const background = luminance(pixel(layers, "transparent"));
      const foreground = luminance(pixel(layers, layers[0].color));
      const ratio = (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
      if (ratio < 4.5) issues.push(`contrast ${ratio.toFixed(2)}:1 on ${describe(element)}: ${element.textContent.trim().slice(0, 60)}`);
    }
    return issues;
  }, screen.root);
  assert.deepEqual(issues, [], `${step.file}: content layout and contrast\n${issues.join("\n")}`);
}

module.exports = {CONTENT_SCREENS, contentModelResponses, seedContentFixtures, contentRoute, waitForContent, checkContentLayout};
