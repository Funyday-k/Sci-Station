import {SciContextRail} from "../shell/context-rail.js";
import {SciWikiEditor} from "./wiki-editor.js";
import {
  appendSnippetOptions,
  renderBacklinks,
  renderNoteConflict,
  renderSnippetConflict,
  renderWikiMetadata,
} from "./wiki.js";

export function createWikiForms(E, H, evidence) {
  const wikiEditor = SciWikiEditor;
  const {state, $, el, fragment, enc, request, projectPath, refresh, button, link, empty, dialog, toast, reader, renderWikiMarkdown} = E;
  const {copy, field, input, area, option, select, split, value, dialogForm, bindForm, done, getFormEpoch} = H;
  const {reviewedEvidence, projectSourceExcerpt, sourceExcerptView} = evidence;

  function wikiPath(n) {
    return [n.namespace, n.title].filter(Boolean).join("/");
  }

  function splitWikiBody(source) {
    const lines = String(source || "").split(/\r\n|\r|\n/);
    if (lines[0]?.replace(/^\uFEFF/, "") === "---") {
      const last = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)[ \t]*$/.test(line));
      if (last > 0) return {frontmatter: lines.slice(1, last).join("\n"), body: lines.slice(last + 1).join("\n")};
    }
    return {frontmatter: "", body: source};
  }

  function wikiPaperStatus(note) {
    if (!note?.paperId) return "";
    if (note.paperStatus) return note.paperStatus;
    const paper = state.papers.find(p => p.id === note.paperId);
    if (!paper) return "missing";
    return paper.project_ids?.includes(note.projectId) ? "available" : "outside_project";
  }

  function wikiPaperSelect(note) {
    const id = note?.paperId || "";
    const status = wikiPaperStatus(note);
    const items = [["", copy("无关联论文", "No linked paper")], ...state.papers.filter(p => p.id !== id || status !== "missing").map(p => [p.id, p.title])];
    if (id && !items.some(([val]) => val === id)) items.push([id, copy("已保留的来源论文", "Retained source paper")]);
    return select("paperId", items, id, "", note?.template === "paper");
  }

  function wikiPaperNotice(note) {
    const status = wikiPaperStatus(note);
    if (status === "missing")
      return el("p", {"data-wiki-paper-status": "missing"},
        el("strong", {},
          copy("共享文献库中已找不到来源论文。", "The source paper is missing from the shared library.")),
        " ",
        copy("Wiki 仍可编辑，原论文 ID 已保留。",
          "This Wiki page remains editable and retains the original paper ID."),
        " ", el("code", {}, note.paperId));
    if (status === "outside_project")
      return el("p", {"data-wiki-paper-status": "outside_project"},
        copy("来源论文仍在共享文献库，当前项目未关联此论文。",
          "The source paper remains in the shared library and is outside this project."));
    return "";
  }

  function wikiFormatTools() {
    return el("div",
      {class: "actions wiki-format-tools", id: "wiki-format-tools", role: "group", "aria-label": "Markdown 格式"},
      Object.entries(wikiEditor.formats).map(([key,
        [label]]) => el("button", {type: "button", class: "button secondary", "data-format": key}, label)),
      el("button", {type: "button", class: "button secondary", id: "wiki-add-frontmatter"}, "添加 YAML 元数据"),
      el("select", {id: "wiki-snippets", "aria-label": "插入 Markdown 片段", disabled: true},
        el("option", {value: ""}, "Markdown 片段")),
      el("span", {id: "wiki-snippet-status", role: "status"}));
  }

  async function bindWikiFormatTools(form) {
    const source = form.elements.body, tools = $("wiki-format-tools"), snippets = $("wiki-snippets"),
      status = $("wiki-snippet-status");
    const apply = result => {
      if (!result) return;
      source.value = result.value;
      source.focus();
      source.setSelectionRange(result.caret, result.caret);
    };
    const addMetadata = $("wiki-add-frontmatter");
    const updateMetadataAction = () => { addMetadata.disabled = source.value.trimStart().startsWith("---"); };
    updateMetadataAction();
    tools.addEventListener("click", event => {
      const key = event.target.dataset.format;
      if (key) apply(wikiEditor.format(source.value, source.selectionStart, source.selectionEnd, key));
      else if (event.target === addMetadata) {
        const title = value(form, "title") || "Untitled";
        const frontmatter = "---\ntitle: " + JSON.stringify(title) + "\ntags: []\n---\n\n";
        apply(wikiEditor.insert(source.value, 0, 0, frontmatter));
        updateMetadataAction();
      }
    });
    let available = [];
    source.addEventListener("input", event => {
      if (!event.isComposing && event.inputType === "insertText" && source.selectionStart === source.selectionEnd) {
        apply(wikiEditor.expand(source.value, source.selectionStart, available));
      }
      updateMetadataAction();
    });
    snippets.onchange = () => {
      const selected = available.find(item => item.trigger === snippets.value);
      if (selected) apply(wikiEditor.insert(source.value, source.selectionStart, source.selectionEnd, selected.body));
      snippets.value = "";
      updateMetadataAction();
    };
    try {
      const settings = await request("wiki/snippets");
      if (!tools.isConnected) return;
      available = settings.snippets || [];
      appendSnippetOptions(snippets, available);
      snippets.disabled = available.length === 0;
      if (settings.parseError) status.textContent = "自定义设置有误，已加载内置片段";
    } catch (err) {
      if (tools.isConnected) status.textContent = "无法加载片段";
    }
  }

  function showNoteConflict(host, latest, useRevision) {
    renderNoteConflict(host, latest, wikiPath(latest), useRevision);
  }

  function noteForm(n = null, moving = false, folder = "") {
    const base = projectPath("notes" + (n ? "/" + enc(n.id) : ""), n?.projectId);
    const namespace = fragment(
      field("目录",
        input("namespace", n?.namespace ?? folder,
          {list: "wiki-folder-suggestions", maxlength: "500", placeholder: "例如：concept 或 methods/statistics"})),
      el("datalist", {id: "wiki-folder-suggestions"}, state.wikiFolders.map(path => el("option", {value: path}))));
    let f, current = n, saved = false, original;
    const snapshot = () => JSON.stringify([...new FormData(f).entries()]);
    const dirty = () => f && !saved && !f.dataset.pending && snapshot() !== original;
    const beforeUnload = event => {
      if (!dirty()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    const command = event => {
      if (event.detail !== "save") return;
      event.preventDefault();
      f.requestSubmit();
    };
    dialog(moving ? "移动 Wiki 页面" :
        n         ? "编辑 Wiki 页面" :
                    "新建 Wiki 页面",
      dialogForm({class: "note-edit"}, [
        el("fieldset", {class: "wiki-fields"},
          moving ?
            fragment(el("p", {class: "form-help"}, wikiPath(n)), namespace) :
            fragment(el("div", {class: "split"},
                       field("标题", input("title", n?.title, {required: true, maxlength: "240", autofocus: true})),
                       namespace),
              el("details", {class: "wiki-page-properties disclosure disclosure--quiet"},
                el("summary", {}, E.local?.("wikiPageProperties", "页面属性", "Page properties") ?? "页面属性"),
                field("别名",
                  area("aliases", n?.aliases?.join("\n"),
                    {"aria-label": "别名", rows: "2", placeholder: "每行一个。可用目录/名称指定完整路径。"})),
                el("div", {class: "split"}, field("关联论文", wikiPaperSelect(n)),
                  field("标签", input("tags", n?.tags?.join(", "), {placeholder: "用逗号分隔"})))),
              wikiPaperNotice(n),
              el("div", {class: "note-tools"}, el("strong", {}, "Markdown 正文"),
                el("button", {type: "button", class: "button ghost small", id: "preview-toggle"}, "预览")),
              wikiFormatTools(), field("内容", area("body", n?.body, {
                "aria-label": "内容",
                id: "note-body",
                placeholder: "支持 Markdown、数学公式和 [[concepts/页面|显示文字]]"
              })),
              el("div", {id: "draft-preview", class: "note-preview", hidden: true}))),
        el("div", {"data-wiki-conflict": true, hidden: true})], moving ? "移动页面" : "保存页面"),
      {
        wide: !moving,
        canDismiss: () => !f?.dataset.pending && (!dirty() || window.confirm("放弃当前尚未保存的 Wiki 草稿？")),
        cleanup: () => {
          window.removeEventListener("beforeunload", beforeUnload);
          window.removeEventListener("scistation:command", command);
        }
      });
    if (!moving) $("preview-toggle").onclick = () => {
      const preview = $("draft-preview"), edit = $("note-body").parentElement;
      const open = preview.hidden;
      preview.hidden = !open;
      edit.hidden = open;
      $("wiki-format-tools").hidden = open;
      $("preview-toggle").textContent = open ? "返回编辑" : "预览";
      if (open) {
        renderWikiMarkdown(preview, splitWikiBody($("note-body").value).body);
      }
    };
    f = bindForm(async (form, token) => {
      const body = {namespace: value(form, "namespace")};
      if (!moving) {
        Object.assign(body, {
          title: value(form, "title"),
          body: form.elements.body.value || (n ? "" : "# " + value(form, "title") + "\n"),
          tags: split(value(form, "tags")),
          aliases: value(form, "aliases").split(/\r?\n/).map(s => s.trim()).filter(Boolean)
        });
        const paperId = value(form, "paperId");
        if (n?.template !== "paper" && paperId !== (n?.paperId || "")) body.paperId = paperId;
      }
      if (current) body.revision = current.revision;
      const controls = form.querySelector("fieldset");
      const conflict = form.querySelector("[data-wiki-conflict]");
      controls.disabled = true;
      conflict.hidden = true;
      try {
        await request(base, {method: current ? "PATCH" : "POST", body});
        saved = true;
      } catch (err) {
        if (err.status === 409 && current) {
          try {
            const latest = await request(base);
            if (latest.revision !== current.revision) {
              showNoteConflict(conflict, latest, () => { current = latest; });
            }
          } catch { /* The save error still explains the conflict. */ }
        }
        throw err;
      } finally {
        controls.disabled = false;
      }
      delete form.dataset.pending;
      done(token);
      await refresh();
      toast(moving ? "页面已移动" : "页面已保存");
    });
    original = snapshot();
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("scistation:command", command);
    if (!moving) bindWikiFormatTools(f);
  }

  function noteOccurrence(n, locator) {
    if (!locator?.line) return "";
    if (locator.revision && locator.revision !== n.revision) {
      return el("p", {class: "form-help", role: "status"}, "页面已在图谱读取后更新。刷新图谱后可重新定位原文。");
    }
    const excerpt = n.body.split(/\r\n|\r|\n/)[locator.line - 1];
    if (excerpt === undefined) return "";
    const glyphs = Array.from(excerpt), start = Math.max(0, locator.column - 1 || 0);
    const count = Array.from(locator.text || "").length;
    const at = glyphs.slice(start, start + count).join("");
    const source = count && at === locator.text ?
      fragment(glyphs.slice(0, start).join(""), el("mark", {}, at), glyphs.slice(start + count).join("")) :
      excerpt;
    return el("section", {class: "wiki-occurrence provenance-rail", "aria-label": "引用所在原文"},
      el("p", {class: "form-help"}, "第 ", locator.line, " 行 · 第 ", start + 1, " 列"), el("pre", {}, source));
  }

  async function showWikiMetadata(path, host) {
    try {
      const entries = await request(path);
      renderWikiMetadata(host, entries);
    } catch (err) {
      if (host.isConnected) host.textContent = err.message;
    }
  }

  let wikiRequest = 0, selectedWikiNote = null;

  async function openWikiNote(id, locator) {
    const owner = state.project?.id;
    const isCurrent = E.currentView();
    if (!owner || !id || !isCurrent()) return;
    const token = ++wikiRequest;
    const base = projectPath("notes/" + enc(id), owner);
    const excerpt = locator?.citation ? await projectSourceExcerpt(owner, "note", id, locator.citation) : null;
    const n = await request(base);
    if (token !== wikiRequest || !isCurrent() || state.project?.id !== owner) return;
    if (excerpt && excerpt.revision !== n.revision) throw Error("Wiki 页面已更新，请重新打开引用。");
    selectedWikiNote = n;
    SciContextRail?.selectObject("note", n.id);
    const {frontmatter, body} = splitWikiBody(n.body);
    const noteURL = E.wikiURL(n.id, owner);
    const paperStatus = wikiPaperStatus(n);
    const paperLink = n.paperId && paperStatus !== "missing" ? link("关联论文",
      reader(n.paperId, paperStatus === "outside_project" ? null : owner), "button", "book") : "";
    dialog(n.title,
      fragment(n.namespace ? el("p", {class: "form-help"}, wikiPath(n)) : "",
        el("div", {class: "actions"},
          button("移动页面", "move-note", {id: n.id}),
          button("归档页面", "confirm-delete", {id: "note:" + n.id, kind: "button secondary"}),
          link("页面链接", noteURL, "button"),
          link("导出 Markdown", "/api/research/" + base + "/markdown", "button", "import"),
          n.sourceMeetingId ?
            link("来源会议", "/studio?project=" + enc(owner) + "&session=" + enc(n.sourceMeetingId), "button",
              "chat") :
            "",
          paperLink),
        wikiPaperNotice(n), excerpt ? sourceExcerptView(excerpt) : noteOccurrence(n, locator),
        frontmatter ? el("details", {class: "wiki-frontmatter disclosure disclosure--quiet"},
                        el("summary", {}, copy("Markdown 元数据", "Markdown metadata")),
                        el("div", {id: "wiki-metadata", "aria-live": "polite"}),
                        el("details", {class: "disclosure disclosure--quiet"},
                          el("summary", {}, copy("原始 YAML", "Raw YAML")), el("pre", {}, frontmatter))) :
                      "",
        el("article", {class: "note-preview", id: "note-preview"}),
        el("p", {class: "form-help", id: "wiki-link-status", role: "status"}), reviewedEvidence(n.evidence, owner),
        el("div", {id: "backlinks"})),
      {wide: true, trailing: [
        button(copy("关闭", "Close"), "close-dialog"),
        button("编辑页面", "edit-note", {id: n.id, kind: "button primary", glyph: "file"})
      ]});
    const preview = $("note-preview"), backlinks = $("backlinks"), status = $("wiki-link-status");
    renderWikiMarkdown(preview, body);
    const revision = "?revision=" + enc(n.revision);
    if (frontmatter) showWikiMetadata(base + "/frontmatter" + revision, $("wiki-metadata"));
    const [links, refs] = await Promise.allSettled([
      request(base + "/links" + revision), request(base + "/backlinks" + revision)
    ]);
    if (token !== wikiRequest || state.project?.id !== owner || !preview.isConnected) return;
    if (links.status === "fulfilled") {
      renderWikiMarkdown(preview, body, links.value);
    } else status.textContent = "页面链接读取失败：" + links.reason.message;
    if (refs.status === "fulfilled") {
      if (refs.value?.length) renderBacklinks(backlinks, refs.value, wikiPath);
    } else backlinks.textContent = "反向链接读取失败：" + refs.reason.message;
  }

  async function archivedNotes() {
    const owner = state.project.id;
    const notes = await request(projectPath("notes", owner) + "?archived=1");
    if (state.project?.id !== owner) return;
    dialog("已归档 Wiki 页面",
      notes.length ?
        notes.map(
          n => el("div", {class: "row"}, el("span", {class: "row-main"}, wikiPath(n)),
            link("导出 Markdown",
              "/api/research/" + projectPath("notes/" + enc(n.id) + "/markdown", owner) + "?archived=1", "button"),
            button("恢复", "restore-note", {id: n.id + ":" + n.revision}))) :
        empty("暂无已归档页面"));
  }

  function wikiFolderForm() {
    const owner = state.project.id;
    dialog("新建 Wiki 目录",
      dialogForm({}, field("目录路径",
          input("path", "",
            {required: true, autofocus: true, maxlength: "500", placeholder: "例如：methods/statistics"})),
        "创建目录"));
    bindForm(async (f, token) => {
      await request(projectPath("wiki/folders", owner), {
        method: "POST", body: {path: value(f, "path")}
      });
      done(token);
      await refresh();
      toast("Wiki 目录已创建");
    });
  }

  function readWikiFolder(path) {
    const records = state.notes.filter(n => n.namespace?.toLowerCase() === path.toLowerCase());
    const children = state.wikiFolders.filter(folder => folder.toLowerCase().startsWith(path.toLowerCase() + "/") &&
      !folder.slice(path.length + 1).includes("/"));
    dialog(path,
      fragment(el("div", {class: "actions"}, button("在此目录新建页面", "new-note", {id: path, glyph: "plus"})),
        children.length ? fragment(el("div", {class: "subheading"}, "子目录"),
                            el("div", {class: "list"},
                              children.map(folder => button(folder, "read-wiki-folder",
                                             {id: folder, kind: "menu-item search-result", glyph: "folder"})))) :
                          "",
        records.length ?
          fragment(el("div", {class: "subheading"}, "页面"),
            el("div", {class: "list"},
              records.map(n => button(n.title, "read-note", {id: n.id, kind: "menu-item search-result", glyph: "file"})))) :
          empty("此目录没有页面")));
  }

  function paperWikiForm(selected = "") {
    const owner = state.project.id, papers = state.papers;
    if (!papers.length) {
      dialog("从论文创建 Wiki 页面", empty("请选择要关联的论文", "先将论文加入共享文献库。", button("导入论文", "new-paper")));
      return;
    }
    let form;
    dialog("从论文创建 Wiki 页面",
      dialogForm({}, field("论文",
          el("select", {name: "sourcePaper", "aria-label": "论文", required: true},
            el("option", {value: ""}, "选择论文"), papers.map(p => option(p.id, p.title, selected)))),
        "创建论文页面"),
      {canDismiss: () => !form?.dataset.pending});
    form = bindForm(async (f, token) => {
      const p = papers.find(p => p.id === value(f, "sourcePaper"));
      if (!p) throw Error("请选择要关联的论文");
      const n = await request(projectPath("notes/paper-template", owner), {
        method: "POST", body: {paperId: p.id, revision: p.revision}
      });
      await refresh();
      if (token === getFormEpoch() && state.project?.id === owner && f.isConnected) await openWikiNote(n.id);
      toast("论文页面已创建");
    });
  }

  async function wikiSnippetSettings() {
    const endpoint = "wiki/snippets";
    const initial = await request(endpoint);
    let f, current = initial, saved = false;
    const dirty = () => f && !saved && f.elements.snippetYAML.value !== initial.content;
    const beforeUnload = event => {
      if (dirty()) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    const command = event => {
      if (event.detail !== "save") return;
      event.preventDefault();
      f.requestSubmit();
    };
    dialog("Markdown 片段",
      dialogForm({class: "note-edit"}, [
        el("p", {class: "form-help"}, "片段在此科研工作区的项目中通用。YAML 条目包含 trigger、title 和 body。"),
        initial.parseError ? el("p", {role: "alert", class: "error"}, initial.parseError) : "",
        field("片段 YAML", area("snippetYAML", initial.content, {"aria-label": "片段 YAML", spellcheck: "false"})),
        el("div", {"data-wiki-conflict": true, hidden: true})], "保存片段"),
      {
        wide: true,
        canDismiss: () => !f?.dataset.pending && (!dirty() || window.confirm("放弃尚未保存的 Markdown 片段更改？")),
        cleanup: () => {
          window.removeEventListener("beforeunload", beforeUnload);
          window.removeEventListener("scistation:command", command);
        }
      });
    f = bindForm(async (form, token) => {
      const conflict = form.querySelector("[data-wiki-conflict]");
      const source = form.elements.snippetYAML;
      conflict.hidden = true;
      source.readOnly = true;
      try {
        await request(endpoint, {
          method: "PUT", body: {content: source.value, revision: current.revision}
        });
        saved = true;
      } catch (err) {
        if (err.status === 409) {
          try {
            const latest = await request(endpoint);
            renderSnippetConflict(conflict, latest.content, () => {
              current = latest;
            });
          } catch { /* Preserve the draft even if the newer snippet file cannot be loaded. */ }
        }
        throw err;
      } finally {
        source.readOnly = false;
      }
      delete form.dataset.pending;
      done(token);
      toast("Markdown 片段已保存");
    });
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("scistation:command", command);
  }

  return {
    noteForm,
    openWikiNote,
    archivedNotes,
    wikiFolderForm,
    readWikiFolder,
    paperWikiForm,
    wikiSnippetSettings,
    getSelectedWikiNote: () => selectedWikiNote,
  };
}
