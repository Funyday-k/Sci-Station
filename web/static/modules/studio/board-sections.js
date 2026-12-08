import { canPreview, originalHref as materialHref } from "./materials.js";

const stanceLabels = {
  support: "支持",
  oppose: "反对",
  qualified: "有保留",
  undecided: "尚未决定",
};
const materialLabels = {
  text: "已提取文字",
  failed: "文字提取失败",
  original_only: "仅原件",
  no_extractable_text: "无可提取文字",
};

export function element(tag, suffix, value) {
  const node = document.createElement(tag);
  if (suffix) node.className = `board-${suffix}`;
  if (value) node.textContent = value;
  return node;
}

export function anchor(node, key) {
  node.dataset.boardAnchor = key;
  return node;
}

export function action(label, key, callback, suffix = "action") {
  const button = element("button", suffix, label);
  button.type = "button";
  button.classList.add("button", "ghost", "small");
  button.dataset.boardFocus = key;
  button.addEventListener("click", () => callback(button));
  return button;
}

export function historicalName(identity, seat, session, round, source) {
  const saved = identity.sourceIdentity(seat, session, round, source);
  return saved ? identity.modelByline(saved) : identity.seatName(seat, session);
}

export function editControls(editor, spec, controls, content) {
  if (!editor?.canEdit(spec.key)) return;
  const {trigger, form} = editor.create(spec);
  controls.append(trigger);
  content.append(form);
}

export function editGroup(...controls) {
  const group = element("div", "edit-actions");
  group.append(...controls.filter(Boolean));
  return group;
}

export function contextFor(session) {
  const rounds = session.rounds || [];
  const published = session.status === "running" ? rounds.slice(0, -1) : rounds;
  const sources = new Map();
  const points = new Map();
  const positions = [];
  for (const round of published) {
    for (const turn of round.turns || []) {
      if (turn.status !== "done" || !turn.text?.trim()) continue;
      const source = {round: round.number, seat: turn.seat, model: turn.model};
      sources.set(JSON.stringify([round.number, turn.seat]), source);
      for (const point of turn.points || []) {
        if (point.id && point.text?.trim() && !points.has(point.id))
          points.set(point.id, {...point, source, positions: new Map()});
      }
      for (const position of turn.positions || []) {
        if (Object.hasOwn(stanceLabels, position.stance))
          positions.push({...position, source});
      }
    }
  }
  for (const position of positions)
    points.get(position.point_id)?.positions.set(position.source.seat, position);
  const members = session.members?.length ? session.members.map(member => member.id) : session.seats || [];
  return {members, points: [...points.values()], sources};
}

