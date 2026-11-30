"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const presetDefs = [
    ["work", "项目协作", "Collaboration", "接续工作，复核改动", "Continue work and review changes", '<path d="M14 20h17m11-1 10-7m-10 9 10 8m10-16 10 6m-10 9 10-7"/><rect x="4" y="15" width="11" height="10" rx="2"/><rect x="30" y="15" width="12" height="10" rx="2"/><circle cx="57" cy="10" r="4"/><circle cx="57" cy="30" r="4"/><rect x="72" y="15" width="12" height="10" rx="2"/>'],
    ["review", "方案评审", "Design review", "提出方案，检验异议", "Propose options and test objections", '<rect x="8" y="7" width="29" height="26" rx="3"/><path d="M14 14h15m-15 6h11m-11 6h8m18-6h9"/><circle cx="58" cy="18" r="10"/><path d="m65 26 8 7m-19-15 3 3 5-6"/>'],
    ["prioritize", "优先级排序", "Prioritize", "比较标准，排列次序", "Compare criteria and rank items", '<circle cx="12" cy="10" r="2"/><circle cx="12" cy="20" r="2"/><circle cx="12" cy="30" r="2"/><path d="M19 10h48M19 20h34M19 30h18m39-22v23m-5-5 5 5 5-5"/>'],
    ["forum", "多方权衡", "Trade-offs", "比较立场，保留分歧", "Compare stances and keep disagreements", '<path d="m22 10 20 7m-20 13 20-7m-1-15 4 6m7 6 17-2m-18 6 14 7"/><circle cx="17" cy="8" r="5"/><circle cx="17" cy="32" r="5"/><circle cx="38" cy="6" r="3"/><circle cx="47" cy="20" r="6"/><circle cx="75" cy="17" r="5"/><circle cx="70" cy="33" r="3"/>'],
  ];
  const sourceNames = {
    group: ["路由组", "Routing"],
    codex: ["Codex", "Codex"],
    cursor: ["Cursor", "Cursor"],
    antigravity: ["Antigravity", "Antigravity"],
    claude: ["Claude", "Claude"],
    anthropic: ["Anthropic", "Anthropic"],
    gemini: ["Gemini", "Gemini"],
    google: ["Google", "Google"],
    openai: ["OpenAI", "OpenAI"],
    "openai-compatible": ["兼容接口", "Compatible"],
    copilot: ["Copilot", "Copilot"],
    github: ["GitHub", "GitHub"],
    opencode: ["OpenCode", "OpenCode"],
    qwen: ["Qwen", "Qwen"],
    alibaba: ["Qwen", "Qwen"],
    kimi: ["Kimi", "Kimi"],
    moonshot: ["Kimi", "Kimi"],
    aider: ["Aider", "Aider"],
    pi: ["Pi", "Pi"],
    amp: ["Amp", "Amp"],
    droid: ["Droid", "Droid"],
    magpie: ["Magpie", "Magpie"],
  };
  const effortName = (value) => window.SciModelEffort.label(value);
  const text = (zh, en) => window.SciStationI18n?.text(zh, en) ?? zh;
  // Auto uses the provider default and is valid for every available model.
  const availableEfforts = model => model ? ["auto", ...(model.efforts || [])] : [];
  const make = (tag, className, copy) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (copy !== undefined) node.textContent = copy;
    return node;
  };
  function modelSource(model) {
    if (!model) return "";
    if (model.source) return String(model.source);
    const id = String(model.id || "");
    return id.includes("/") ? id.split("/")[0] : "";
  }
  function sourceTitle(source) {
    if (!source) return text("全部来源", "All providers");
    const key = String(source).toLowerCase();
    if (Object.hasOwn(sourceNames, key)) return text(sourceNames[key][0], sourceNames[key][1]);
    return String(source);
  }
  function sourceHeading(source) {
    if (!source) return text("模型", "MODELS");
    const key = String(source).toLowerCase();
    if (key === "group") return text("路由组", "ROUTING");
    if (key === "openai-compatible") return text("兼容接口", "COMPATIBLE");
    return sourceTitle(source).toUpperCase();
  }

  function mount({api, assetFor, storageGet, storageSet, materials, onRosterChange, subagentsEnabled = () => true}) {
    const form = $("create-form");
    const continuous = window.RoundtableContinuous.mount("create", {storageGet, storageSet});
    const continuousToggle = $("create-continuous-enabled");
    const draftsKey = "studio.setup-drafts.v1";
    function readDrafts() {
      try {
        const stored = JSON.parse(storageGet(draftsKey) || "{}");
        if (stored && typeof stored === "object" && !Array.isArray(stored)) return stored;
      } catch (_) {}
      return {};
    }
    let draftKey = null, scope = null, members = [], preset = "work", selectionTouched = false;
    let lastDraftSeat = 0, editingMember = null, directoryOpener = null;
    const seatTriggers = new Map();
    let models = [], modelIndex = new Map(), defaultModel = "", loading = false, issue = "", writing = false;
    let request = 0, directoryLoaded = false, directoryRequest = null;

    function save() {
      if (draftKey === null) return;
      const drafts = readDrafts();
      drafts[draftKey] = {topic: $("new-topic").value, members, preset, selectionTouched, lastDraftSeat};
      const attachments = materials?.ready() || [];
      if (attachments.length) {
        drafts[draftKey].materials = attachments.map(({id, name, mime, size, read_status}) => ({
          id, name, mime, size, read_status,
        }));
      }
      storageSet(draftsKey, JSON.stringify(drafts));
    }
    function mentionMembers() {
      if (draftKey === null) return [];
      return members.map(({model, label, draftSeat}) => ({
        id: "seat-" + draftSeat,
        label: `${label || modelIndex.get(model)?.label || model} · ${text("席位", "Seat")} ${draftSeat}`,
        model,
      }));
    }
    function syncPickerPlacement() {
      const picker = $("member-picker");
      const empty = members.length === 0;
      $("seats-section").classList.toggle("is-empty", empty);
      $("seating-empty").hidden = !empty;
      $("seating-workspace").hidden = empty;
      picker.className = empty ? "button secondary" : "button secondary small";
      if (empty) {
        $("member-header-actions").replaceChildren();
        $("seating-empty-cta").replaceChildren(picker);
      } else {
        $("seating-empty-cta").replaceChildren();
        $("member-header-actions").replaceChildren(picker);
      }
    }
    function syncTriggerExpanded(open) {
      $("member-picker").setAttribute("aria-expanded", String(open && !editingMember));
      for (const [member, trigger] of seatTriggers) {
        trigger.setAttribute("aria-expanded", String(open && editingMember === member));
      }
    }
    function setDirectory(open, targetMember = null, opener = null) {
      editingMember = open ? targetMember : null;
      if (open) directoryOpener = opener || $("member-picker");
      $("member-directory").hidden = !open;
      syncTriggerExpanded(open);
      const badge = $("member-directory-target");
      if (editingMember) {
        const seatIndex = members.indexOf(editingMember);
        badge.hidden = false;
        badge.textContent = text(`更换第 ${seatIndex + 1} 席`, `Replace seat ${seatIndex + 1}`);
      } else {
        badge.hidden = true;
        badge.textContent = "";
      }
      if (open) {
        paintOptions();
        $("member-search").focus({preventScroll:true});
      }
    }
    function closeDirectory(restoreFocus = false) {
      const opener = directoryOpener;
      directoryOpener = null;
      setDirectory(false);
      if (restoreFocus) (opener || $("member-picker"))?.focus({preventScroll:true});
    }
    function validMember(member) {
      const model = modelIndex.get(member.model);
      return !!model && (member.effort === "auto" || model.efforts?.includes(member.effort));
    }
    function canSubmit() {
      return draftKey !== null && !loading && !issue && members.length > 0 &&
        members.every(validMember) && !materials?.busy() && !materials?.failed();
    }
    function paintStatus() {
      const unavailable = members.some(member => !validMember(member));
      $("member-status").textContent = loading
        ? text("正在读取模型…", "Loading models…")
        : issue || (unavailable ? text("已选型号或思考程度不可用，请调整席位。", "A selected model or effort is unavailable.") : "");
      $("retry-members").hidden = loading || !issue;
      $("single-seat-hint").hidden = members.length !== 1 || !subagentsEnabled();
      $("create-submit").disabled = writing || !canSubmit();
    }
    function setBusy(busy) {
      writing = busy;
      form.inert = busy;
      form.setAttribute("aria-busy", String(busy));
      materials?.setDisabled(busy);
      $("create-submit").textContent = busy ? text("正在创建…", "Starting…") : text("创建圆桌", "Start roundtable");
      paintStatus();
    }
    function familyFallbackSource(model) {
      const hay = `${model?.id || ""} ${model?.label || ""}`.toLowerCase();
      if (hay.includes("claude")) return "claude";
      if (hay.includes("gemini")) return "gemini";
      if (hay.includes("gpt-") || hay.includes("o1") || hay.includes("o3") || hay.includes("o4")) return "openai";
      if (hay.includes("qwen")) return "qwen";
      if (hay.includes("kimi")) return "kimi";
      return "";
    }
    function modelIcon(source, model = null) {
      const key = String(source || "").toLowerCase();
      const src = assetFor(source) || (key !== "group" && model ? assetFor(familyFallbackSource(model)) : "");
      if (src) { const img = make("img", "model-source-icon"); img.src = src; img.alt = ""; return img; }
      const tile = make("span", "model-source-icon neutral-model");
      tile.setAttribute("aria-hidden", "true");
      const iconName = key === "group" ? "route" : "model";
      const svg = window.RoundtableIcons?.iconNode?.(iconName) || window.RoundtableIcons?.iconNode?.("model");
      if (svg) tile.replaceChildren(svg);
      return tile;
    }
    function orderedSources() {
      const seen = new Set();
      const rest = [];
      let hasGroup = false;
      for (const model of models) {
        const src = modelSource(model);
        if (!src || seen.has(src)) continue;
        seen.add(src);
        if (src === "group") hasGroup = true;
        else rest.push(src);
      }
      return hasGroup ? ["group", ...rest] : rest;
    }
    function pickCrossProviderPair() {
      if (models.length < 2) return [];
      const first = modelIndex.get(defaultModel) || models[0];
      const firstSrc = modelSource(first);
      const different = models.find(candidate => candidate.id !== first.id && modelSource(candidate) !== firstSrc);
      const second = different || models.find(candidate => candidate.id !== first.id);
      return second ? [first, second] : [];
    }
    function paintQuickPicks() {
      const emptyContainer = $("member-quick-picks");
      const inlineContainer = $("member-inline-picks");
      emptyContainer.replaceChildren();
      inlineContainer.replaceChildren();
      if (loading || issue || !models.length) {
        emptyContainer.hidden = true;
        inlineContainer.hidden = true;
        return;
      }
      if (members.length === 0) {
        const chips = [];
        const pair = pickCrossProviderPair();
        if (pair.length === 2) {
          const btn = make("button", "quick-pick-chip quick-pick-pair");
          btn.type = "button";
          const plus = window.RoundtableIcons?.iconNode?.("plus");
          if (plus) btn.append(plus);
          btn.append(make("span", "", text("双模型互评", "2-model pair")));
          btn.title = `${pair[0].label || pair[0].id} + ${pair[1].label || pair[1].id}`;
          btn.addEventListener("click", () => {
            selectionTouched = true;
            members = pair.map(createMember);
            save();
            paintMembers(members[1]);
            paintOptions();
          });
          chips.push(btn);
        }
        const seenSources = new Set();
        const picks = [];
        for (const candidate of models) {
          const src = modelSource(candidate) || candidate.id;
          if (seenSources.has(src)) continue;
          seenSources.add(src);
          picks.push(candidate);
          if (picks.length >= 3) break;
        }
        if (picks.length < 2) {
          for (const candidate of models) {
            if (!picks.includes(candidate)) picks.push(candidate);
            if (picks.length >= 3) break;
          }
        }
        for (const candidate of picks) {
          const btn = make("button", "quick-pick-chip");
          btn.type = "button";
          btn.title = candidate.id;
          btn.append(modelIcon(modelSource(candidate), candidate), make("span", "", candidate.label || candidate.id));
          btn.addEventListener("click", () => {
            selectionTouched = true;
            members.push(createMember(candidate));
            save();
            paintMembers(members.at(-1));
            paintOptions();
          });
          chips.push(btn);
        }
        emptyContainer.replaceChildren(...chips);
        emptyContainer.hidden = chips.length === 0;
        inlineContainer.hidden = true;
        return;
      }
      emptyContainer.hidden = true;
      if (members.length === 1 && models.length > 1) {
        const current = members[0];
        const currentSrc = current.source || modelSource(modelIndex.get(current.model));
        const suggestions = [];
        for (const candidate of models) {
          if (candidate.id === current.model) continue;
          const src = modelSource(candidate);
          if (src !== currentSrc && !suggestions.some(item => modelSource(item) === src)) {
            suggestions.push(candidate);
          }
          if (suggestions.length >= 2) break;
        }
        for (const candidate of models) {
          if (suggestions.length >= 2) break;
          if (candidate.id !== current.model && !suggestions.includes(candidate)) suggestions.push(candidate);
        }
        const chips = suggestions.map(candidate => {
          const btn = make("button", "quick-pick-chip");
          btn.type = "button";
          btn.title = text(`添加 ${candidate.label || candidate.id}`, `Add ${candidate.label || candidate.id}`);
          const plus = window.RoundtableIcons?.iconNode?.("plus");
          if (plus) btn.append(plus);
          btn.append(modelIcon(modelSource(candidate), candidate), make("span", "", candidate.label || candidate.id));
          btn.addEventListener("click", () => {
            selectionTouched = true;
            members.push(createMember(candidate));
            save();
            paintMembers(members.at(-1));
            paintOptions();
          });
          return btn;
        });
        inlineContainer.replaceChildren(...chips);
        inlineContainer.hidden = chips.length === 0;
      } else {
        inlineContainer.hidden = true;
      }
    }

    const seatingPlan = window.RoundtableSeating.mount(assetFor);
    function replaceMemberModel(member, candidate) {
      if (!member || !candidate) return;
      const index = members.indexOf(member);
      if (index < 0) return;
      const efforts = availableEfforts(candidate);
      member.model = candidate.id;
      member.label = candidate.label;
      member.source = candidate.source;
      if (!efforts.includes(member.effort)) member.effort = "auto";
      selectionTouched = true;
      save();
      closeDirectory(false);
      paintMembers(member);
      paintOptions();
      $("chosen-members").children[index]?.querySelector(".chosen-model-trigger")?.focus({preventScroll:true});
    }
    function paintMembers(changedMember) {
      seatTriggers.clear();
      syncPickerPlacement();
      seatingPlan.render(members, modelIndex, changedMember);
      const rows = members.map((member, index) => {
        const model = modelIndex.get(member.model);
        const name = model?.label || member.label || member.model;
        const source = model ? modelSource(model) : (member.source || "");
        const row = make("div", "chosen-member");
        row.addEventListener("pointerenter", () => seatingPlan.highlight(member));
        row.addEventListener("pointerleave", () => seatingPlan.highlight(null));
        row.addEventListener("focusin", () => seatingPlan.reveal(member));
        row.addEventListener("focusout", () => seatingPlan.highlight(null));
        row.append(modelIcon(source, model));
        const identity = make("div", "chosen-identity");
        const trigger = make("button", "chosen-model-trigger");
        trigger.type = "button";
        trigger.disabled = !models.length;
        trigger.title = member.model;
        trigger.setAttribute("aria-label", text(`第 ${index + 1} 席模型：${name}`, `Seat ${index + 1} model: ${name}`));
        trigger.setAttribute("aria-controls", "member-directory");
        const isEditingThis = !$("member-directory").hidden && editingMember === member;
        trigger.setAttribute("aria-expanded", String(isEditingThis));
        seatTriggers.set(member, trigger);
        if (isEditingThis) directoryOpener = trigger;
        const triggerText = make("strong", "", name);
        const chevron = window.RoundtableIcons?.iconNode?.("chevronDown");
        trigger.append(triggerText);
        if (chevron) trigger.append(chevron);
        trigger.addEventListener("click", () => {
          if (!$("member-directory").hidden && editingMember === member) {
            closeDirectory(true);
            return;
          }
          setDirectory(true, member, trigger);
          if (!directoryLoaded && !loading) refresh();
        });
        identity.append(trigger);
        row.append(identity);
        if (index === 0) row.append(make("span", "chief-label", text("首席", "Chair")));
        else {
          const chief = make("button", "text-button make-chief", text("设为首席", "Make chair"));
          chief.type = "button"; chief.setAttribute("aria-label", text(`设 ${name} 为首席`, `Make ${name} chair`));
          chief.addEventListener("click", () => {
            members.unshift(members.splice(index, 1)[0]); selectionTouched = true; save(); paintMembers(member);
          });
          row.append(chief);
        }
        const level = make("div", "effort-field");
        const levelLabel = make("label", "sr-only", text("思考", "Effort"));
        const control = make("div", "model-effort-control");
        const slider = make("input");
        const output = make("output");
        slider.id = levelLabel.htmlFor = "draft-seat-effort-" + member.draftSeat;
        slider.setAttribute("aria-label", text(`第 ${index + 1} 席的思考程度`, `Seat ${index + 1} reasoning effort`));
        function selectEffort(value) {
          member.effort = value;
          selectionTouched = true;
          save();
          paintStatus();
        }
        const effort = window.SciModelEffort.bind(slider, output, value => {
          selectEffort(value);
          resetEffort?.remove();
        });
        const selected = effort.setOptions(availableEfforts(model), member.effort);
        control.append(slider, output);
        level.append(levelLabel, control);
        let resetEffort;
        if (model && selected !== member.effort) {
          const fallback = effortName(selected);
          resetEffort = make("button", "text-button reset-effort", text(`改用${fallback}`, `Use ${fallback}`));
          resetEffort.type = "button";
          resetEffort.addEventListener("click", () => {
            selectEffort(selected);
            (slider.disabled ? trigger : slider).focus({preventScroll:true});
            resetEffort.remove();
          });
          level.append(resetEffort);
        }
        row.append(level);
        const duplicate = make("button", "icon-button duplicate-member");
        duplicate.type = "button";
        duplicate.title = text("复制席位", "Duplicate seat");
        duplicate.setAttribute("aria-label", text(`复制 ${name} 的席位`, `Duplicate ${name}`));
        const svg = window.RoundtableIcons?.iconNode?.("copy"); if (svg) duplicate.replaceChildren(svg);
        duplicate.addEventListener("click", () => {
          members.splice(index + 1, 0, {...member, draftSeat: ++lastDraftSeat});
          selectionTouched = true;
          save();
          paintMembers(members[index + 1]);
          const nextRow = $("chosen-members").children[index + 1];
          const effortInput = nextRow.querySelector(".effort-field input");
          (effortInput.disabled ? nextRow.querySelector(".duplicate-member") : effortInput).focus({preventScroll:true});
        });
        row.append(duplicate);
        const remove = make("button", "icon-button remove-member");
        const removeSvg = window.RoundtableIcons?.iconNode?.("close"); if (removeSvg) remove.replaceChildren(removeSvg);
        remove.type = "button";
        remove.title = text(`移除 ${name}`, `Remove ${name}`);
        remove.setAttribute("aria-label", remove.title);
        remove.addEventListener("click", () => {
          if (editingMember === member) closeDirectory(false);
          selectionTouched = true; members.splice(index, 1); save(); paintMembers(members[index] || members[index - 1]); paintOptions();
        });
        row.append(remove);
        return row;
      });
      const list = $("chosen-members");
      list.replaceChildren(...rows);
      const selectedRow = rows[members.indexOf(changedMember)];
      if (selectedRow && list.scrollHeight > list.clientHeight && list.getBoundingClientRect) {
        const viewport = list.getBoundingClientRect();
        const target = selectedRow.getBoundingClientRect();
        if (target.bottom > viewport.bottom) list.scrollTop += target.bottom - viewport.bottom;
        else if (target.top < viewport.top) list.scrollTop += target.top - viewport.top;
      }
      paintQuickPicks();
      paintStatus();
      onRosterChange?.();
    }
    function selectRailSource(value) {
      $("member-source").value = value;
      paintOptions();
      const target = Array.from($("member-source-rail").children).find(node => node.dataset.source === value);
      target?.focus();
    }
    function paintRail(sources, activeSource) {
      const rail = $("member-source-rail");
      const nodes = [];
      const makeRailButton = (value, labelText, iconContent, index) => {
        const btn = make("button", "directory-rail-item");
        btn.type = "button";
        btn.id = `member-provider-${index}`;
        btn.dataset.source = value;
        btn.title = labelText;
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-label", labelText);
        btn.setAttribute("aria-controls", "member-options");
        const active = activeSource === value;
        btn.tabIndex = active ? 0 : -1;
        btn.setAttribute("aria-selected", String(active));
        if (active) $("member-options").setAttribute("aria-labelledby", btn.id);
        btn.classList.toggle("is-active", active);
        if (iconContent) btn.append(iconContent);
        btn.addEventListener("click", () => selectRailSource(value));
        return btn;
      };
      const allIcon = window.RoundtableIcons?.iconNode?.("dashboard");
      nodes.push(makeRailButton("", text("全部来源", "All providers"), allIcon, 0));
      if (sources.length > 0) {
        const divider = make("span", "directory-rail-divider");
        divider.setAttribute("aria-hidden", "true");
        nodes.push(divider);
        for (const [index, source] of sources.entries()) {
          nodes.push(makeRailButton(source, sourceTitle(source), modelIcon(source), index + 1));
        }
      }
      rail.replaceChildren(...nodes);
    }
    function paintOptions() {
      const sources = orderedSources();
      const activeSource = $("member-source").value;
      paintRail(sources, activeSource);
      const query = $("member-search").value.trim().toLocaleLowerCase();
      const results = models.filter(model => {
        const src = modelSource(model);
        return (!activeSource || src === activeSource) &&
          (!query || [model.id, model.label, src, sourceTitle(src)].join(" ").toLocaleLowerCase().includes(query));
      });
      const groups = new Map();
      for (const model of results) {
        const src = modelSource(model);
        if (!groups.has(src)) groups.set(src, []);
        groups.get(src).push(model);
      }
      const nodes = [];
      for (const [src, items] of groups) {
        if (src) {
          nodes.push(make("div", "directory-group-heading", sourceHeading(src)));
        }
        for (const model of items) {
          if (editingMember) {
            const btn = make("button", "model-option model-option-single");
            btn.type = "button";
            btn.dataset.modelId = model.id;
            const current = editingMember.model === model.id;
            btn.classList.toggle("is-selected", current);
            btn.setAttribute("aria-pressed", String(current));
            btn.title = model.id;
            btn.append(modelIcon(src, model), make("strong", "", model.label || model.id));
            if (src && !activeSource) btn.append(make("span", "model-source", sourceTitle(src)));
            const check = make("span", "model-option-check");
            check.setAttribute("aria-hidden", "true");
            const checkSvg = current ? window.RoundtableIcons?.iconNode?.("check") : null;
            if (checkSvg) check.append(checkSvg);
            btn.append(check);
            btn.addEventListener("click", () => replaceMemberModel(editingMember, model));
            nodes.push(btn);
          } else {
            const label = make("label", "model-option");
            const input = make("input"); input.type = "checkbox"; input.value = model.id;
            input.checked = members.some(member => member.model === model.id);
            label.classList.toggle("is-selected", input.checked);
            input.addEventListener("change", () => {
              selectionTouched = true;
              label.classList.toggle("is-selected", input.checked);
              if (input.checked) members.push(createMember(model));
              else members = members.filter(member => member.model !== model.id);
              save(); paintMembers(input.checked ? members.at(-1) : null);
            });
            const check = make("span", "model-option-check");
            check.setAttribute("aria-hidden", "true");
            const checkSvg = window.RoundtableIcons?.iconNode?.("check");
            if (checkSvg) check.append(checkSvg);
            label.append(input, modelIcon(src, model), make("strong", "", model.label || model.id));
            if (src && !activeSource) label.append(make("span", "model-source", sourceTitle(src)));
            label.append(check);
            label.title = model.id;
            nodes.push(label);
          }
        }
      }
      if (!nodes.length) {
        nodes.push(make("p", "directory-empty", loading
          ? text("正在读取…", "Loading…")
          : issue ? text("目录暂不可用", "Directory unavailable") : text("没有匹配的型号", "No matching models")));
      }
      $("member-options").replaceChildren(...nodes);
    }
    function selectDefault() {
      if (selectionTouched || members.length || !modelIndex.has(defaultModel)) return;
      members = [createMember(modelIndex.get(defaultModel))];
    }
    function createMember(model) {
      return {model: model.id, effort: "auto", label: model.label, source: model.source, draftSeat: ++lastDraftSeat};
    }
    function restoreMembers(saved, previousSeat) {
      const old = Array.isArray(saved) ? saved.filter(member => typeof member?.model === "string") : [];
      const valid = number => Number.isSafeInteger(number) && number > 0 && number < 1e9;
      const seen = new Set();
      lastDraftSeat = old.reduce((last, member) => valid(member.draftSeat) ? Math.max(last, member.draftSeat) : last,
        valid(previousSeat) ? previousSeat : 0);
      return old.map(member => {
        const draftSeat = valid(member.draftSeat) && !seen.has(member.draftSeat) ? member.draftSeat : ++lastDraftSeat;
        seen.add(draftSeat);
        return {...member, effort: member.effort || "auto", draftSeat};
      });
    }
    function refresh() {
      directoryRequest = readModelDirectory();
      return directoryRequest;
    }
    async function readModelDirectory() {
      const current = ++request;
      loading = true; issue = ""; paintStatus(); paintOptions();
      try {
        const result = await api("/models");
        if (current !== request) return;
        models = (result.models || []).filter(model => model && typeof model.id === "string");
        defaultModel = result.default_model || "";
        directoryLoaded = true;
        if (!models.length) issue = text("模型目录中暂无可用型号。", "No models available in the catalog.");
      } catch (error) {
        if (current !== request) return;
        models = []; defaultModel = ""; directoryLoaded = false;
        issue = text("无法读取模型目录。", "Could not load model catalog. ") + (error.message || "");
      } finally {
        if (current === request) {
          loading = false; modelIndex = new Map(models.map(model => [model.id, model]));
          const filter = $("member-source"), old = filter.value;
          const sources = orderedSources();
          filter.replaceChildren(new Option(text("所有来源", "All providers"), ""), ...sources.map(src => new Option(sourceTitle(src), src)));
          filter.value = sources.includes(old) ? old : "";
          selectDefault(); paintOptions(); paintMembers();
        }
      }
    }
    async function applyLabPreset(mode, count, stillCurrent = () => true) {
      if (!draftKey || writing || !["review","forum","prioritize"].includes(mode)) return false;
      const key = draftKey, seats = Number(count);
      if (!Number.isInteger(seats) || seats < 1 || seats > 4) return false;
      const previousPreset = preset;
      if (!directoryLoaded) await (loading && directoryRequest ? directoryRequest : refresh());
      if (draftKey !== key || writing || preset !== previousPreset || !models.length || !stillCurrent()) return false;
      preset = mode;
      $("preset-" + mode).checked = true;
      const roster = members.filter(validMember).slice(0, seats);
      const preferred = modelIndex.get(defaultModel) || models[0];
      while (roster.length < seats) {
        const available = models.find(candidate => !roster.some(member => member.model === candidate.id));
        roster.push(createMember(roster.length ? available || modelIndex.get(roster[0].model) : preferred));
      }
      members = roster;
      selectionTouched = true;
      save(); paintOptions(); paintMembers();
      return true;
    }
    const presetCardNodes = new Map();
    function paintPresetLabels() {
      for (const [id, zhTitle, enTitle, zhCaption, enCaption] of presetDefs) {
        const entry = presetCardNodes.get(id);
        if (!entry) continue;
        const caption = text(zhCaption, enCaption);
        entry.card.title = caption;
        entry.titleNode.textContent = text(zhTitle, enTitle);
        entry.srNode.textContent = caption;
      }
    }
    function open(project) {
      const key = (project.id || project.path) + (project.conversationGeneration ? ":"+project.conversationGeneration : "");
      if (draftKey === key) return;
      save();
      draftKey = key;
      scope = project.global ? {scope: "global"} :
        (project.id ? {project_id: project.id} : {project: project.path});
      if(project.conversationGeneration) scope.conversationGeneration=project.conversationGeneration;
      $("create-project-access").textContent = project.global
        ? text("此会话无项目文件权限", "This session has no project file access")
        : text("讨论仅读取项目文件", "Discussion has read-only access to project files");
      continuous.open(key);
      $("setup-advanced").open = continuousToggle.checked;
      const draft = readDrafts()[key] || {};
      members = restoreMembers(draft.members, draft.lastDraftSeat);
      preset = presetDefs.some(([id]) => id === draft.preset) ? draft.preset : "work";
      selectionTouched = !!draft.selectionTouched;
      $("new-topic").value = typeof draft.topic === "string" ? draft.topic : "";
      materials?.set(draft.materials);
      $("preset-" + preset).checked = true;
      $("member-search").value = ""; $("member-source").value = "";
      setDirectory(false); selectDefault(); paintOptions(); paintMembers();
      if (!directoryLoaded && !loading) refresh();
    }
    function suspend() {
      save();
      draftKey = null;
      materials?.reset();
      onRosterChange?.();
      setDirectory(false);
    }
    function complete() {
      if (draftKey !== null) {
        const drafts = readDrafts();
        delete drafts[draftKey]; storageSet(draftsKey, JSON.stringify(drafts));
      }
      continuous.complete();
      draftKey = null;
      materials?.reset();
      onRosterChange?.();
      setDirectory(false);
    }
    function retire() {
      draftKey = null;
      scope = null;
      continuous.open(null);
      materials?.reset();
      $("new-topic").value = "";
      form.inert = true;
    }
    function payload(target = "") {
      const chief = members.find(member => target === "seat-" + member.draftSeat);
      const roster = chief ? [chief, ...members.filter(member => member !== chief)] : members;
      const result = {...scope, members:roster.map(({model,effort}) => ({model,effort})), preset};
      const attachments = materials?.ready() || [];
      if (attachments.length) result.material_ids = attachments.map(item => item.id);
      const configured = continuous.payload($("new-topic").value);
      if (configured) result.continuous = configured;
      return result;
    }
    for (const [id, zhTitle, enTitle, zhCaption, enCaption, drawing] of presetDefs) {
      const label = make("label", "preset-card");
      const input = make("input"); input.type = "radio"; input.name = "create-preset"; input.value = id; input.id = "preset-" + id;
      const art = make("span", "preset-figure");
      /* html-sink: static built-in preset illustration SVG from constant table */
      art.innerHTML = '<svg viewBox="0 0 90 40" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + drawing + "</svg>";
      const caption = text(zhCaption, enCaption);
      const titleNode = make("strong", "", text(zhTitle, enTitle));
      const srNode = make("span", "sr-only", caption);
      label.title = caption;
      label.append(input, art, titleNode, srNode);
      presetCardNodes.set(id, { card: label, titleNode, srNode });
      input.addEventListener("change", () => { preset = id; save(); });
      $("preset-options").append(label);
    }
    $("new-topic").addEventListener("input", save);
    $("member-picker").addEventListener("click", () => {
      const show = $("member-directory").hidden || Boolean(editingMember);
      if (show) {
        setDirectory(true, null, $("member-picker"));
        if (!directoryLoaded && !loading) refresh();
      } else {
        closeDirectory(false);
      }
    });
    $("member-search").addEventListener("input", paintOptions);
    $("member-search").addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) event.preventDefault();
    });
    $("member-source").addEventListener("change", paintOptions);
    $("member-source-rail").addEventListener("keydown", event => {
      const tabs = Array.from($("member-source-rail").children).filter(node => node.dataset.source !== undefined);
      if (!tabs.length) return;
      const current = tabs.findIndex(node => node.dataset.source === $("member-source").value);
      let next = -1;
      if (event.key === "ArrowDown") next = (current + 1) % tabs.length;
      else if (event.key === "ArrowUp") next = (current - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = tabs.length - 1;
      if (next >= 0) {
        event.preventDefault();
        selectRailSource(tabs[next].dataset.source);
      }
    });
    $("retry-members").addEventListener("click", refresh);
    continuousToggle.addEventListener("change", () => {
      if (continuousToggle.checked) $("setup-advanced").open = true;
    });
    form.addEventListener("invalid", event => {
      if ($("setup-advanced").contains?.(event.target)) {
        $("setup-advanced").open = true;
        const inner = $("create-continuous-options").querySelector("details");
        if (inner) inner.open = true;
      }
    }, true);
    form.addEventListener("keydown", event => {
      if (event.key === "Escape" && !$("member-directory").hidden) {
        event.stopPropagation(); event.preventDefault(); closeDirectory(true);
      }
    });
    document.addEventListener?.("pointerdown", event => {
      if ($("member-directory").hidden) return;
      const target = event.target;
      if ($("member-directory").contains?.(target) || $("member-picker").contains?.(target) ||
          directoryOpener?.contains?.(target)) return;
      closeDirectory(false);
    }, true);
    window.addEventListener("roundtable:models-changed", () => {
      directoryLoaded = false;
      if (!$("table-view").hidden && !form.hidden) refresh();
    });
    window.addEventListener("sci:language", () => {
      paintPresetLabels();
      if (draftKey !== null) { paintOptions(); paintMembers(); }
    });
    return { open, suspend, complete, retire, setBusy, payload, canSubmit, mentionMembers, applyLabPreset,
      materialsChanged() { save(); paintStatus(); },
      resume:() => { if (!directoryLoaded && !loading) refresh(); } };
  }
  window.RoundtableSetup = Object.freeze({mount, effortName});
})();
