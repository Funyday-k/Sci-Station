import {SciProjectSidebar} from "../shell/project-sidebar.js";
import {byId, navigation, text, local, names, statusLabel, state, studio, reader, toolsPage, viewURL, fmtDate, localDate, scopedPapers, byRecent, projectBadge} from "./workspace-state.js";
import {el, fragment, button, link, empty, panel, list, heading, moreActions, row, rowAction, detailButton} from "./workspace-ui.js";

function paperRows(papers, projectID = "") {
  return list(papers.map(p => {
    const link = p.project_links?.[projectID];
    const meta = [p.authors?.slice(0, 3).join("、"), p.year || ""];
    if (projectID) {
      if (p.core_project_ids?.includes(projectID)) meta.push(text("核心文献", "Core paper"));
      if (link?.is_pinned) meta.push(text("已置顶", "Pinned"));
    }
    return row("book", p.title, meta.filter(Boolean).join(" · "), el("a", {href: reader(p.id)}),
      statusLabel[p.status] || statusLabel.unread, [
        projectID && button(text("论文 Wiki", "Paper Wiki"), "open-paper-wiki", {id:p.id,kind:"button ghost small"}),
        button(local("settingsEdit", "编辑", "Edit"), "edit-paper", {id:p.id,kind:"button ghost small"})
      ]);
  }));
}

