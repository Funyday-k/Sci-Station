const api = "/api/research/lab/";
const builtinTitles = {
  "paper-reading": ["精读论文", "Read a paper"], "research-question": ["研究问答", "Research question"],
  "related-work": ["比较相关工作", "Compare related work"], "gap-planning": ["查找研究空缺", "Identify research gaps"],
  "independent-check": ["双席独立复核", "Independent review"], "research-design": ["多席研究方案评议", "Research design review"],
  "research-priorities": ["研究任务排序", "Research priorities"]
};
const modeNames = {review: ["方案评审", "Review"], forum: ["多方权衡", "Forum"], prioritize: ["优先级排序", "Prioritize"]};

export function createTemplateController({$, req, tell, text, toolPanel, projectId, scopeAvailable, scopeGeneration, showTransfer, isHandingOff, action}) {
  let presets = [], current = null, original = null, selectedTemplate = null;

  const defaultTemplate = () => presets.find(p => p.id === "research-question");
  const templateTitle = template => builtinTitles[template.id] ? text(...builtinTitles[template.id]) : template.title;
  const form = () => ({title: $("title").value.trim(), mode: current?.mode || "review", seats: current?.seats || 1, prompt: $("prompt").value.trim()});
  const snapshot = p => JSON.stringify([p.title, p.mode, p.seats, p.prompt]);
  const dirtyTemplate = () => original !== null && snapshot(form()) !== original;
  const canLeave = () => !dirtyTemplate() || confirm(text("放弃尚未保存的模板更改？", "Discard unsaved template changes?"));

  function select(p) {
    current = p; const x = p || {title: "", mode: "review", seats: 1, prompt: ""}; original = snapshot(x);
    $("title").value = x.title; $("prompt").value = x.prompt;
    $("save").textContent = p && !p.builtin ? text("保存更改", "Save changes") : text("保存为个人模板", "Save as personal template");
    $("fork").hidden = !p || p.builtin; $("delete").hidden = !p || p.builtin;
  }

  function findTemplateAction(id, kind) {
    return $("lab-tools-dialog").querySelector(`[data-template-action="${kind}"][data-template-id="${CSS.escape(id)}"]`);
  }

  function templateEditButton(template) {
    const edit = document.createElement("button");
    edit.type = "button"; edit.dataset.templateId = template.id; edit.dataset.templateAction = "edit";
    edit.textContent = template.builtin ? text("作为个人模板编辑", "Edit as a personal template") : text("编辑模板", "Edit template");
    edit.onclick = () => { if (canLeave()) editTemplate(template, () => findTemplateAction(template.id, "edit")); };
    return edit;
  }

  function renderRoundtableTemplates() {
    const legacy = presets.filter(p => p.seats > 1);
    $("lab-legacy-template-list").replaceChildren(...legacy.map(template => {
      const entry = document.createElement("li"), identity = document.createElement("div"), title = document.createElement("h3"),
        metadata = document.createElement("p"), actions = document.createElement("div"), open = document.createElement("button");
      entry.dataset.templateId = template.id; identity.className = "lab-template-description"; title.textContent = templateTitle(template);
      const mode = modeNames[template.mode] ? text(...modeNames[template.mode]) : template.mode;
      const description = text(`${template.seats} 个席位 · ${mode}`, `${template.seats} seats · ${mode}`);
      metadata.className = "hint"; metadata.textContent = description;
      actions.className = "actions";
      open.type = "button"; open.textContent = text("复核后转到圆桌", "Review and open Roundtable");
      open.dataset.templateId = template.id; open.dataset.templateAction = "review";
      open.onclick = async () => {
        open.disabled = true;
        const owner = projectId();
        try {
          const {workspace} = await req("/api/health");
          if (owner !== projectId() || !scopeAvailable() || !$("lab-tools-dialog").open ||
              toolPanel.active() !== "roundtable-templates" || !open.isConnected) return;
          const context = [template.title, template.prompt].join("\n\n");
          const roundtablePreset = {mode: template.mode, seats: template.seats};
          $("lab-tools-dialog").close();
          showTransfer("out", {workspace, projectId: owner, projectGeneration: scopeGeneration(owner), sourceSessionId: "", context, materials: [], roundtablePreset}, description);
          $("lab-transfer-dialog").addEventListener("close", () => {
            if (!isHandingOff()) toolPanel.open("roundtable-templates", findTemplateAction(template.id, "review") || undefined);
          }, {once: true});
        } catch (error) { tell(error.message); }
        finally { open.disabled = false; }
      };
      identity.append(title, metadata); actions.append(open, templateEditButton(template)); entry.append(identity, actions); return entry;
    }));
  }

  function renderPresets() {
    const nav = $("presets"); nav.replaceChildren();
    for (const p of presets.filter(p => p.seats === 1)) {
      const row = document.createElement("li"), b = document.createElement("button"), active = (selectedTemplate || defaultTemplate()?.id) === p.id;
      b.type = "button"; b.textContent = templateTitle(p); b.dataset.id = p.id; b.className = "lab-template-choice";
      b.classList.toggle("active", active); b.setAttribute("aria-pressed", String(active));
      b.onclick = () => { if (canLeave()) { selectedTemplate = p.id; select(p); renderPresets(); nav.querySelector(`[data-id="${CSS.escape(p.id)}"]`)?.focus(); } };
      row.append(b, templateEditButton(p)); nav.append(row);
    }
    renderRoundtableTemplates();
  }

  function editTemplate(template, opener) {
    select(template);
    toolPanel.enter("template-edit", opener);
    $("title").focus();
  }

  function restoreTemplate(id, revision) {
    if (!id) return;
    const template = presets.find(item => item.id === id && item.seats === 1 && item.revision === revision);
    if (!template) {
      tell(text("原回答模板有变化，请重新选择。", "The original answer template changed. Select a template again."));
      return;
    }
    selectedTemplate = template.id;
    if (!dirtyTemplate()) select(template);
    renderPresets();
  }

  function resetTemplate() {
    if (!selectedTemplate) return;
    selectedTemplate = null;
    if (!dirtyTemplate()) select(defaultTemplate() || null);
    renderPresets();
  }

  async function refresh(selected) {
    presets = await req(api + "presets");
    const saved = presets.find(p => p.id === selected);
    if (saved?.seats === 1) selectedTemplate = saved.id;
    if (!presets.some(p => p.id === selectedTemplate && p.seats === 1)) selectedTemplate = null;
    renderPresets(); select(saved || presets.find(p => p.id === selectedTemplate) || defaultTemplate() || null);
  }

  async function save(fork) {
    const x = form(); if (!x.title || !x.prompt) throw Error("请填写模板名称和工作指引。");
    const edit = current && !current.builtin && !fork;
    if (edit) x.revision = current.revision;
    const result = await req(api + "presets" + (edit ? "/" + encodeURIComponent(current.id) : ""), edit ? "PUT" : "POST", x);
    await refresh(result.id); tell(text("个人模板已保存。", "Personal template saved."));
  }

  action("new", () => { if (canLeave()) editTemplate(null, () => $("new")); });
  action("save", () => save(false)); action("fork", () => save(true));
  action("delete", async () => {
    if (!current || current.builtin || !confirm("删除个人模板「" + current.title + "」？")) return;
    await req(api + "presets/" + encodeURIComponent(current.id), "DELETE", {revision: current.revision});
    await refresh(); tell("模板已删除。");
  });

  return {
    dirtyTemplate,
    canLeave,
    renderPresets,
    restoreTemplate,
    resetTemplate,
    refresh,
    activeTemplate: () => selectedTemplate ? presets.find(p => p.id === selectedTemplate) : defaultTemplate(),
    selectedSingleTemplate: () => presets.find(item => item.id === selectedTemplate && item.seats === 1),
  };
}
