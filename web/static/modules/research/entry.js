// Native ES module entry point for research workspace forms, materials, and library (#45, #79).
import {initializeCitations} from "../shared/citation-panel.js";
import {loadMarkdown} from "../shared/scientific-markdown.js";
import {SciProjectEditor} from "../shell/project-editor.js";
import {setResearchWorkspace} from "../shell/research-workspace.js";
import {SciResearch as E} from "./workspace.js";
import {createFormHelpers} from "./form-helpers.js";
import {createPaperForms} from "./papers.js";
import {createTaskMaterialForms} from "./tasks-materials.js";
import {createWikiForms} from "./wiki-forms.js";
import {createRemovalForms} from "./removals.js";
import {mountMaterials} from "./materials.js";
import {mountLibrary} from "./library.js";

setResearchWorkspace(E);
initializeCitations();
const {state, enc, request, projectPath, refresh, load, close, toast} = E;

const H = createFormHelpers(E);
const {field, input, area, select, bindForm, dialogForm, done, value} = H;

const {paperForm} = createPaperForms(E, H);
const taskMaterials = createTaskMaterialForms(E, H);
const wikiForms = createWikiForms(E, H, taskMaterials);
const {confirmPaperRemoval, confirmRemoval} = createRemovalForms(E, H, wikiForms.getSelectedWikiNote);

E.openWikiNote = wikiForms.openWikiNote;
E.openMaterialEvidence = taskMaterials.openMaterialEvidence;
E.libraryForm = {field, input, area, select, bindForm, dialogForm, done, value};

E.formAction = async function(action, id, target) {
  if (action === "close-dialog") return close();
  if (state.loading || state.loadError) return;
  if (action === "new-project" || action === "edit-project") return SciProjectEditor.open(action === "edit-project" ? (id || state.project?.id) : null);
  if (action === "new-paper") return paperForm(null, {focus: id === "pdf" ? "pdf" : "identifiers"});
  if (action === "edit-paper") {
    const p = state.papers.find(item => item.id === id);
    if (p) return paperForm(p);
    return;
  }
  if (action === "confirm-delete") return confirmRemoval(id);
  if (action === "confirm-paper-unlink" && state.project?.id) return confirmPaperRemoval(id, state.project.id);
  if (action === "archived-projects") return taskMaterials.archivedProjects();
  if (action === "trashed-projects") return taskMaterials.archivedProjects(true);
  if (action === "trash-project") {
    const [pid, rev] = id.split(":");
    await request("projects/" + enc(pid) + "/trash", {method: "POST", body: {revision: Number(rev)}});
    await taskMaterials.archivedProjects();
    toast("项目已移至回收站");
    return;
  }
  if (action === "restore-project") {
    const [pid, rev] = id.split(":");
    const p = await request("projects/" + enc(pid) + "/restore", {
      method: "POST",
      body: {revision: Number(rev)}
    });
    close();
    await load(p.id, "overview", {historyMode: "push"});
    toast("项目已恢复");
    return;
  }
  if (action === "manage-task-tags") return taskMaterials.manageTaskTags();
  if (action === "new-task") return taskMaterials.openTaskForm(null);
  if (action === "edit-task") {
    const t = state.tasks.find(item => item.id === id);
    if (t) return taskMaterials.openTaskForm(t);
    return;
  }
  if (!state.project) {
    SciProjectEditor.open(null);
    return;
  }
  const look = arr => arr.find(x => x.id === id);
  if (action === "new-note") return wikiForms.noteForm(null, false, id);
  if (action === "new-wiki-folder") return wikiForms.wikiFolderForm();
  if (action === "read-wiki-folder") return wikiForms.readWikiFolder(id);
  if (action === "new-paper-wiki") return wikiForms.paperWikiForm();
  if (action === "open-paper-wiki") {
    const existing = state.notes.find(n => n.template === "paper" && n.paperId === id);
    return existing ? E.openWikiNote(existing.id) : wikiForms.paperWikiForm(id);
  }
  if (action === "wiki-snippet-settings") return wikiForms.wikiSnippetSettings();
  if (action === "read-note") return E.openWikiNote(id);
  if (action === "edit-note" || action === "move-note") {
    const selectedWikiNote = wikiForms.getSelectedWikiNote();
    const n = selectedWikiNote?.id === id && selectedWikiNote.projectId === state.project.id ?
      selectedWikiNote : look(state.notes);
    if (n) return wikiForms.noteForm(n, action === "move-note");
  }
  if (action === "archived-notes") return wikiForms.archivedNotes();
  if (action === "restore-note") {
    const [note, revision] = id.split(":");
    await request(projectPath("notes/" + enc(note) + "/restore"), {
      method: "POST", body: {revision: Number(revision)}
    });
    close();
    await refresh();
    toast("页面已恢复");
    return;
  }
  if (action === "new-relation") return taskMaterials.relationForm();
  if (action === "remove-relation") return taskMaterials.removeRelation(id);
  if (["linked-materials", "preview-linked-material", "material-native"].includes(action)) {
    return E.linkedMaterialsAction(action, id);
  }
  if (action === "project-files") return taskMaterials.browseFiles();
  if (action === "open-project-file" || action === "new-project-file") return taskMaterials.editFile(action === "new-project-file" ? "" : id, target?.dataset.folder || "");
  if (action === "new-material") return taskMaterials.materialForm();
  if (action === "read-material" || action === "edit-material") {
    const m = look(state.materials);
    if (m) return action === "read-material" ? taskMaterials.readMaterial(m) : taskMaterials.materialForm(m);
  }
};

mountMaterials(E);
mountLibrary(E);
// A missing optional vendor asset still leaves the plain-text renderer available.
loadMarkdown({deferMath: true}).catch(() => {}).then(() => E.start());
