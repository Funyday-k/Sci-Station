export function createRemovalForms(E, H, getSelectedWikiNote) {
  const {state, $, el, fragment, enc, request, projectPath, refresh, load, button, dialog, toast} = E;
  const {copy, local, formFooter, bindForm, done} = H;

  function paperRemovalProjects(projects) {
    if (!projects.length) return "";
    const rows = [...projects].sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id)).map(project => {
      const status = project.trashed ? copy("回收站", "In Trash") : project.archived ? copy("已归档", "Archived") : "";
      const membership = project.member ? copy("项目文献关联将移除", "Project membership will be removed") : "";
      const pages = project.wikiPages ? copy(`${project.wikiPages} 个 Wiki 页面`, `${project.wikiPages} Wiki page(s)`) : "";
      const archived = project.archivedWikiPages ? copy(`${project.archivedWikiPages} 个归档 Wiki 页面`, `${project.archivedWikiPages} archived Wiki page(s)`) : "";
      return el("li", {}, el("strong", {}, project.name || project.id), " · ",
        [status, membership, pages, archived].filter(Boolean).join(" · "));
    });
    return el("ul", {}, rows);
  }

  async function confirmPaperRemoval(id, project = "") {
    const owner = state.project?.id;
    const path = "papers/" + enc(id);
    const preview = path + "/removal";
    const title = project ? copy("从当前项目移除", "Remove from Current Project") :
      copy("从共享文献库删除", "Delete from Shared Library");
    dialog(title,
      fragment(
        el("p", {role: "status", "data-paper-removal-loading": true}, copy("正在读取影响…", "Checking impact…")),
        el("div", {class: "form-foot"}, button(local("appCancel", "取消", "Cancel"), "close-dialog"))));
    const loading = $("dialog-content").querySelector("[data-paper-removal-loading]");
    let impact;
    try {
      impact = await request(preview);
    } catch (error) {
      loading.textContent = error.message;
      loading.setAttribute("role", "alert");
      return;
    }
    if (!loading.isConnected || !loading.closest("dialog")?.open || state.project?.id !== owner) return;

    const membership = impact.projects.find(item => item.id === project && item.member);
    if (project && !membership) {
      loading.textContent = copy("当前项目已无此文献的关联。", "This paper is already unlinked from the current project.");
      return;
    }
    let details;
    if (membership) {
      const label = membership.name || membership.id;
      details = fragment(
        el("p", {},
          copy(`从项目「${label}」移除「${impact.title}」？`, `Remove “${impact.title}” from “${label}”?`)),
        el("p", {},
          copy("此项目的核心标记、置顶和阅读安排也会移除。共享文献、附件、其他项目和 Wiki 来源引用均保留。",
            "This project’s core status, pin and reading plan will be removed. The shared paper, attachments, other projects and Wiki source references are retained.")));
    } else {
      const removed = [copy("文献记录", "Paper record"), impact.hasPDF && copy("本地 PDF", "Local PDF"),
        impact.hasMarkdown && copy("已保存的 Markdown 正文及其附件", "Saved Markdown and its attachments"),
        impact.annotations > 0 && copy(`${impact.annotations} 条 PDF 批注`, `${impact.annotations} PDF annotation(s)`)].filter(Boolean);
      const tasks = impact.relatedTasks ?
        el("p", {},
          copy(`${impact.relatedTasks} 项任务保留来源引用。`,
            `${impact.relatedTasks} task(s) will retain their source references.`)) :
        "";
      const wiki = impact.projects.some(item => item.wikiPages || item.archivedWikiPages) ?
        el("p", {},
          copy("相关 Wiki 页面保留正文和原来源引用，仍可编辑。",
            "Linked Wiki pages remain editable and retain their text and original references.")) :
        "";
      details = fragment(
        el("p", {},
          copy(`从共享文献库删除「${impact.title}」？`, `Delete “${impact.title}” from the shared library?`)),
        el("p", {},
          copy(`将永久删除${removed.join("、")}。`, `Permanently removes the following. ${removed.join(", ")}.`)),
        paperRemovalProjects(impact.projects), wiki, tasks,
        el("p", {},
          copy("历史会议和其他记录中指向该论文的链接将无法打开原文。",
            "Links to this paper in past meetings and other records will no longer open the original source.")));
    }
    let form;
    dialog(title,
      el("form", {}, details,
        formFooter(project ? copy("确认移除", "Remove from Project") :
                             copy("确认从文献库删除", "Delete from Shared Library"))),
      {canDismiss: () => !form?.dataset.pending});
    form = bindForm(async (f, token) => {
      if (state.project?.id !== owner) throw Error(copy("项目已切换，请重新打开确认。", "The current project changed. Reopen the confirmation."));
      if (project) {
        await request(path, {method: "PATCH", body: {
          revision: impact.revision,
          project_ids: (impact.projectIds || []).filter(pid => pid !== project),
          core_project_ids: (impact.coreProjectIds || []).filter(pid => pid !== project)
        }});
      } else {
        await request(preview + "?revision=" + enc(impact.revision) + "&confirmation=" + enc(impact.confirmation), {method: "DELETE"});
      }
      delete f.dataset.pending;
      done(token);
      await refresh();
      toast(project ? copy("文献已从当前项目移除", "Paper removed from the current project") :
        copy("文献已从共享文献库删除", "Paper deleted from the shared library"));
    });
  }

  function confirmRemoval(id) {
    const [kind, key] = id.split(":");
    if (kind === "paper") return confirmPaperRemoval(key);
    const selectedWikiNote = getSelectedWikiNote();
    const map = {
      project: ["项目", state.projects],
      note: ["页面", selectedWikiNote?.id === key ? [selectedWikiNote] : state.notes],
      task: ["任务", state.tasks],
      material: ["材料", state.materials]
    };
    if (!map[kind]) return;
    const [label, items] = map[kind], obj = items.find(x => x.id === key);
    if (!obj) return;
    const path = kind === "project" ? "projects/" + enc(key) : kind === "task" ? E.taskPath(key, obj.projectId) : projectPath(({
      note: "notes",
      material: "materials"
    })[kind] + "/" + enc(key), obj.projectId);
    const verb = (kind === "project" || kind === "note") ? "归档" : "删除";
    const sharedTaskNotice = kind === "task" && obj.projectIds?.length > 1 ? "这会从所有关联项目中删除同一条任务。" : "";
    dialog(verb + label,
      el("form", {},
        el("p", {}, "确认", verb, "“", obj.title || obj.name, "”？",
          kind === "project" ? "项目将从工作台隐藏；保留本地文件夹。" :
            kind === "note"  ? "可从已归档页面恢复。" :
                               sharedTaskNotice),
        formFooter("确认" + verb)));
    bindForm(async (_, token) => {
      await request(path + "?revision=" + enc(obj.revision), {
        method: "DELETE"
      });
      done(token);
      if (kind === "project") await load(null, "projects", {historyMode: "replace"});
      else await refresh();
      toast("已" + verb + label);
    });
  }

  return {confirmPaperRemoval, confirmRemoval};
}
