import { SciStationI18n } from "../shared/interface-language.js";
import { RoundtableBoardCursors } from "./board-cursors.js";
import { RoundtableBoardEdit } from "./board-edit.js";
import { originalHref as materialHref, downloadOriginal } from "./materials.js";
import {
  element, anchor, action, historicalName, editControls, editGroup, contextFor, projectPoints,
  truncate, readText, sourceFor, blockHeading, attribution, agendaModule, downloadLink,
  materialReferences, materialsModule, positionsModule,
} from "./board-sections.js";

const fallbackModules = [
  { id: "agenda", kind: "agenda", title: "会议议程" },
  { id: "materials", kind: "materials", title: "会议材料" },
  { id: "positions", kind: "positions", title: "讨论观点与立场" },
];
const drafting = new Set(["pending", "drafting"]);

function mount({root, statusRoot, identity, onAgenda, onOpinions, onSource, onChat, onRetry, onError, writeEdit, onEdit}) {
  const frame = element("div", "document");
  const header = anchor(element("header", "header"), "header");
  const status = anchor(element("div", "status"), "status");
  status.hidden = true;
  const live = element("p");
  live.className = "sr-only";
  live.setAttribute("role", "status");
  const downloadStatus = element("p");
  downloadStatus.className = "sr-only";
  downloadStatus.setAttribute("role", "status");
  const modules = element("div", "sections");
  const pendingNotes = element("div", "collab-pending-notes");
  const note = element("div", "edit-note");
  const preview = element("dialog", "preview");
  const previewTitle = element("h2", "preview-title");
  previewTitle.id = `${root.id || "meeting-board"}-preview-title`;
  preview.setAttribute("aria-labelledby", previewTitle.id);
  const previewHeader = element("header");
  previewHeader.className = "dialog-head";
  const close = action("×", "close-preview-header", () => preview.close());
  close.className = "btn-icon";
  close.setAttribute("aria-label", SciStationI18n.text("关闭", "Close"));
  close.setAttribute("data-l10n-aria-label", "close");
  previewHeader.append(previewTitle, close);
  const previewImage = element("img", "preview-image");
  const previewBody = element("div");
  previewBody.className = "dialog-body";
  previewBody.append(previewImage);
  const previewFooter = element("footer");
  previewFooter.className = "dialog-footer";
  const previewActions = element("div");
  previewActions.className = "dialog-footer-leading";
  const dismiss = action(SciStationI18n.text("关闭", "Close"), "close-preview", () => preview.close());
  dismiss.setAttribute("data-l10n-text", "close");
  dismiss.className = "button secondary dialog-footer-trailing";
  dismiss.autofocus = true;
  previewFooter.append(previewActions, dismiss);
  preview.append(previewHeader, previewBody, previewFooter);
  frame.append(header);
  (statusRoot || frame).append(status, live);
  frame.append(modules, pendingNotes, note, downloadStatus, preview);
  root.append(frame);

  let sessionId = "";
  let watchedEmpty = false;
  let published = false;
  let reveal = null;
  const suppressReveal = window.matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)");
  let headerKey = "";
  let statusKey = "";
  let noteKey = "";
  let cards = new Map();
  let previewOpener = null;
  let currentSession = null;
  const editor = writeEdit && RoundtableBoardEdit.mount({
    root, write: writeEdit, onChange: onEdit,
    repaint: () => { if (currentSession) render(currentSession); },
  });
  const collab = RoundtableBoardCursors.mount({root, pending: pendingNotes, seatName: identity.seatName});
  suppressReveal.addEventListener("change", () => {
    if (suppressReveal.matches && reveal) finishReveal();
  });

  function downloadMaterial(event, material) {
    const activeSession = sessionId;
    return downloadOriginal(event, material, {
      onStart: () => { downloadStatus.textContent = ""; },
      onSaved: () => {
        if (sessionId === activeSession) downloadStatus.textContent = `已保存 ${material.name || "会议附件"}`;
      },
      onError: message => {
        if (sessionId !== activeSession) return;
        downloadStatus.textContent = message;
        onError?.(new Error(message));
      },
    });
  }

  function openPreview(material, trigger) {
    if (preview.open) return;
    previewOpener = trigger;
    previewTitle.textContent = material.name || "会议图片";
    previewImage.alt = previewTitle.textContent;
    previewImage.src = materialHref(material.id) + "?preview=1";
    const download = downloadLink(material, "download-preview", "下载", downloadMaterial);
    download.className = "button ghost";
    previewActions.replaceChildren(download);
    preview.showModal();
  }

  preview.addEventListener("click", event => {
    if (event.target === preview) preview.close();
  });
  preview.addEventListener("close", () => {
    if (preview.open) return;
    previewImage.removeAttribute("src");
    if (previewOpener) focusTrigger(previewOpener);
    previewOpener = null;
  });

  function clear() {
    if (reveal) clearTimeout(reveal.timer);
    reveal = null;
    currentSession = null;
    editor?.leave();
    collab.clear();
    sessionId = "";
    watchedEmpty = false;
    published = false;
    headerKey = "";
    statusKey = "";
    noteKey = "";
    cards = new Map();
    previewOpener = null;
    if (preview.open) preview.close();
    header.replaceChildren();
    stage(header, "visible");
    note.inert = false;
    status.hidden = true;
    status.replaceChildren();
    live.textContent = "";
    downloadStatus.textContent = "";
    modules.replaceChildren();
    note.replaceChildren();
    root.dataset.boardReveal = "waiting";
    delete root.dataset.boardRevealStep;
    root.removeAttribute("aria-labelledby");
    root.scrollTop = 0;
  }

  function fillHeader(data) {
    const key = JSON.stringify(data);
    if (key === headerKey || editor?.isOpen(header)) return;
    headerKey = key;
    const title = element("h1", "title", data.title);
    title.id = `${root.id || "meeting-board"}-title`;
    title.tabIndex = -1;
    title.dataset.boardFocus = "title";
    collab.register(title, "board", "title", data.title);
    root.setAttribute("aria-labelledby", title.id);
    const heading = element("div", "header-title");
    const controls = editGroup(onChat && action("对话 ↗", "chat", onChat, "header-action"));
    heading.append(title, controls);
    const content = document.createDocumentFragment();
    content.append(heading);
    editControls(editor, {
      type: "title", key: "title", label: "编辑会议标题", fields: {title: 80}, labels: {title: "会议标题"},
    }, controls, content);
    if (data.topic && data.topic.trim() !== data.title.trim()) {
      const disclosure = element("details", "original-topic");
      disclosure.dataset.boardDetails = "topic";
      const summary = element("summary", "", "原始议题");
      summary.dataset.boardFocus = "topic";
      disclosure.append(summary, element("p", "prose", data.topic));
      content.append(disclosure);
    }
    preserveDetails(header, content);
    header.replaceChildren(content);
  }

  function fillStatus(session) {
    const {agenda_draft_status: state, agenda_draft_error: error} = session;
    const closed = session.status === "closed";
    const running = session.status === "running";
    const needsDraft = session.board?.state === "empty" && state === "ready";
    const key = JSON.stringify([state, error, closed, running, needsDraft]);
    if (key === statusKey) return;
    statusKey = key;
    status.hidden = closed || (!needsDraft && !drafting.has(state) && state !== "failed");
    status.dataset.state = state || "";
    if (status.hidden) {
      live.textContent = state === "ready" && live.textContent ? "议题板起草完成" : "";
      status.replaceChildren();
      return;
    }
    const message = element("div", "status-message");
    const heading = state === "drafting" ? "首席正在起草议题板"
      : state === "failed" ? "首席起草未完成" : needsDraft ? "主页尚未起草" : "等待首席起草";
    message.append(element("strong", "", heading));
    if (state === "failed" && error) readText(message, error, "draft-error", 250);
    preserveDetails(status, message);
    status.replaceChildren(message);
    if (live.textContent !== heading) live.textContent = heading;
    if (onRetry && state !== "drafting" && !running) {
      status.append(action(state === "failed" ? "重新起草" : "开始起草", "retry", onRetry));
    }
  }

  function stage(node, value) {
    node.dataset.boardStage = value;
    node.inert = value !== "visible";
  }

  function finishReveal() {
    clearTimeout(reveal.timer);
    for (const section of reveal.sections) stage(section, "visible");
    stage(header, "visible");
    note.inert = false;
    reveal = null;
    root.dataset.boardReveal = "complete";
    delete root.dataset.boardRevealStep;
    if (currentSession) render(currentSession);
  }

  function startReveal(sections) {
    const phases = [
      ["outline", 200],
      ["surface", 145],
      // The body starts 120 ms after the title and takes 620 ms to finish.
      ["content", 770],
    ];
    reveal = {sections, timer: 0};
    root.dataset.boardReveal = "drawing";
    note.inert = true;
    stage(header, "queued");
    sections.forEach(section => stage(section, "queued"));

    function draw(index, phase) {
      if (index === sections.length) return finishReveal();
      const section = sections[index];
      if (phase === phases.length) {
        stage(section, "visible");
        if (!index) stage(header, "visible");
        return draw(index + 1, 0);
      }
      const [value, duration] = phases[phase];
      section.style.setProperty("--board-reveal-duration", `${duration}ms`);
      if (!index && value === "content") {
        header.style.setProperty("--board-reveal-duration", `${duration}ms`);
        stage(header, value);
        collab.draft("board");
      }
      if (value === "content") collab.draft(section.dataset.boardModule);
      root.dataset.boardRevealStep = value;
      stage(section, value);
      reveal.timer = setTimeout(() => draw(index, phase + 1), duration);
    }
    // The real board is present but blank before the first outline starts.
    reveal.timer = setTimeout(() => draw(0, 0), 45);
  }

  function preserveDetails(previous, next) {
    const states = new Map([...previous.querySelectorAll("details[data-board-details]")]
      .map(detail => [detail.dataset.boardDetails, detail.open]));
    for (const detail of next.querySelectorAll("details[data-board-details]")) {
      if (states.has(detail.dataset.boardDetails)) detail.open = states.get(detail.dataset.boardDetails);
    }
  }

  function findFocus(key) {
    return key && [...root.querySelectorAll("[data-board-focus]")]
      .find(node => node.dataset.boardFocus === key && node.getClientRects().length);
  }

  function focusTrigger(trigger) {
    const target = findFocus(trigger?.dataset.boardFocus) || root;
    target.focus({preventScroll: true});
    return target !== root;
  }

  function render(session, {animateInitial = false} = {}) {
    if (!session) return clear();
    if (session.id !== sessionId) {
      clear();
      sessionId = session.id;
    }
    if (RoundtableBoardEdit.snapshotIsOlder(currentSession, session)) return;
    currentSession = session;
    editor?.sync(session);
    fillStatus(session);
    if (session.board?.state !== "published") {
      watchedEmpty = true;
      collab.sync(session);
      return;
    }
    if (reveal) return;
    const animate = !published && (animateInitial || watchedEmpty) && !suppressReveal.matches;
    published = true;
    const editable = Boolean(editor && session.status !== "closed");

    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = focused?.dataset.boardFocus;
    const focusSection = focused?.closest("[data-board-module]")?.dataset.boardModule;
    const rootTop = root.getBoundingClientRect().top;
    const reading = root.scrollTop > 0 && !root.hidden
      ? [...root.querySelectorAll("[data-board-anchor]")].find(node =>
          node.getBoundingClientRect().bottom > rootTop + 4)
      : null;
    const offset = reading ? reading.getBoundingClientRect().top - rootTop : 0;
    const ctx = contextFor(session);
    const board = session.board;
    fillHeader({
      title: board?.title || session.title || truncate(session.topic || "", 80) || "共享议题板",
      topic: session.topic, editable,
    });

    const agenda = (session.agenda || []).map(item => ({
      id: item.id, title: item.title, kind: item.kind, status: item.status,
      sourceLink: sourceFor(ctx, item.source_round, item.source_seat),
    }));
    const materials = (session.materials || []).filter(material => material.id);
    const materialById = new Map(materials.map(material => [material.id, material]));
    const points = projectPoints(ctx, session, identity);
    const configured = board.modules || [];
    const dataset = configured.flatMap(module => {
      const key = module.id || module.kind;
      if (editor?.isCreating(key)) return [];
      const data = {
        key, kind: module.kind, title: module.title, body: module.body, editable,
        materialChoices: ["materials", "note"].includes(module.kind) ? materials.map(({id, name}) => [id, name]) : [],
        references: (module.material_ids || []).map(id => materialById.get(id)).filter(Boolean),
      };
      if (module.kind === "agenda") Object.assign(data, {
        items: agenda, activeId: session.active_agenda_id,
        completed: agenda.filter(item => item.status === "done").length,
      });
      if (module.kind === "materials") Object.assign(data, {materials, annotations: board?.material_annotations || {}});
      if (module.kind === "positions") Object.assign(data, {points, annotations: board?.point_annotations || {}});
      data.mark = module.body && module.source_seat
        ? [module.source_seat, module.source_round, historicalName(identity, module.source_seat, session, module.source_round, module)] : [];
      return [{data, module}];
    });
    const nextCards = new Map();
    for (const {data, module} of dataset) {
      const {key, title, kind, body} = data;
      const signature = JSON.stringify(data);
      const previous = cards.get(key);
      if (editor?.isOpen(previous?.node) || previous?.signature === signature) {
        nextCards.set(key, previous);
        continue;
      }
      const section = element("section", "section");
      section.dataset.boardModule = key;
      stage(section, "visible");
      section.append(element("div", "reveal-surface"), element("div", "reveal-outline"));
      const controls = {
        agenda: onAgenda && action("管理议程 ↗", `${key}:manage`, trigger => onAgenda("", trigger)),
        positions: onOpinions && data.points?.length && action("全部观点 ↗", `${key}:opinions`, onOpinions),
      };
      const sectionControls = editGroup(controls[kind]);
      const label = title || fallbackModules.find(item => item.kind === kind)?.title || "记录";
      const heading = blockHeading(label, key, sectionControls);
      collab.register(heading.firstElementChild, key, "title", label);
      section.append(heading);
      if (editor && module) {
        const fields = {title: 80};
        if (kind === "materials" || kind === "note") Object.assign(fields, {body: 800, material_ids: 8});
        editControls(editor, {
          type: "module", id: key, key: `module:${key}`, label: `编辑分区：${title}`,
          fields, kind, labels: {body: kind === "materials" ? "审阅内容" : "笔记"},
        }, sectionControls, section);
      }
      if (["materials", "note"].includes(kind) || body || data.references?.length) {
        const text = element("div", "edit-preview");
        const copy = element("div", "collab-body");
        const drawBody = (node, value) => {
          const content = document.createDocumentFragment();
          readText(content, value, `${key}:body`);
          preserveDetails(node, content);
          node.replaceChildren(content);
        };
        drawBody(copy, body);
        collab.register(copy, key, "body", body || "", drawBody);
        text.append(copy);
        if (kind !== "materials") materialReferences(text, data.references, key, downloadMaterial);
        section.append(text);
      }
      if (kind === "agenda") agendaModule(section, data, onAgenda, onSource, editor);
      if (kind === "materials") materialsModule(section, data, openPreview, downloadMaterial, editor);
      if (kind === "positions") positionsModule(section, data, onSource, editor);
      const authorLine = data.mark?.length && attribution(module, ctx, session, `${key}:source`, onSource, identity);
      if (authorLine) section.append(authorLine);
      if (previous) {
        preserveDetails(previous.node, section);
        previous.node.replaceWith(section);
      }
      nextCards.set(key, {node: section, signature});
    }
    for (const [key, previous] of cards) if (!nextCards.has(key)) previous.node.remove();
    let cursor = modules.firstElementChild;
    for (const {node} of nextCards.values()) {
      if (cursor !== node) modules.insertBefore(node, cursor);
      cursor = node.nextElementSibling;
    }
    cards = nextCards;
    collab.sync(session);
    if (animate && cards.size) startReveal([...cards.values()].map(({node}) => node));
    else root.dataset.boardReveal = "complete";
    const noteId = editor?.newNoteId(editable && configured.length < 8) || "";
    const nextNoteKey = noteId && JSON.stringify([noteId, materials.map(({id, name}) => [id, name])]);
    if (noteKey !== nextNoteKey && !editor?.isOpen(note)) {
      noteKey = nextNoteKey;
      if (nextNoteKey) {
        const {trigger, form} = editor.newNote(noteId);
        note.replaceChildren(trigger, form);
      } else note.replaceChildren();
    }

    if (reading) {
      const replacement = reading.isConnected ? reading : [...root.querySelectorAll("[data-board-anchor]")]
        .find(node => node.dataset.boardAnchor === reading.dataset.boardAnchor);
      if (replacement) root.scrollTop += replacement.getBoundingClientRect().top - rootTop - offset;
    }
    if (focused && document.activeElement !== focused) {
      const replacement = findFocus(focusKey);
      if (replacement) replacement.focus({preventScroll: true});
      else {
        const fallback = cards.get(focusSection)?.node.querySelector(".board-section-title") || header.querySelector("h1");
        fallback?.focus({preventScroll: true});
      }
    }
  }

  return {
    render, clear, focusTrigger, isDrawing: () => Boolean(reveal),
    setPresence: snapshot => collab.setPresence(snapshot),
    flush: () => editor?.flush() ?? true, revealDraft: () => editor?.reveal(),
  };
}

export const RoundtableBoard = Object.freeze({mount});