export function projectPoints({members, points}, session, identity) {
  return points.map(point => {
    const participants = new Set([...members, point.source.seat, ...point.positions.keys()]);
    const seats = [...participants].map(seat => {
      const value = point.positions.get(seat);
      const proposed = seat === point.source.seat;
      const source = value?.source || (proposed ? point.source : null);
      return {
        seat, name: source ? historicalName(identity, seat, session, source.round, source) : identity.seatName(seat, session), proposed,
        stance: value?.stance || (proposed ? "" : "unrecorded"),
        reason: value?.reason,
        source,
      };
    });
    return {id: point.id, text: point.text, seats};
  });
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function truncate(text, length) {
  const characters = Array.from(text);
  return characters.length <= length ? text : characters.slice(0, length).join("").trimEnd() + "…";
}

export function readText(parent, text, key, max = 420) {
  if (!text) return;
  const short = truncate(text, max);
  if (short === text) {
    parent.append(element("p", "prose", text));
    return;
  }
  const details = element("details", "excerpt");
  details.dataset.boardDetails = key;
  const summary = element("summary", "excerpt-toggle");
  summary.dataset.boardFocus = key;
  summary.append(element("span", "when-closed", "展开全文"), element("span", "when-open", "收起全文"));
  details.append(summary, element("p", "prose", text));
  parent.append(element("p", "prose excerpt-short", short), details);
}

export function sourceFor(ctx, round, seat, quote) {
  const source = ctx.sources.get(JSON.stringify([Number(round), seat]));
  return source && quote ? {...source, quote} : source;
}

function makeSourceButton(source, label, key, onSource) {
  return action(label, key, trigger => onSource(source, trigger), "source");
}

export function blockHeading(title, key, control) {
  const heading = anchor(element("h2", "section-title", title), `${key}:heading`);
  heading.tabIndex = -1;
  heading.dataset.boardFocus = `${key}:heading`;
  const row = element("div", "section-heading");
  row.append(heading);
  if (control) row.append(control);
  return row;
}

export function attribution(module, ctx, session, key, onSource, identity) {
  if (!module.source_seat) return null;
  const name = historicalName(identity, module.source_seat, session, module.source_round, module);
  const source = sourceFor(ctx, module.source_round, module.source_seat, module.body);
  const row = element("div", "attribution");
  if (source && onSource) row.append(makeSourceButton(source, `${name} · 第 ${source.round} 轮 ↗`, key, onSource));
  else row.textContent = module.source_round ? `${name} · 第 ${module.source_round} 轮` : `${name} 起草`;
  return row;
}

export function agendaModule(node, data, onAgenda, onSource, editor) {
  const {items, activeId, completed, key} = data;
  if (!items.length) {
    node.append(element("p", "empty", "议程待补充。"));
    return;
  }
  const list = element("ol", "agenda-list");
  list.setAttribute("aria-label", completed ? `议程，已完成 ${completed} 项` : "议程");
  for (const [index, item] of items.entries()) {
    const rowKey = `${key}:item:${item.id || index}`;
    const row = anchor(element("li", "agenda-item"), rowKey);
    const active = item.id === activeId && item.status !== "done";
    if (active) {
      row.dataset.current = "true";
      row.setAttribute("aria-current", "step");
    }
    if (item.status === "done") row.dataset.done = "true";
    const number = element("span", "agenda-index", item.status === "done" ? "✓" : String(index + 1));
    number.setAttribute("aria-hidden", "true");
    const content = element("div", "agenda-item-main");
    const title = onAgenda && item.id
      ? action(item.title, rowKey, trigger => onAgenda(item.id, trigger), "agenda-link")
      : element("span", "agenda-title", item.title);
    const line = element("div", "agenda-line");
    const controls = editGroup();
    line.append(title, controls);
    content.append(line);
    if (active || item.kind === "implementation") {
      content.append(element("span", "agenda-meta", [active && "当前议题", item.kind === "implementation" && "实施"].filter(Boolean).join(" · ")));
    }
    if (item.sourceLink && onSource) {
      content.append(makeSourceButton(item.sourceLink, "原话 ↗", `${rowKey}:source`, onSource));
    }
    if (item.id) editControls(editor, {
      type: "agenda", id: item.id, key: `agenda:${item.id}`, label: `编辑议题：${item.title}`,
      fields: {title: 240}, labels: {title: "议题"},
    }, controls, content);
    row.append(number, content);
    list.append(row);
  }
  node.append(list);
}

export function downloadLink(material, key, label, onDownload) {
  const link = element("a", "action", label);
  link.href = materialHref(material.id);
  link.download = material.name || "";
  link.dataset.boardFocus = key;
  link.setAttribute("aria-label", `下载 ${material.name || "会议附件"}`);
  link.addEventListener("click", event => onDownload(event, material));
  return link;
}

function materialCard(material, key, onPreview, onDownload, editor, annotation, referenced) {
  const rowKey = `${key}:file:${material.id}`;
  const card = anchor(element("article", "material-card"), rowKey);
  const original = materialHref(material.id);
  if (canPreview(material)) {
    const picture = action("", `${rowKey}:preview`, trigger => onPreview(material, trigger), "material-picture");
    picture.setAttribute("aria-label", `预览 ${material.name}`);
    picture.setAttribute("aria-haspopup", "dialog");
    const image = element("img");
    image.src = original + "?preview=1";
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.addEventListener("error", () => { picture.hidden = true; }, {once: true});
    picture.append(image);
    card.append(picture);
  }
  const header = element("div", "material-heading");
  const name = element("h3", "material-name", material.name || "会议附件");
  const download = downloadLink(material, `${rowKey}:download`, "下载", onDownload);
  const controls = editGroup(download);
  header.append(name, controls);
  card.append(header);
  const meta = [referenced && "已引用", formatSize(material.size), materialLabels[material.read_status]].filter(Boolean).join(" · ");
  if (meta) card.append(element("p", "material-meta", meta));
  if (material.excerpt) {
    const details = element("details", "material-excerpt");
    details.dataset.boardDetails = `${rowKey}:excerpt`;
    const summary = element("summary", "", "查看摘录");
    summary.dataset.boardFocus = details.dataset.boardDetails;
    details.append(summary, element("p", "prose", material.excerpt));
    card.append(details);
  }
  annotationBody(card, annotation, "主持人审阅");
  editControls(editor, {
    type: "material", id: material.id, key: `material:${material.id}`,
    label: `编辑材料审阅：${material.name || "会议附件"}`, action: "编辑审阅",
    fields: {body: 800}, labels: {body: "材料审阅"},
  }, controls, card);
  return card;
}

export function materialReferences(node, references, key, onDownload) {
  if (!references.length) return;
  const list = element("ul", "material-references");
  list.setAttribute("aria-label", "本节引用的材料");
  for (const material of references) {
    const row = element("li");
    const link = downloadLink(material, `${key}:reference:${material.id}`, material.name || "会议附件", onDownload);
    link.setAttribute("aria-label", `下载引用材料 ${material.name || "会议附件"}`);
    row.append(link);
    list.append(row);
  }
  node.append(list);
}

export function materialsModule(node, data, onPreview, onDownload, editor) {
  const {materials, key, annotations, references} = data;
  if (!materials.length) {
    node.append(element("p", "empty", "暂无附件。"));
    return;
  }
  const grid = element("div", "material-grid");
  const referenced = new Set(references.map(material => material.id));
  for (const material of materials) {
    grid.append(materialCard(material, key, onPreview, onDownload, editor, annotations[material.id], referenced.has(material.id)));
  }
  node.append(grid);
}

function annotationBody(parent, annotation, label) {
  if (!annotation?.body) return;
  const block = element("div", "host-annotation");
  block.append(element("span", "host-label", label));
  readText(block, annotation.body, `${label}:${parent.dataset.boardAnchor}`, 200);
  parent.append(block);
}

export function positionsModule(node, data, onSource, editor) {
  const {points, key, annotations} = data;
  if (!points.length) {
    node.append(element("p", "empty", "暂无观点。"));
    return;
  }
  const list = element("div", "point-list");
  for (const [index, point] of points.entries()) {
    const rowKey = `${key}:point:${point.id}`;
    const details = anchor(element("details", "point"), rowKey);
    details.dataset.boardDetails = rowKey;
    details.open = index === 0;
    const summary = element("summary", "point-summary");
    summary.dataset.boardFocus = rowKey;
    summary.append(element("span", "point-title", point.text));
    const counts = new Map();
    for (const seat of point.seats) {
      if (Object.hasOwn(stanceLabels, seat.stance))
        counts.set(seat.stance, (counts.get(seat.stance) || 0) + 1);
    }
    const tally = element("span", "point-tally");
    for (const [stance, label] of Object.entries(stanceLabels)) {
      if (!counts.has(stance)) continue;
      const tag = element("span", "stance", `${label} ${counts.get(stance)}`);
      tag.dataset.stance = stance;
      tally.append(tag);
    }
    if (tally.childElementCount) summary.append(tally);
    details.append(summary);
    const members = element("ul", "point-seats");
    members.setAttribute("aria-label", "席位的立场");
    for (const seat of point.seats) {
      const seatKey = `${rowKey}:seat:${seat.seat}`;
      const row = anchor(element("li", "point-seat"), seatKey);
      const identity = element("div", "point-identity");
      identity.append(element("strong", "point-name", seat.name));
      const stance = element("span", "stance",
        stanceLabels[seat.stance] || (seat.proposed ? "提出者" : "未表态"));
      stance.dataset.stance = seat.stance;
      identity.append(stance);
      row.append(identity);
      if (seat.reason) row.append(element("p", "point-reason", seat.reason));
      if (seat.source && onSource) {
        const source = makeSourceButton(seat.source, `第 ${seat.source.round} 轮原话 ↗`, `${seatKey}:source`, onSource);
        source.setAttribute("aria-label", `查看 ${seat.name} 第 ${seat.source.round} 轮原话`);
        row.append(source);
      }
      members.append(row);
    }
    details.append(members);
    const annotation = annotations[point.id];
    annotationBody(details, annotation, "主持人批注");
    const controls = editGroup();
    if (editor) details.append(controls);
    editControls(editor, {
      type: "point", id: point.id, key: `point:${point.id}`,
      label: `编辑观点批注：${truncate(point.text, 48)}`, action: annotation?.body ? "编辑批注" : "添加批注",
      fields: {body: 800}, labels: {body: "主持人批注"},
    }, controls, details);
    list.append(details);
  }
  node.append(list);
}
