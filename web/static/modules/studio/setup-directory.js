import { RoundtableIcons } from "../shared/ui-icons.js";
import { groupModels, modelCapabilityBadges, modelSource, sourceTitle } from "../shared/model-catalog.js";
import { SciStationI18n } from "../shared/interface-language.js";

const $ = (id) => document.getElementById(id);
const {text} = SciStationI18n;
export const make = (tag, className, copy) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (copy !== undefined) node.textContent = copy;
  return node;
};

function modelOptionDetails(model) {
  const details = make("span", "model-option-details");
  details.append(make("strong", "", model.label || model.id));
  const badges = modelCapabilityBadges(model);
  if (badges.length) {
    const capabilities = make("span", "model-capabilities");
    capabilities.append(...badges);
    details.append(capabilities);
  }
  return details;
}

export function orderedSources(models) {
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

export function createSetupDirectory({assetFor, quickPick, toggleModel, replaceModel, selectRailSource}) {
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
    const svg = RoundtableIcons.iconNode(iconName) || RoundtableIcons.iconNode("model");
    if (svg) tile.replaceChildren(svg);
    return tile;
  }
  function pickCrossProviderPair(models, modelIndex, defaultModel) {
    if (models.length < 2) return [];
    const first = modelIndex.get(defaultModel) || models[0];
    const firstSrc = modelSource(first);
    const different = models.find(candidate => candidate.id !== first.id && modelSource(candidate) !== firstSrc);
    const second = different || models.find(candidate => candidate.id !== first.id);
    return second ? [first, second] : [];
  }
  function paintQuickPicks({members, models, modelIndex, defaultModel, loading, issue}) {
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
      const pair = pickCrossProviderPair(models, modelIndex, defaultModel);
      if (pair.length === 2) {
        const btn = make("button", "button secondary small quick-pick-chip quick-pick-pair");
        btn.type = "button";
        const plus = RoundtableIcons.iconNode("plus");
        if (plus) btn.append(plus);
        btn.append(make("span", "", text("双模型互评", "2-model pair")));
        btn.title = `${pair[0].label || pair[0].id} + ${pair[1].label || pair[1].id}`;
        btn.addEventListener("click", () => quickPick(pair));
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
        const btn = make("button", "button secondary small quick-pick-chip");
        btn.type = "button";
        btn.title = candidate.id;
        btn.append(modelIcon(modelSource(candidate), candidate), make("span", "", candidate.label || candidate.id));
        btn.addEventListener("click", () => quickPick([candidate]));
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
        const btn = make("button", "button secondary small quick-pick-chip");
        btn.type = "button";
        btn.title = text(`添加 ${candidate.label || candidate.id}`, `Add ${candidate.label || candidate.id}`);
        const plus = RoundtableIcons.iconNode("plus");
        if (plus) btn.append(plus);
        btn.append(modelIcon(modelSource(candidate), candidate), make("span", "", candidate.label || candidate.id));
        btn.addEventListener("click", () => quickPick([candidate]));
        return btn;
      });
      inlineContainer.replaceChildren(...chips);
      inlineContainer.hidden = chips.length === 0;
    } else {
      inlineContainer.hidden = true;
    }
  }
  function paintRail(sources, activeSource) {
    const rail = $("member-source-rail");
    const nodes = [];
    const makeRailButton = (value, labelText, iconContent, index) => {
      const btn = make("button", "icon-button directory-rail-item");
      btn.type = "button";
      btn.id = `member-provider-${index}`;
      btn.dataset.source = value;
      btn.title = labelText;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-label", labelText);
      btn.dataset.enAriaLabel = value ? sourceTitle(value) : "All providers";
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
    const allIcon = RoundtableIcons.iconNode("dashboard");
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
  function paintOptions({members, models, editingMember, loading, issue}) {
    const sources = orderedSources(models);
    const activeSource = $("member-source").value;
    paintRail(sources, activeSource);
    const query = $("member-search").value.trim().toLocaleLowerCase();
    const results = models.filter(model => {
      const src = modelSource(model);
      return (!activeSource || src === activeSource) &&
        (!query || [model.id, model.label, src, sourceTitle(src)].join(" ").toLocaleLowerCase().includes(query));
    });
    const nodes = [];
    for (const [src, items] of groupModels(results)) {
      if (src) nodes.push(make("h3", "directory-group-heading", sourceTitle(src)));
      for (const model of items) {
        if (editingMember) {
          const btn = make("button", "button ghost model-option model-option-single");
          btn.type = "button";
          btn.dataset.modelId = model.id;
          const current = editingMember.model === model.id;
          btn.classList.toggle("is-selected", current);
          btn.setAttribute("aria-pressed", String(current));
          btn.title = model.id;
          btn.append(modelIcon(src, model), modelOptionDetails(model));
          const check = make("span", "model-option-check");
          check.setAttribute("aria-hidden", "true");
          const checkSvg = current ? RoundtableIcons.iconNode("check") : null;
          if (checkSvg) check.append(checkSvg);
          btn.append(check);
          btn.addEventListener("click", () => replaceModel(model));
          nodes.push(btn);
        } else {
          const label = make("label", "model-option");
          const input = make("input"); input.type = "checkbox"; input.value = model.id;
          input.dataset.checkboxRole = "selection";
          input.checked = members.some(member => member.model === model.id);
          label.classList.toggle("is-selected", input.checked);
          input.addEventListener("change", () => {
            label.classList.toggle("is-selected", input.checked);
            toggleModel(model, input.checked);
          });
          const check = make("span", "model-option-check");
          check.setAttribute("aria-hidden", "true");
          const checkSvg = RoundtableIcons.iconNode("check");
          if (checkSvg) check.append(checkSvg);
          label.append(input, modelIcon(src, model), modelOptionDetails(model));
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

  function navigateSourceRail(event) {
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
  }

  return {modelIcon, paintOptions, paintQuickPicks, navigateSourceRail};
}
