import {requestResponse} from "../shared/http.js";
import {SciStationCitations} from "../shared/citation-panel.js";
const organizationPath = "papers/organization";
const bibtexPath = "papers/bibtex";
const lines = text => String(text || "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const hexColor = /^#[0-9a-f]{6}$/i;
const columns = {
  title: "题名", authors: "作者", year: "年份", tags: "标签", projects: "项目", collection: "集合",
  coreProjects: "核心项目", publication: "出版物", itemType: "类型", doi: "DOI", arxiv: "arXiv",
  wiki: "Wiki", status: "阅读状态", priority: "优先级", rating: "评分", updated: "更新时间"
};
const defaultColumns = ["title", "authors", "year", "tags", "projects", "collection"];
const sortable = new Set(["title", "authors", "year", "status", "priority", "rating", "updated"]);
const statusOrder = {unread: 1, reading: 2, read: 3};
const stringMetadata = [
  ["publication_title", "期刊或会议论文集"], ["publisher", "出版者"], ["volume", "卷"],
  ["issue", "期"], ["pages", "页码"], ["item_type", "文献类型"]
];
const collectionActions = {
  "create-library-collection": "create_collection",
  "rename-library-collection": "rename_collection",
  "delete-library-collection": "delete_collection"
};
const paperCommands = new Set(["reader", "externalPDF", "preview", "reveal", "copyCitation", "copyBibtex", "bibtex", "deletePaper", "inspector"]);

export function mountLibrary(E) {
  const {state, el, fragment, enc, request, button, dialog, render, refresh, toast} = E;
  const {field, input, area, select, bindForm, dialogForm, done, value} = E.libraryForm;
  const text = (zh, en) => E.text?.(zh, en) ?? zh;
  const local = (key, zh, en) => E.local?.(key, zh, en) ?? text(zh, en);
  const selected = new Set();
  let visiblePapers = [];
  let selectedProject = "";
  const libraryPreferences = () => state.organization.library || {visible_columns: defaultColumns};

  function collectionPath(id) {
    const names = [];
    while (id && Object.hasOwn(state.organization.collections, id)) {
      const collection = state.organization.collections[id];
      names.unshift(collection.name);
      id = collection.parent_id;
    }
    return names.join(" / ");
  }

  function collectionOptions() {
    return Object.keys(state.organization.collections).map(id => [id, collectionPath(id)])
      .sort((a, b) => a[1].localeCompare(b[1]));
  }

  function collectionField(paper) {
    const initial = paper ? paper.collection_id || "" :
      state.libraryCollection === "unfiled" ? "" : state.libraryCollection || libraryPreferences().default_collection || "";
    return field(text("文献集合", "Collection"), select("collection_id", [["", text("未归类", "Unfiled")], ...collectionOptions()], initial));
  }

  function metadataFields(paper) {
    const controls = stringMetadata.map(([key, title]) => field(title, input(key, paper[key],
      key === "item_type" ? {placeholder: "例如 journal-article、conference-paper 或 thesis"} : {})));
    return el("details", {}, el("summary", {}, "出版信息与来源 BibTeX"), el("div", {class: "split"}, controls),
      field("分类（每行一个）", area("categories", paper.categories?.join("\n"))),
      field("来源 BibTeX", area("bibtex", paper.bibtex, {spellcheck: "false"})));
  }

  function metadataPayload(form) {
    return Object.assign(Object.fromEntries(stringMetadata.map(([key]) => [key, value(form, key)])), {
      categories: lines(value(form, "categories")),
      bibtex: form.elements.namedItem("bibtex").value
    });
  }

  function changedFields(original, latest, body) {
    const canonical = val => Array.isArray(val) && val.length === 0 ? null : (val ?? null);
    const differs = (a, b) => JSON.stringify(canonical(a)) !== JSON.stringify(canonical(b));
    return Object.keys(body).some(key => {
      if (key === "revision") return false;
      if (key === "project_links") return Object.entries(body[key]).some(([id, fields]) =>
        Object.keys(fields).some(f => differs(original[key]?.[id]?.[f], latest[key]?.[id]?.[f])) ||
        original.project_ids?.includes(id) !== latest.project_ids?.includes(id));
      return differs(original[key], latest[key]);
    });
  }

  async function saveMetadata(path, original, body) {
    const patch = data => request(path, {method: "PATCH", body: data});
    try {
      return await patch(body);
    } catch (error) {
      if (error.status !== 409) throw error;
      const latest = await request(path);
      if (changedFields(original, latest, body)) {
        throw Error("同一字段已在其他位置修改。此处的草稿仍保留，请先核对最新记录。");
      }
      return patch({...body, revision: latest.revision});
    }
  }

  function filterPapers(papers, projectID) {
    if (projectID !== selectedProject) {
      selected.clear();
      selectedProject = projectID;
    }
    const query = state.query.trim().toLowerCase();
    const collection = state.libraryCollection;
    const tag = state.libraryTag;
    visiblePapers = papers.filter(p => {
      if (tag && !p.tags?.includes(tag)) return false;
      if (collection === "unfiled" && p.collection_id) return false;
      if (collection && collection !== "unfiled") {
        let ancestor = p.collection_id;
        while (ancestor && ancestor !== collection) {
          ancestor = state.organization.collections[ancestor]?.parent_id;
        }
        if (ancestor !== collection) return false;
      }
      const scope = p.project_links?.[projectID];
      return [p.title, (p.authors || []).join(" "), p.year || 0, p.doi, p.arxiv, p.inspire_id, p.url, p.citekey,
        (p.tags || []).join(" "), p.publication_title, p.abstract, scope?.folder_path, (scope?.use_for || []).join(" ")]
        .join(" ").toLowerCase().includes(query);
    });
    return visiblePapers;
  }

  function renderFilters(papers) {
    const collections = [["", text("全部集合", "All collections")], ["unfiled", text("未归类", "Unfiled")], ...collectionOptions()];
    const tags = [...new Set([state.libraryTag, ...papers.flatMap(p => p.tags || []), ...Object.keys(state.organization.tags)])]
      .filter(Boolean).sort((a, b) => a.localeCompare(b));
    return el("div", {class: "library-filters"},
      field(text("集合", "Collection"), select("library-collection", collections, state.libraryCollection, text("集合", "Collection"))),
      field(text("标签", "Tag"), select("library-tag", [["", text("全部标签", "All tags")], ...tags.map(tag => [tag, tag])],
        state.libraryTag, text("标签", "Tag"))));
  }

  function paperTags(paper) {
    if (!paper.tags?.length) return null;
    const chips = paper.tags.slice(0, 3).map(name => {
      const {color, text_color: textColor} = Object.hasOwn(state.organization.tags, name) ? state.organization.tags[name] : {};
      const chip = el("button", {class: "button ghost small tag paper-tag", type: "button", "data-action": "filter-paper-tag",
        "data-id": name, title: name}, name);
      if (hexColor.test(color)) {
        const [r, g, b] = color.slice(1).match(/../g).map(pair => {
          const c = parseInt(pair, 16) / 255;
          return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
        });
        const foreground = hexColor.test(textColor) ? textColor : r * .2126 + g * .7152 + b * .0722 > .179 ? "#000000" : "#ffffff";
        chip.style.backgroundColor = color;
        chip.style.color = foreground;
      }
      return chip;
    });
    if (paper.tags.length > 3) chips.push(el("span", {class: "tag"}, "+" + (paper.tags.length - 3)));
    return el("div", {class: "paper-tags"}, chips);
  }

  function selectionCheckbox(paper) {
    return el("input", {type: "checkbox", "data-checkbox-role": "selection", "data-library-selection": paper.id,
      "aria-label": text("选择文献 ", "Select paper ") + paper.title, checked: selected.has(paper.id)});
  }

  const selection = papers => papers.filter(paper => selected.has(paper.id));
  const clearSelection = () => selected.clear();
  function exportButton(papers) {
    const count = selection(papers).length;
    return fragment(count > 0 && button(text(`批量编辑（${count} 篇）`, `Edit ${count} selected`), "edit-library-selection"),
      button(count ? local("menuExportBibTeXForSelection", "导出所选 BibTeX", "Export BibTeX for Selection") :
        local("menuExportBibTeX", "导出 BibTeX", "Export BibTeX"), "export-library-bibtex"));
  }

  function renderSelectionActions(papers) {
    const active = selection(papers);
    if (active.length !== 1 || !active[0].has_pdf) return null;
    const paper = active[0];
    return el("div", {class: "paper-selection-actions"}, el("span", {}, paper.title),
      E.link(text("PDF 转换", "PDF conversion"), E.toolsPage("convert", paper.id)));
  }

  const projectNames = ids => (ids || []).map(id => state.projects.find(project => project.id === id)?.name).filter(Boolean).join("、");
  function tableValue(paper, column) {
    switch (column) {
      case "title": return paper.title;
      case "authors": return (paper.authors || []).join("、");
      case "year": return paper.year || null;
      case "tags": return (paper.tags || []).join("、");
      case "projects": return projectNames(paper.project_ids);
      case "coreProjects": return projectNames(paper.core_project_ids);
      case "collection": return collectionPath(paper.collection_id);
      case "publication": return paper.publication_title;
      case "itemType": return paper.item_type;
      case "doi": return paper.doi;
      case "arxiv": return paper.arxiv;
      case "wiki": {
        const linked = state.project ? (state.notes || []).some(note => note.paperId === paper.id) :
          state.paperWikiStatus?.[paper.id];
        return linked ? "已关联" : "未关联";
      }
      case "status": return E.statusLabel[paper.status];
      case "priority": return paper.priority || null;
      case "rating": return paper.rating || null;
      case "updated": return paper.updated_at?.slice(0, 10);
    }
  }

  function comparePapers(a, b, projectID, column) {
    if (projectID) {
      const first = a.project_links?.[projectID], second = b.project_links?.[projectID];
      const pin = Number(Boolean(second?.is_pinned)) - Number(Boolean(first?.is_pinned));
      if (pin) return pin;
      const order = (first?.sort_order ?? Infinity) - (second?.sort_order ?? Infinity);
      if (order) return order;
    }
    const x = column === "updated" ? a.updated_at : column === "status" ? statusOrder[a.status] : tableValue(a, column);
    const y = column === "updated" ? b.updated_at : column === "status" ? statusOrder[b.status] : tableValue(b, column);
    if (!x || !y) return Number(!x) - Number(!y);
    const cmp = typeof x === "number" ? x - y : String(x).localeCompare(String(y), undefined, {numeric: true});
    return libraryPreferences().sort_descending ? -cmp : cmp;
  }

  function renderPaperTable(papers, projectID) {
    const {visible_columns: shown, sort_column: column, sort_descending: descending} = libraryPreferences();
    const rows = column ? [...papers].sort((a, b) => comparePapers(a, b, projectID, column)) : papers;
    const headings = shown.map(key => el("th", {scope: "col",
      "aria-sort": column === key ? (descending ? "descending" : "ascending") : null},
      sortable.has(key) ? button(columns[key], "sort-library-column", {id: key, kind: "button ghost small"}) : columns[key]));
    const contents = rows.map(paper => {
      const cells = shown.map(key => {
        if (key === "tags") return el("td", {}, paperTags(paper) || "—");
        if (key === "title") {
          const marks = [
            paper.core_project_ids?.includes(projectID) && text("核心文献", "Core paper"),
            paper.project_links?.[projectID]?.is_pinned && text("已置顶", "Pinned")
          ].filter(Boolean).map(mark => el("span", {}, mark));
          return el("th", {scope: "row"}, E.link(paper.title, E.reader(paper.id), "library-paper-title"),
            marks.length > 0 && el("div", {class: "library-paper-marks"}, marks));
        }
        return el("td", {}, tableValue(paper, key) || "—");
      });
      const actions = el("div", {class: "library-table-actions"},
        !shown.includes("title") && E.link("阅读", E.reader(paper.id), "bare"),
        button(text("引文", "Citation"), "show-citation", {id: paper.id, kind: "btn-icon", glyph: "copy", iconOnly: true, title: text("引文", "Citation") + " · " + paper.title}),
        button(text("编辑", "Edit"), "edit-paper", {id: paper.id, kind: "btn-icon", glyph: "sliders", iconOnly: true, title: text("编辑", "Edit") + " · " + paper.title}),
        E.detailButton("paper", paper),
        projectID && button("论文 Wiki", "open-paper-wiki", {id: paper.id, kind: "button ghost small"}));
      return el("tr", {}, el("td", {}, selectionCheckbox(paper)), cells, el("td", {}, actions));
    });
    return el("div", {class: "library-table-scroll", tabindex: 0, role: "region", "aria-label": "文献表格滚动区域"},
      el("table", {class: "library-table", "aria-label": "文献表格"},
        el("thead", {}, el("tr", {}, el("th", {scope: "col"}, "选择"), headings, el("th", {scope: "col"}, "操作"))),
        el("tbody", {}, contents)));
  }

  async function saveLibraryPreferences(library, revision = state.organization.revision) {
    state.organization = await request(organizationPath, {method: "PATCH", body: {
      revision, operation: "set_library_preferences", library
    }});
  }

  function libraryPreferencesForm({columnsOnly = false} = {}) {
    const revision = state.organization.revision;
    const saved = libraryPreferences();
    const ordered = [...new Set([...saved.visible_columns, ...Object.keys(columns)])];
    const defaultCollection = columnsOnly ? "" : field("默认导入集合", select("default_collection",
      [["", "未归类"], ...collectionOptions()], saved.default_collection || ""));
    const bibliography = !columnsOnly && fragment(
      el("p", {class: "form-help"}, "工作区书目保存于 ", el("code", {}, "research/library/refs/library.bib"), "。"),
      el("a", {class: "button ghost small", href: "/api/research/papers/bibliography", download: "library.bib"}, "下载工作区书目"));
    const items = ordered.map(key => el("li", {"data-column": key},
      el("label", {}, el("input", {type: "checkbox", role: "switch", value: key, checked: saved.visible_columns.includes(key)}), " ", columns[key]),
      el("div", {},
        el("button", {type: "button", class: "button ghost small", "data-move": "-1", "aria-label": "上移" + columns[key]}, "↑"),
        el("button", {type: "button", class: "button ghost small", "data-move": "1", "aria-label": "下移" + columns[key]}, "↓"))));
    dialog(columnsOnly ? local("toolbarLibraryColumns", "表格列", "Table columns") : "文献库设置",
      dialogForm({}, [defaultCollection, el("fieldset", {}, el("legend", {}, "显示列与顺序"),
        el("ol", {"data-library-columns": "", class: "library-columns"}, items),
        el("button", {type: "button", class: "button secondary", "data-reset-columns": ""}, "恢复默认列")),
      bibliography], "保存设置"), {wide: true});
    const form = bindForm(async (f, token) => {
      const visible = [...f.querySelectorAll("[data-column] input:checked")].map(elInput => elInput.value);
      if (!visible.length) throw Error("请至少保留一个文献列");
      const next = {
        visible_columns: visible,
        default_collection: columnsOnly ? saved.default_collection || "" : value(f, "default_collection")
      };
      if (visible.includes(saved.sort_column)) {
        next.sort_column = saved.sort_column;
        next.sort_descending = Boolean(saved.sort_descending);
      }
      await saveLibraryPreferences(next, revision);
      done(token);
      await refresh();
      toast("已保存文献库设置");
    });
    const list = form.querySelector("[data-library-columns]");
    list.addEventListener("click", event => {
      const control = event.target.closest("[data-move]");
      if (!control) return;
      const row = control.closest("[data-column]");
      if (control.dataset.move === "-1" && row.previousElementSibling) list.insertBefore(row, row.previousElementSibling);
      if (control.dataset.move === "1" && row.nextElementSibling) list.insertBefore(row.nextElementSibling, row);
      control.focus();
    });
    form.querySelector("[data-reset-columns]").addEventListener("click", () => {
      for (const key of [...new Set([...defaultColumns, ...Object.keys(columns)])]) {
        const row = list.querySelector('[data-column="' + key + '"]');
        row.querySelector("input").checked = defaultColumns.includes(key);
        list.append(row);
      }
    });
  }

  function bulkPatch(paper, changes) {
    const patch = {};
    for (const key of ["collection_id", "status", "rating", "priority"]) {
      if (Object.hasOwn(changes, key) && changes[key] !== (paper[key] ?? "")) patch[key] = changes[key];
    }
    if (changes.addTags.length || changes.removeTags.length) {
      const original = paper.tags || [];
      const tags = [...new Set([...original, ...changes.addTags])].filter(tag => !changes.removeTags.includes(tag));
      if (tags.length !== original.length || tags.some((tag, index) => tag !== original[index])) patch.tags = tags;
    }
    return patch;
  }

  function bulkEditForm() {
    const papers = selection(visiblePapers);
    if (!papers.length) return;
    const keep = ["keep", "保留当前"];
    const ratingAttrs = {type: "number", min: 0, max: 5, placeholder: "留空则保留"};
    const fields = el("fieldset", {"data-bulk-fields": ""},
      field("移动到集合", select("collection_id", [keep, ["", text("未归类", "Unfiled")], ...collectionOptions()], "keep")),
      field("阅读状态", select("status", [keep, ...Object.entries(E.statusLabel).filter(([key]) =>
        ["unread", "reading", "read"].includes(key))], "keep")),
      el("div", {class: "split"}, field("评分（0–5）", input("rating", "", ratingAttrs)),
        field("优先级（0–5）", input("priority", "", ratingAttrs))),
      el("div", {class: "split"}, field("添加标签（每行一个）", area("addTags")), field("移除标签（每行一个）", area("removeTags"))));
    dialog("批量编辑 " + papers.length + " 篇文献",
      dialogForm({}, [fields, el("ul", {"data-bulk-results": "", "aria-live": "polite"})], "应用更改"), {wide: true});
    const completed = new Set();
    const outcomes = new Map();
    let changes;
    bindForm(async (form, token) => {
      if (!changes) {
        const addTags = lines(value(form, "addTags")), removeTags = lines(value(form, "removeTags"));
        if (addTags.some(tag => removeTags.includes(tag))) throw Error("同一标签不能同时添加和移除");
        changes = {addTags, removeTags};
        for (const key of ["collection_id", "status"]) {
          const next = value(form, key);
          if (next !== "keep") changes[key] = next;
        }
        for (const key of ["rating", "priority"]) {
          const next = value(form, key);
          if (next !== "") changes[key] = Number(next);
        }
        form.querySelector("[data-bulk-fields]").disabled = true;
      }
      const results = form.querySelector("[data-bulk-results]");
      for (const paper of papers) {
        if (completed.has(paper.id)) continue;
        if (!form.closest("dialog")?.open) break;
        const patch = bulkPatch(paper, changes);
        try {
          if (Object.keys(patch).length) {
            await saveMetadata("papers/" + enc(paper.id), paper, {...patch, revision: paper.revision});
          }
          completed.add(paper.id);
          outcomes.set(paper.id, Object.keys(patch).length ? "已更新" : "无需更改");
        } catch (error) {
          outcomes.set(paper.id, error.message);
        }
        results.replaceChildren(...papers.map(item => {
          const li = document.createElement("li");
          li.textContent = item.title + " · " + (outcomes.get(item.id) || "等待处理");
          return li;
        }));
      }
      await refresh();
      if (completed.size === papers.length) {
        done(token);
        toast("已处理 " + completed.size + " 篇文献");
      } else {
        form.querySelector("[data-status]").textContent = "已处理 " + completed.size + " / " + papers.length;
        form.querySelector("[type=submit]").textContent = "重试未完成的文献";
      }
    });
  }

  function exportQuery(ids = [], filter = false) {
    const q = new URLSearchParams();
    if (state.project) q.set("project", state.project.id);
    if (filter && state.query) q.set("q", state.query);
    if (filter && state.libraryTag) q.set("tag", state.libraryTag);
    if (filter && state.libraryCollection) q.set("collection", state.libraryCollection);
    for (const id of ids) q.append("paper", id);
    return "?" + q;
  }

  async function exportBibtex(ids, filtered) {
    const query = exportQuery(ids, filtered);
    const result = await request(bibtexPath + "/save" + query, {method: "POST", body: {}});
    if (result.saved) toast("已保存 BibTeX");
    if (result.browser_download) {
      const element = document.createElement("a");
      element.href = "/api/research/" + bibtexPath + query;
      element.download = "references.bib";
      document.body.append(element);
      element.click();
      element.remove();
    }
  }

  function citationLine(paper) {
    const authors = paper.authors?.length ? paper.authors.join(", ") : "Unknown";
    const venue = paper.publication_title?.trim();
    return authors + " (" + (paper.year || "n.d.") + "). " + paper.title + "." + (venue ? " " + venue + "." : "");
  }

  async function copyText(val) {
    if (window.ClipboardItem && navigator.clipboard?.write) {
      const content = Promise.resolve(val).then(v => new Blob([v], {type: "text/plain"}));
      await navigator.clipboard.write([new ClipboardItem({"text/plain": content})]);
    } else {
      await navigator.clipboard.writeText(await val);
    }
    toast("已复制");
  }

  async function bibtexText(ids) {
    const response = await requestResponse("/api/research/" + bibtexPath + exportQuery(ids, false));
    if (!response.ok) throw Error("无法读取 BibTeX");
    return response.text();
  }

  async function paperCommand(command) {
    if (state.loading || state.loadError) return;
    const editing = document.querySelector("dialog[open] [data-library-paper]")?.dataset.libraryPaper;
    const active = editing ? state.papers.filter(p => p.id === editing) : state.view === "papers" ? selection(visiblePapers) : [];
    if (!active.length) throw Error("请先在文献库中选择文献");
    const ids = active.map(p => p.id);
    if (command === "copyCitation") return copyText(active.map(citationLine).join("\n"));
    if (command === "copyBibtex") return copyText(bibtexText(ids));
    if (command === "bibtex") return exportBibtex(ids, false);
    if (command === "preview") {
      const paper = active.find(item => item.has_pdf);
      if (!paper) throw Error(text("所选文献没有本地 PDF", "The selected papers have no local PDF."));
      return request("papers/" + enc(paper.id) + "/native-file", {method: "POST", body: {action: "open"}});
    }
    if (active.length !== 1) throw Error("此操作只能用于一篇文献");
    const paper = active[0];
    if (command === "inspector") {
      if (!editing) return E.formAction("edit-paper", paper.id);
      return;
    }
    if (command === "reader") {
      if (editing) throw Error("请先保存或关闭当前文献的编辑窗口");
      return location.assign(E.reader(paper.id));
    }
    if (command === "deletePaper") {
      if (editing) throw Error(text("请在当前文献编辑窗口中选择移除方式", "Choose a removal action in the open paper editor."));
      return state.project ? E.formAction("confirm-paper-unlink", paper.id) : E.formAction("confirm-delete", "paper:" + paper.id);
    }
    if (!paper.has_pdf) throw Error("此文献尚无本地 PDF");
    return request("papers/" + enc(paper.id) + "/native-file", {
      method: "POST", body: {action: command === "reveal" ? "reveal" : "open"}
    });
  }

  document.addEventListener("keydown", event => {
    if (state.view !== "papers" || !selected.size || event.key !== " " || event.isComposing ||
        event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (document.querySelector("dialog[open]") || event.target.isContentEditable ||
        event.target.closest?.("input,textarea,select,button,a,summary,[role=button]")) return;
    event.preventDefault();
    paperCommand("preview").catch(error => toast(error.message));
  });

  window.addEventListener("scistation:command", event => {
    if (event.detail === "preview" && state.view !== "papers") return;
    if (!paperCommands.has(event.detail) || event.defaultPrevented || (event.detail === "inspector" && state.view !== "papers")) return;
    event.preventDefault();
    paperCommand(event.detail).catch(error => toast(error.message));
  });

  function manageLibrary() {
    const collections = collectionOptions();
    const tags = Object.keys(state.organization.tags).sort((a, b) => a.localeCompare(b));
    const collectionRows = collections.map(([id, path]) => el("div", {class: "row"},
      el("span", {class: "row-main"}, path), button("重命名", "rename-library-collection", {id, kind: "button ghost small"}),
      button("删除", "delete-library-collection", {id, kind: "button danger small"})));
    const tagRows = tags.map(name => el("div", {class: "row"}, el("span", {class: "row-main"}, name),
      button("颜色", "set-library-tag", {id: name, kind: "button ghost small"}),
      button("移除颜色", "delete-library-tag", {id: name, kind: "button danger small"})));
    dialog("管理集合和标签", el("div", {class: "split"},
      el("section", {}, el("h3", {}, "文献集合"), collectionRows, button("新建集合", "create-library-collection")),
      el("section", {}, el("h3", {}, "标签颜色"), tagRows, button("添加标签颜色", "set-library-tag"))), {
      wide: true,
      leading: button("文献库设置", "library-preferences", {kind: "button ghost"}),
      trailing: button("完成", "close-dialog")
    });
  }

  function organizationForm(title, fields, edit, read, removing) {
    dialog(title, dialogForm({}, fields, "确认", {variant: removing ? "danger" : "primary"}));
    bindForm(async (form, token) => {
      state.organization = await request(organizationPath, {method: "PATCH", body: {...edit, ...read(form)}});
      if (state.libraryCollection !== "unfiled" && !Object.hasOwn(state.organization.collections, state.libraryCollection)) {
        state.libraryCollection = "";
      }
      done(token);
      render();
      toast("文献分类已更新");
    });
  }

  function collectionForm(action, id) {
    const revision = state.organization.revision;
    const operation = collectionActions[action];
    const item = state.organization.collections[id];
    const creating = operation === "create_collection";
    const removing = operation === "delete_collection";
    const fields = removing ? el("p", {}, "删除空集合“", collectionPath(id), "”？") : fragment(
      field("集合名称", input("name", item?.name, {required: true, maxlength: 128, autofocus: true})),
      creating && field("上级集合", select("parent_id", [["", "无"], ...collectionOptions()], state.libraryCollection)));
    organizationForm(creating ? "新建集合" : removing ? "删除集合" : "重命名集合", fields, {
      revision, operation, collection_id: id
    }, form => ({name: value(form, "name"), parent_id: value(form, "parent_id")}), removing);
  }

  function tagForm(action, name) {
    const revision = state.organization.revision;
    const tag = Object.hasOwn(state.organization.tags, name) ? state.organization.tags[name] : undefined;
    const removing = action === "delete-library-tag";
    const fields = removing ? el("p", {}, "移除“", name, "”的颜色定义？文献上的标签会保留。") : fragment(
      field("标签名称", input("name", name, {required: true, maxlength: 128, readonly: Boolean(name), autofocus: !name})),
      field("标签颜色", input("color", tag?.color || "#617faa", {type: "color", required: true})),
      field("文字颜色（可选）", input("text_color", tag?.text_color, {placeholder: "#ffffff", pattern: "#[0-9A-Fa-f]{6}"})));
    organizationForm(removing ? "移除标签颜色" : "设置标签颜色", fields, {
      revision, operation: removing ? "delete_tag" : "set_tag"
    }, form => ({name: form.elements.namedItem("name") ? value(form, "name") : name,
      color: value(form, "color"), text_color: value(form, "text_color")}), removing);
  }

  document.addEventListener("change", ({target}) => {
    if (target.name === "library-collection" || target.name === "library-tag") {
      state[target.name === "library-collection" ? "libraryCollection" : "libraryTag"] = target.value;
      render();
      document.querySelector('select[name="' + target.name + '"]')?.focus();
    } else if (target.dataset.librarySelection) {
      const id = target.dataset.librarySelection;
      if (target.checked) selected.add(id);
      else selected.delete(id);
      render();
      document.querySelector('[data-library-selection="' + id + '"]')?.focus();
    }
  });

  const otherActions = E.formAction;
  E.formAction = async function(action, id, opener) {
    if (action === "manage-library") {
      state.organization = await request(organizationPath);
      return manageLibrary();
    }
    if (action === "library-preferences") return libraryPreferencesForm();
    if (action === "library-columns") return libraryPreferencesForm({columnsOnly: true});
    if (action === "show-citation") return SciStationCitations.open(id, opener);
    if (action === "sort-library-column") {
      const library = libraryPreferences();
      await saveLibraryPreferences({
        ...library, sort_column: id, sort_descending: library.sort_column === id && !library.sort_descending
      });
      return render();
    }
    if (Object.hasOwn(collectionActions, action)) return collectionForm(action, id);
    if (["set-library-tag", "delete-library-tag"].includes(action)) return tagForm(action, id);
    if (action === "filter-paper-tag") {
      state.libraryTag = state.libraryTag === id ? "" : id;
      return render();
    }
    if (action === "export-library-bibtex") return exportBibtex(selection(visiblePapers).map(paper => paper.id), true);
    if (action === "edit-library-selection") return bulkEditForm();
    if (action === "export-paper-bibtex") return exportBibtex([id], false);
    return otherActions(action, id, opener);
  };

  E.library = {visiblePaperIds: () => visiblePapers.map(p => p.id), selectedPapers: () => selection(visiblePapers), lines, collectionPath, collectionField, metadataFields, metadataPayload, saveMetadata,
    filterPapers, renderFilters, paperTags, selectionCheckbox, exportButton, renderSelectionActions, clearSelection, bulkPatch, renderPaperTable};
}