export const taskPriorityLabels = {low: "低", medium: "中", high: "高", urgent: "紧急"};
const taskTagPalette = [
  ["#A7D8F0", "#17465F"], ["#BEE7C8", "#1F5130"], ["#F7C8D0", "#6B2637"], ["#F9D99A", "#62440E"],
  ["#CDBFF5", "#3D2F73"], ["#BFE7E2", "#1E5550"], ["#F4C7A1", "#6A3A14"], ["#D6E3A3", "#48551A"]
];
export const closedTask = t => t.status === "done" || t.status === "cancelled";
function taskDateLabel(t) {
  const range = t.startDate && t.dueDate && t.startDate !== t.dueDate ?
    t.startDate + " 至 " + t.dueDate : t.dueDate || t.startDate;
  return [range, t.dueTime].filter(Boolean).join(" ");
}
export function taskOnDate(t, date) {
  const start = t.startDate || t.dueDate, end = t.dueDate || t.startDate;
  return Boolean(start && date >= start && date <= end);
}
export function taskTagNames(extra = []) {
  const names = [...(state.taskCatalog?.tags.map(tag => tag.name) || []),
    ...state.tasks.flatMap(t => t.tags || []), ...extra];
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

// Keep the historical fallback palette for tags saved as plain task strings.
export function taskTagColors(name, definition) {
  let index = 0;
  for (const scalar of name) index = (index + scalar.codePointAt(0)) % taskTagPalette.length;
  const [background, foreground] = taskTagPalette[index];
  const hex = value => /^#[0-9a-f]{6}$/i.test(value || "");
  return {
    color: hex(definition?.color) ? definition.color : background,
    textColor: hex(definition?.textColor) ? definition.textColor : (definition ? "#1F2937" : foreground)
  };
}

export function taskTagChip(name, definition) {
  const {color, textColor} = taskTagColors(name, definition);
  const chip = el("span", {class: "task-label"}, name);
  chip.style.setProperty("--task-label-bg", color);
  chip.style.setProperty("--task-label-fg", textColor);
  return chip;
}

function taskRows(tasks) {
  const tags = new Map(state.taskCatalog?.tags.map(tag => [tag.name, tag.definition]));
  return list(tasks.map(t => {
    const closed = closedTask(t);
    const projects = (t.projectIds || [t.projectId]).map(id => state.projects.find(p => p.id === id)?.name);
    const facts = [
      !state.project && (projects.filter(Boolean).join("、") || "未分配"),
      taskDateLabel(t),
      taskPriorityLabels[t.priority] && taskPriorityLabels[t.priority] + "优先级",
      t.kind === "reading" && "论文阅读"
    ].filter(Boolean).join(" · ");
    const labels = (t.tags || []).map(name => taskTagChip(name, tags.get(name)));
    return el("div", {class: closed ? "row completed" : "row"},
      el("button", {type: "button", class: closed ? "btn-icon task-check done" : "btn-icon task-check",
        "aria-label": (closed ? text("重新打开：", "Reopen: ") : text("完成：", "Complete: ")) + t.title, "data-action": "toggle-task", "data-id": t.id}, closed && "✓"),
      el("button", {type: "button", class: "button ghost row-main", "data-action": "edit-task", "data-id": t.id},
        el("span", {class: "title"}, t.title), facts && el("span", {class: "row-facts"}, facts),
        t.description && el("span", {class: "meta"}, t.description.slice(0, 140)),
        labels.length > 0 && el("span", {class: "task-labels"}, labels)),
      el("span", {class: "tag status-tag"}, statusLabel[t.status] || "待办"), detailButton("task", t));
  }));
}
export function updateNav() {
  navigation.update();
  SciProjectSidebar?.setProjects(state.projects, state.project?.id, state.modules);
  const title = state.view === "overview" && !state.project ? local("routeHome", "首页", "Home") : names[state.view];
  const crumb = byId("crumb");
  const crumbNodes = [];
  if (state.project) {
    const projectsLink = document.createElement("a");
    projectsLink.href = viewURL("projects", null);
    projectsLink.textContent = names.projects;
    const sep1 = document.createElement("span");
    sep1.textContent = "/";
    const projectLink = document.createElement("a");
    projectLink.href = viewURL("overview");
    projectLink.textContent = state.project.name;
    const sep2 = document.createElement("span");
    sep2.textContent = "/";
    crumbNodes.push(projectsLink, sep1, projectLink, sep2);
  }
  const currentTitle = document.createElement("strong");
  currentTitle.textContent = title;
  crumbNodes.push(currentTitle);
  crumb.replaceChildren(...crumbNodes);
  document.title = title + " · Sci-Station";
}

export function projectDirectory() {
  const create = button(local("toolbarNewProject", "新建项目", "New Project"), "new-project", {kind: "button primary", glyph: "plus"});
  create.id = "btn-projects-new-project";
  const archived = button(local("projectsArchivedTitle", "已归档项目", "Archived Projects"), "archived-projects");
  return el("section", {id: "view-projects", "aria-label": names.projects}, heading(names.projects, "", [archived, create]),
    state.projects.length
      ? el("div", {class: "projects-grid", id: "projects-overview-grid"}, state.projects.map(projectCard))
      : el("p", {class: "empty-row"}, local("sidebarNoProjects", "暂无项目", "No projects")));
}

function projectFolderChip(path, primary) {
  const status = primary ? text("主文件夹", "Primary") : text("附加目录", "Additional");
  const label = path || text("Sci-Station 管理的文件夹", "Sci-Station managed folder");
  return el("li", {class: "project-folder-chip", "data-primary": primary || null},
    el("span", {class: primary ? "badge project-primary-folder" : "badge"}, status),
    el("span", {}, label));
}

function projectCard(project) {
  return el("article", {class: "card card--secondary project-card"},
    el("h2", {}, projectBadge(project),
      el("a", {href: viewURL("overview", project.id), title: project.name}, project.name)),
    project.description && el("p", {class: "project-card-description"}, project.description),
    el("ul", {class: "project-folder-list", "aria-label": text("项目文件夹", "Project folders")},
      projectFolderChip(project.path, true),
      (project.additionalFolders || []).map(({path}) => projectFolderChip(path, false))),
    el("div", {class: "actions"},
      link(text("进入 AI 讨论", "Open AI discussion"), navigation.modeURL("single", project.id),
        "button secondary small project-discuss", "chat")));
}

export const dashboardUI = {
  el, fragment, heading, button, link, panel, paperRows, taskRows, meetingRows, viewURL, studio, fmtDate, row, rowAction, list, empty, reader, toolsPage
};

export function meetingRows(items) {
  return list(items.map(m => row("chat", m.title || m.topic || "未命名圆桌", fmtDate(m.updated_at || m.created_at),
    el("a", {href: studio(m.id)}), m.status === "closed" ? "已结束" : "会议")));
}

function noteRows(notes) {
  return list(notes.map(n => row("file", n.title, [n.namespace, n.tags?.join(" · "), fmtDate(n.updatedAt)].filter(Boolean).join(" · "),
    rowAction("read-note", n.id), "", detailButton("note", n))));
}

export function wikiResults() {
  const query = state.wikiQuery.trim().toLocaleLowerCase();
  const notes = state.notes.filter(note => [note.title, note.namespace, ...(note.aliases || []), ...(note.tags || [])]
    .some(value => value?.toLocaleLowerCase().includes(query)));
  return panel(text("页面", "Pages") + " · " + notes.length, notes.length ? noteRows(notes.sort(byRecent)) :
    query ? empty(text("没有匹配的 Wiki 页面", "No matching wiki pages")) :
      empty(text("暂无 Wiki 页面", "No wiki pages yet"), "使用 Markdown、公式和 [[双链]] 记录研究过程。"));
}

export function wikiPage() {
  const actions = [moreActions([
    button(text("从论文创建", "Create from Paper"), "new-paper-wiki"),
    button(text("新建目录", "New Folder"), "new-wiki-folder", {glyph: "folder"}),
    button(text("Markdown 片段", "Markdown Snippets"), "wiki-snippet-settings"),
    button(text("已归档页面", "Archived Pages"), "archived-notes")
  ]), button(local("toolbarWikiNewPage", "新建页面", "New Page"), "new-note", {glyph: "plus", kind: "button primary"})];
  const folders = state.wikiFolders.length > 0 && panel(text("目录", "Folders"), list(state.wikiFolders.map(path =>
    row("folder", path, "", rowAction("read-wiki-folder", path)))));
  const search = text("搜索 Wiki 页面", "Search wiki pages");
  return fragment(heading(text("项目 Wiki", "Project Wiki"), state.project.name, actions),
    el("div", {class: "toolbar"}, el("input", {type: "search", class: "query", id: "wiki-query",
      value: state.wikiQuery, placeholder: search, "aria-label": search})),
    folders, el("div", {id: "wiki-results", "aria-live": "polite"}, wikiResults()));
}

export function orderedLibraryPapers(projectID) {
  return (projectID ? scopedPapers() : state.papers).slice().sort((a, b) => {
    if (projectID) {
      const first = a.project_links?.[projectID], second = b.project_links?.[projectID];
      const pin = Number(Boolean(second?.is_pinned)) - Number(Boolean(first?.is_pinned));
      if (pin) return pin;
      if (first?.sort_order != null || second?.sort_order != null) {
        if (first?.sort_order == null) return 1;
        if (second?.sort_order == null) return -1;
        if (first.sort_order !== second.sort_order) return first.sort_order - second.sort_order;
      }
    }
    return byRecent(a, b) || a.id.localeCompare(b.id);
  });
}

export function libraryResults(papers, projectID, library) {
  const filtered = Boolean(state.query.trim() || state.libraryCollection || state.libraryTag);
  return fragment(el("div", {id: "library-selection-actions"}, library.renderSelectionActions(papers)),
    panel((projectID ? state.project.name : local("routePapers", "论文", "Papers")) + " · " + papers.length,
      papers.length ? library.renderPaperTable(papers, projectID) : empty(
        filtered ? text("没有匹配的文献", "No matching papers") : text("还没有收录文献", "The library is empty"),
        filtered ? "" : text("添加本地 PDF 或线上文献记录。", "Import a local PDF or add a paper by identifier."))));
}

export function publicLibrary(library) {
  const projectID = state.project?.id || "";
  const all = orderedLibraryPapers(projectID);
  const papers = library.filterPapers(all, projectID);
  const actions = [moreActions([
    link(text("文献发现", "Discover papers"), toolsPage("discover")),
    el("span", {id: "library-export-action", hidden: !papers.length}, papers.length > 0 && library.exportButton(papers)),
    button(text("管理集合和标签", "Manage collections and tags"), "manage-library")
  ]), button(text("导入文献", "Import papers"), "new-paper", {glyph: "import", kind: "button primary"})];
  return fragment(heading(state.project ? text("项目文献", "Project Papers") : local("routeLibrary", "文献库", "Library"), "", actions),
    el("div", {class: "toolbar library-toolbar"}, el("input", {type: "search", class: "query", id: "paper-query", value: state.query,
      placeholder: text("搜索标题、作者、DOI 或链接…", "Search title, author, DOI or link…"), "aria-label": text("筛选文献", "Filter papers")}),
      library.renderFilters(all), button(local("toolbarLibraryColumns", "表格列", "Table columns"), "library-columns")),
    el("div", {id: "paper-results"}, libraryResults(papers, projectID, library)));
}

export function projectNeeded() {
  return fragment(heading(names[state.view]), panel(text("科研项目", "Research projects"),
    empty(text("请选择科研项目", "Select a research project"), "", [
      link(text("项目列表", "Projects"), viewURL("projects", null)),
      button(local("toolbarNewProject", "新建项目", "New Project"), "new-project", {kind: "button primary", glyph: "plus"})
    ])));
}

function taskFilterSelect(id, label, all, selected, values) {
  return el("select", {id, "aria-label": label}, [["", all], ...values].map(([value, title]) =>
    el("option", {value, selected: selected === value}, title)));
}

function calendarView(tasks) {
  const d = state.month,
    year = d.getFullYear(),
    month = d.getMonth(),
    start = (new Date(year, month, 1).getDay() + 6) % 7,
    end = new Date(year, month + 1, 0).getDate(),
    today = localDate(new Date());
  const cells = Array.from({length: start}, () => el("div", {class: "day", "aria-hidden": "true"}));
  for (let i = 1; i <= end; i++) {
    const date = localDate(new Date(year, month, i));
    const scheduled = tasks.filter(t => taskOnDate(t, date));
    cells.push(el("div", {class: today === date ? "day today" : "day"}, el("b", {}, i),
      scheduled.map(t => button((date === t.dueDate && t.dueTime ? t.dueTime + " " : "") + t.title, "edit-task", {
        id: t.id, kind: "button ghost small day-task" + (closedTask(t) ? " completed" : ""),
        title: [t.title, statusLabel[t.status], taskDateLabel(t)].filter(Boolean).join(" · ")
      }))));
  }
  return el("section", {class: "panel"}, el("div", {class: "calendar-head"}, button("上一月", "month-prev", {kind: "button ghost small"}),
    el("strong", {}, year + " 年 " + (month + 1) + " 月"), button("下一月", "month-next", {kind: "button ghost small"})),
    el("div", {class: "cal-grid"}, ["一", "二", "三", "四", "五", "六", "日"].map(d => el("span", {class: "weekday"}, "周" + d)), cells));
}

export function taskPage() {
  const tags = taskTagNames();
  const chosenTag = tags.includes(state.taskTag) ? state.taskTag : "";
  const filter = state.taskFilter || (state.calendar ? "all" : "open");
  const tasks = state.tasks.filter(t =>
    (filter === "all" || (filter === "open" ? !closedTask(t) : t.status === filter)) &&
    (!state.taskKind || t.kind === state.taskKind) && (!chosenTag || t.tags?.includes(chosenTag)));
  const actions = [moreActions([
    link(text("系统日历", "System Calendar"), toolsPage("calendar")),
    button(text("管理任务标签", "Manage Task Tags"), "manage-task-tags")
  ]), button(local("toolbarNewTask", "新建任务", "New Task"), "new-task", {glyph: "plus", kind: "button primary"})];
  const statuses = [
    ["open", text("未完成", "Open")], ["done", text("已完成", "Completed")],
    ["cancelled", text("已取消", "Cancelled")], ["all", text("全部", "All")]
  ];
  return fragment(
    heading(text("日历与任务", "Calendar and Tasks"), state.project?.name || text("工作区", "Workspace"), actions),
    el("div", {class: "toolbar task-filters"},
      taskFilterSelect("task-project", text("项目", "Project"), text("全部项目", "All projects"),
        state.project?.id || "", state.projects.map(p => [p.id, p.name])),
      el("div", {class: "filters"}, statuses.map(([key, title]) => button(title, "task-filter", {
        id: key, kind: "button ghost small chip " + (filter === key ? "active" : ""), pressed: filter === key
      }))),
      taskFilterSelect("task-kind", text("任务类型", "Task type"), text("全部类型", "All types"), state.taskKind,
        [["general", text("普通任务", "General")], ["reading", text("论文阅读", "Paper reading")]]),
      tags.length > 0 && taskFilterSelect("task-tag", text("任务标签", "Task tags"), text("全部标签", "All tags"),
        chosenTag, tags.map(tag => [tag, tag])),
      button(state.calendar ? text("切换到列表", "Switch to list") : text("切换到月历", "Switch to month"), "switch-calendar", {glyph: "agenda"})),
    state.calendar ? calendarView(tasks) : panel(
      (state.project ? text("项目任务", "Project Tasks") : text("全部任务", "All Tasks")) + " · " + tasks.length,
      tasks.length ? taskRows(tasks) : empty(text("当前列表没有任务", "No tasks in this list"),
        text("可以创建带截止日期的任务。", "You can create a task with a due date."))));
}
