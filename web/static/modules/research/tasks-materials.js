import {requestResponse} from "../shared/http.js";
import {SciEvidence} from "../shared/research-evidence.js";
import {SciContextRail} from "../shell/context-rail.js";
import {renderTaskTagChip} from "./dom.js";
import {renderFilePreview, renderProjectFilesList} from "./files.js";

export function createTaskMaterialForms(E, H) {
  const {state, $, el, fragment, enc, request, projectPath, refresh, render, button, link, empty, dialog, toast, statusLabel, bytes} = E;
  const {copy, local, field, input, area, select, split, value, chosen, dialogForm, bindForm, done} = H;

  function reviewedEvidence(entries, owner) {
    if (!entries?.length) return "";
    return el("section", {class: "task-evidence"}, el("h3", {}, "原文证据"), entries.map(e => {
      const href = SciEvidence.href(owner, e);
      const citation = href ? link(SciEvidence.label(e), href, "provenance-link") : "";
      const meeting = e.meetingId ? link("来源会议", "/studio?project=" + enc(e.source?.projectId ?? owner) +
        "&session=" + enc(e.meetingId), "provenance-link") : "";
      return el("div", {class: "provenance-rail"},
        el("blockquote", {}, e.quote), el("div", {class: "actions"}, citation, meeting));
    }));
  }

  function projectSourceExcerpt(owner, kind, id, locator) {
    return request(projectPath("source-excerpts/" + kind + "/" + enc(id), owner) + "?" + SciEvidence.query(locator));
  }

  function sourceExcerptView(excerpt) {
    return el("section", {class: "wiki-occurrence provenance-rail", "aria-label": "引用所在原文"},
      el("p", {class: "form-help"}, "第 ", excerpt.line, " 行 · 第 ", excerpt.column, " 列"),
      el("pre", {}, excerpt.before, el("mark", {}, excerpt.quote), excerpt.after));
  }

  function taskEvidence(t) {
    return reviewedEvidence(t?.evidence, t?.projectId);
  }

  async function openTaskForm(task) {
    if (!state.taskCatalog) {
      const {project, view} = state;
      const catalog = await request("task-tags");
      if (state.project !== project || state.view !== view) return;
      state.taskCatalog = catalog;
    }
    if (task) SciContextRail?.selectObject("task", task.id);
    taskForm(task);
  }

  async function manageTaskTags() {
    const catalog = await request("task-tags");
    if (state.view !== "tasks") return;
    state.taskCatalog = catalog;
    render();
    showTaskTagEditor();
  }

  function showTaskTagEditor(name = "", message = "") {
    const catalog = state.taskCatalog;
    const tag = catalog.tags.find(item => item.name === name);
    const colors = tag ? E.taskTagColors(name, tag.definition) : {color: "#E76F51", textColor: "#1F2937"};
    const choices = catalog.tags.slice().sort((a, b) => a.name.localeCompare(b.name));
    let form;
    dialog(copy("管理任务标签", "Manage Task Tags"),
      dialogForm({class: "task-tag-manager"},
        el("div", {class: "task-tag-layout"},
          el("div", {class: "task-tag-library"},
            el("button", {type: "button", class: "button secondary", "data-new-task-tag": true}, copy("新建标签", "New tag")),
            choices.length ? el("ul", {class: "task-tag-directory"},
                               choices.map(item =>
                                             el("li", {},
                                               el(
                                                 "button", {
                                                   type: "button",
                                                   class: "button secondary",
                                                   "data-task-tag-name": item.name,
                                                   "aria-pressed": String(item.name === name)
                                                 },
                                                 E.taskTagChip(item.name, item.definition))))) :
                             el("p", {class: "form-help"}, copy("还没有任务标签。", "No task tags yet."))),
          el("div", {},
            field(copy("标签名称", "Tag name"),
              input("tagName", name, {required: true, maxlength: 80, readonly: Boolean(tag), autofocus: !tag})),
            el("div", {class: "split"},
              field(copy("背景色", "Background color"), input("color", colors.color, {type: "color"})),
              field(copy("文字色", "Text color"), input("textColor", colors.textColor, {type: "color"}))),
            el("div", {class: "task-tag-preview", "data-task-tag-preview": true}),
            tag?.inUse && tag.definition ?
              el("p", {class: "form-help"},
                copy("删除自定义标签后，已关联的任务仍保留此标签，并恢复默认颜色。",
                  "Tasks keep this tag in its default colors when you delete its custom definition.")) :
              "")), copy("保存标签", "Save tag"), {
        submitValue: "set",
        leading: tag?.definition && el("button", {type: "button", class: "button ghost", "data-delete-task-tag": true},
          copy("删除自定义标签", "Delete custom tag")),
        alternateSubmit: tag?.definition && el("button", {type: "submit", value: "delete", class: "button danger", hidden: true})
      }),
      {wide: true, canDismiss: () => !form?.dataset.pending});
    form = bindForm(async (f, _, submit) => {
      const operation = submit.value === "delete" ? "delete" : "set";
      const tagName = value(f, "tagName");
      const saved = await request("task-tags", {
        method: "PATCH",
        body: {revision: catalog.revision, operation, name: tagName, color: value(f, "color"), textColor: value(f, "textColor")}
      });
      state.taskCatalog = saved;
      const exists = saved.tags.some(item => item.name === tagName);
      if (!exists && state.taskTag === tagName) state.taskTag = "";
      render();
      showTaskTagEditor(exists ? tagName : "", operation === "delete" ?
        copy("已删除自定义标签。", "Custom tag deleted.") : copy("标签已保存。", "Task tag saved."));
    });
    form.querySelector("[data-status]").textContent = message;
    const showPreview = () => {
      const title = value(form, "tagName") || copy("预览", "Preview");
      const previewColors = E.taskTagColors(title, {color: value(form, "color"), textColor: value(form, "textColor")});
      renderTaskTagChip(form.querySelector("[data-task-tag-preview]"), title, previewColors);
    };
    showPreview();
    form.addEventListener("input", showPreview);
    form.addEventListener("click", e => {
      if (form.dataset.pending) return;
      if (e.target.closest("[data-delete-task-tag]")) {
        // Keep Save as the native default form action, including when pressing Enter.
        form.requestSubmit(form.querySelector('button[value="delete"]'));
        return;
      }
      const edit = e.target.closest("[data-task-tag-name], [data-new-task-tag]");
      if (edit) showTaskTagEditor(edit.dataset.taskTagName || "");
    });
    if (tag) form.elements.namedItem("color").focus();
    else form.elements.namedItem("tagName").focus();
  }

  function taskForm(t = null) {
    const pid = state.project?.id;
    const member = t ? t.projectId : pid;
    const members = t?.projectIds || (member ? [member] : []);
    const hiddenMembers = members.filter(id => !state.projects.some(project => project.id === id));
    const paperIds = t?.relatedPaperIds || (t?.paperId ? [t.paperId] : []);
    const multi = (label, name, choices, selected) =>
      el("fieldset", {class: "task-picker"}, el("legend", {}, label),
        el("div", {class: "task-options"},
          choices.map(
            ([id, title]) => el("label", {},
              el("input", {type: "checkbox", "data-checkbox-role": "selection", name, value: id, checked: selected.includes(id)}), " ", title))));
    const papers = state.papers.map(p => [p.id, p.title]);
    const assignedTags = t?.tags || [];
    const definitions = new Map(state.taskCatalog?.tags.map(tag => [tag.name, tag.definition]));
    const tagChoices =
      E.taskTagNames(assignedTags)
        .map(name => el("label", {},
               el("input",
                 {type: "checkbox", "data-checkbox-role": "selection", name: "taskTagNames", value: name, checked: assignedTags.includes(name)}),
               " ", E.taskTagChip(name, definitions.get(name))));
    dialog(t ? "编辑任务" : "添加任务",
      dialogForm({}, [field("任务", input("title", t?.title, {required: true, autofocus: true, maxlength: "240"})),
        el("div", {class: "split"},
          field("类型", select("kind", [["general", "普通任务"], ["reading", "论文阅读"]], t?.kind || "general")),
          field("优先级", select("priority", Object.entries(E.taskPriorityLabels), t?.priority || "medium"))),
        field("状态",
          select("status", ["open", "inProgress", "done", "cancelled"].map(id => [id, statusLabel[id]]),
            t?.status || "open")),
        el("div", {class: "split"}, field("开始日期", input("startDate", t?.startDate, {type: "date"})),
          field("截止日期", input("dueDate", t?.dueDate, {type: "date"}))),
        field("截止时间", input("dueTime", t?.dueTime, {type: "time"})),
        state.projects.length ?
          multi("关联项目（可选）", "projectIds", state.projects.map(p => [p.id, p.name]), members) :
          "",
        papers.length ? multi("关联论文", "relatedPaperIds", papers, paperIds) : "",
        tagChoices.length ? el("fieldset", {class: "task-picker"}, el("legend", {}, copy("任务标签", "Task tags")),
                              el("div", {class: "task-options"}, tagChoices)) :
                            "",
        field(copy("添加标签", "Add tags"),
          input("tags", "", {placeholder: copy("用逗号分隔", "Separate with commas")})),
        field("说明", area("description", t?.description)), taskEvidence(t)],
        "保存任务", {deletion: t ? "task:" + t.id : ""}),
      {wide: true});
    bindForm(async (f, token) => {
      const body = {};
      for (const key of ["title", "kind", "priority", "status", "startDate", "dueDate", "dueTime", "description"]) {
        body[key] = value(f, key);
      }
      const chosenTags = chosen(f, "taskTagNames");
      const tags = [...new Set([...assignedTags.filter(name => chosenTags.includes(name)), ...chosenTags, ...split(value(f, "tags"))])];
      if (!t || tags.length !== assignedTags.length || tags.some((name, index) => name !== assignedTags[index])) {
        body.tags = tags;
      }
      const projects = chosen(f, "projectIds");
      body.projectIds = projects.length ? [...projects, ...hiddenMembers] : [];
      const routeProject = t ? (t.projectId || pid) : (projects.includes(pid) ? pid : projects[0]);
      // Keep links to papers that are absent from the current library snapshot
      // when editing an unrelated field. Send an explicit list if links changed.
      const visiblePaperIDs = paperIds.filter(id => papers.some(([paperID]) => id === paperID));
      const selectedPaperIDs = chosen(f, "relatedPaperIds");
      if (!t || visiblePaperIDs.length !== selectedPaperIDs.length || visiblePaperIDs.some(id => !selectedPaperIDs.includes(id))) {
        body.relatedPaperIds = selectedPaperIDs;
      }
      if (t) body.revision = t.revision;
      const saved = await request(E.taskPath(t?.id, routeProject), {
        method: t ? "PATCH" : "POST",
        body
      });
      done(token);
      await refresh();
      toast(saved?.reminderSyncWarning ? "任务已保存。提醒事项未同步：" + saved.reminderSyncWarning : "任务已保存");
    });
  }

  function materialForm(m = null) {
    const base = projectPath("materials" + (m ? "/" + enc(m.id) : ""));
    dialog(m ? "重命名材料" : "添加项目材料",
      dialogForm({}, m ? field("文件名", input("name", m.name, {required: true, autofocus: true})) :
            field("选择文件", el("input", {type: "file", name: "file", required: true})),
        m ? "保存名称" : "添加文件", {deletion: m ? "material:" + m.id : ""}));
    bindForm(async (f, token) => {
      let body;
      if (m) body = {
        revision: m.revision,
        name: value(f, "name")
      };
      else {
        const file = f.elements.file.files[0];
        if (!file) throw Error("请选择文件");
        body = new FormData();
        body.append("file", file);
      }
      await request(base, {
        method: m ? "PATCH" : "POST",
        body
      });
      done(token);
      await refresh();
      toast("材料已保存");
    });
  }

  async function openMaterialEvidence(id, citation) {
    const owner = state.project?.id;
    const isCurrent = E.currentView();
    if (!owner || !id || !isCurrent()) return;
    const excerpt = await projectSourceExcerpt(owner, "material", id, citation);
    const material = await request(projectPath("materials/" + enc(id), owner));
    if (!isCurrent() || state.project?.id !== owner) return;
    if (excerpt.revision !== material.revision) throw Error("材料已更新，请重新打开引用。");
    return readMaterial(material, excerpt);
  }

  async function readMaterial(m, excerpt = null) {
    const url = "/api/research/" + projectPath("materials/" + enc(m.id) + "/content");
    const img = /^image\/(png|jpeg|webp|gif)$/i.test(m.mediaType || "");
    const pdf = /^application\/pdf(?:;|$)/i.test(m.mediaType || "");
    const isText = /^text\/|json|yaml|xml|javascript/i.test(m.mediaType || "") ||
      /\.(txt|md|csv|py|tex|yml|yaml|json|tsv)$/i.test(m.name);
    dialog(m.name,
      fragment(el("div", {class: "actions"}, button("重命名或删除", "edit-material", {id: m.id}),
                 excerpt ? button("查看完整材料", "read-material", {id: m.id}) : "",
                 el("a", {class: "button secondary", href: url, download: m.name}, "下载文件")),
        el("p", {class: "subheading"}, bytes(m.size), " · ", m.mediaType),
        excerpt ? sourceExcerptView(excerpt) : el("div", {id: "file-display"})),
      {wide: true});
    if (excerpt) return;
    const display = $("file-display");
    if (renderFilePreview(display, {img, pdf, url, name: m.name}))
      return;
    else if (isText) {
      if (m.size > 2 * 1024 * 1024) {
        display.textContent = "文件较大，可下载后查看。";
        return;
      }
      const res = await requestResponse(url);
      if (!res.ok) throw Error("读取材料失败");
      const pre = document.createElement("pre");
      pre.className = "file-text";
      pre.textContent = await res.text();
      if (display.isConnected) display.append(pre);
    } else
      display.textContent = "可下载原文件并在对应应用中查看。";
  }

  async function archivedProjects(trashed = false) {
    const all = await request(trashed ? "projects?trashed=1" : "projects?archived=1");
    const rows = all.map(
      p => el("div", {class: "row"}, el("span", {class: "row-main"}, p.name),
        button(local("projectsRestore", "恢复", "Restore"), "restore-project", {id: p.id + ":" + p.revision}),
        trashed ? "" :
                  button(local("projectTrashAction", "移至回收站", "Move to Trash"), "trash-project",
                    {id: p.id + ":" + p.revision})));
    dialog(trashed ? copy("项目回收站", "Project trash") :
                     local("projectsArchivedTitle", "已归档项目", "Archived Projects"),
      fragment(rows.length ? rows :
                             empty(trashed ? copy("回收站为空", "Project trash is empty") :
                                             copy("暂无已归档项目", "No archived projects")),
        button(trashed ? local("projectsArchivedTitle", "已归档项目", "Archived Projects") :
                         copy("查看回收站", "View trash"),
          trashed ? "archived-projects" : "trashed-projects")));
  }

  function relationForm() {
    const choices = (state.graph.nodes || []).filter(n => n.kind !== "missing").map(n => [n.id, n.label]);
    if (choices.length < 2) {
      dialog("新增知识关系", empty("需要两个项目条目", "请先添加论文、笔记或任务。"));
      return;
    }
    dialog("新增知识关系",
      dialogForm({}, [field("来源条目", select("source", choices, choices[0][0])),
        field("关系",
          select("kind",
            [
              ["related", "相关"], ["supports", "支持"], ["contradicts", "矛盾"], ["extends", "扩展"],
              ["uses", "使用方法"]
            ],
            "related")),
        field("目标条目", select("target", choices, choices[1][0]))], "添加关系"));
    bindForm(async (f, token) => {
      const source = value(f, "source"),
        target = value(f, "target");
      if (source === target) throw Error("请选择两个不同的条目");
      await request(projectPath("graph/relations"), {
        method: "POST",
        body: {source, target, kind: value(f, "kind")}
      });
      done(token);
      await refresh();
      toast("关系已添加");
    });
  }

  function removeRelation(id) {
    const edge = state.graph.edges.find(e => e.id === id);
    if (!edge) return;
    dialog("移除知识关系",
      dialogForm({}, el("p", {}, "移除这条手工添加的关系？两个来源条目会保留。"), "移除关系", {variant: "danger"}));
    bindForm(async (_, token) => {
      await request(projectPath("graph/relations/" + enc(id)) + "?revision=" + enc(edge.revision), {
        method: "DELETE"
      });
      done(token);
      await refresh();
      toast("关系已移除");
    });
  }

  async function browseFiles() {
    const project = state.project, base = projectPath("files");
    const folders = [["", copy("主文件夹", "Primary folder") + " · " + project.path],
      ...(project.additionalFolders || []).map(f => [f.id, f.path])];
    const chooser = select("folder", folders, "", copy("项目文件夹", "Project folder"));
    const results = el("div", {"aria-live": "polite"});
    dialog(copy("项目目录", "Project folders"), fragment(
      folders.length > 1 ? field(copy("项目文件夹", "Project folder"), chooser) : el("p", {class: "form-help"}, project.path),
      results), {wide: true});
    let sequence = 0;
    async function readFolder() {
      const ticket = ++sequence, folder = chooser.value;
      results.textContent = copy("正在读取…", "Loading…");
      try {
        const files = await request(base + (folder ? "?folder=" + enc(folder) : ""));
        if (results.isConnected && sequence === ticket) renderProjectFilesList(results, {folder, files, copy});
      } catch (err) {
        if (results.isConnected && sequence === ticket) results.textContent = err.message;
      }
    }
    chooser.addEventListener("change", readFolder);
    await readFolder();
  }

  async function editFile(path, folder) {
    const base = projectPath("files");
    const query = new URLSearchParams();
    if (folder) query.set("folder", folder);
    const target = base + (folder ? "?" + query : "");
    if (path) query.set("path", path);
    const source = path ? await request(base + "?" + query) : {path: "", text: "", version: "missing"};
    if (base !== projectPath("files")) return;
    dialog(path ? copy("编辑项目文件", "Edit project file") : copy("新建项目文件", "New project file"),
      dialogForm({class: "note-edit"}, [
        field(copy("相对路径", "Relative path"),
          input("path", source.path, path ? {readonly: true} : {required: true, placeholder: "notes.md"})),
        field(copy("文本", "Text"), area("text", source.text))], copy("保存到项目目录", "Save to project folder")),
      {wide: true});
    bindForm(async (f, token) => {
      await request(target, {
        method: "PATCH",
        body: {
          path: value(f, "path"),
          text: f.elements.text.value,
          version: source.version
        }
      });
      done(token);
      toast(copy("项目文件已保存", "Project file saved"));
    });
  }

  return {
    reviewedEvidence,
    projectSourceExcerpt,
    sourceExcerptView,
    openTaskForm,
    manageTaskTags,
    materialForm,
    openMaterialEvidence,
    readMaterial,
    archivedProjects,
    relationForm,
    removeRelation,
    browseFiles,
    editFile,
  };
}
