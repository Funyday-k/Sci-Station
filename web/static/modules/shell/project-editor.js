import { SciStationNav } from "./workspace-nav.js";
import { SciShellLayout } from "./shell-navigation.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { researchWorkspace } from "./research-workspace.js";
import { SciProjectSidebar } from "./project-sidebar.js";
import { defaultProjectColor, projectBadgeColor, projectBadgeLabel, projectBadgeNode, projectBadgeShapes } from "./project-badge.js";

const presets = [
  ["#4F46E5", "靛蓝", "Indigo"],
  ["#0D9488", "青绿", "Teal"],
  ["#D97706", "琥珀", "Amber"],
  ["#2563EB", "蓝色", "Blue"],
  ["#E11D48", "玫红", "Rose"],
  ["#7C3AED", "紫色", "Violet"]
];
const extraPaths = project => (project?.additionalFolders || []).map(({path}) => path);

export let SciProjectEditor;

export function initializeProjectEditor() {
  const dialog=document.getElementById("project-editor"),form=dialog.querySelector("form");
  const find=selector=>dialog.querySelector(selector),field=name=>form.elements.namedItem(name);
  const {text} = SciStationI18n;
  const {request}=SciShellLayout, nav=SciStationNav;
  let project=null, folder="", attachedPaths=[], restore=null, busy=false, generation=0;
  const repicked = new Set();
  const colors = find("[data-colors]");
  const shapes = find("[data-shapes]");
  const customColor = find("[data-custom-color]");
  const folderPanel = find("[data-folder-list]");
  const folderName = field("newFolderName");
  const newFolderPanel = find("#project-create-folder");
  const newFolderToggle = find("[data-new-folder]");

  function preview() {
    const colorHex = field("colorHex").value;
    const badgeShape = field("badgeShape").value;
    const badgeLabel = field("badgeLabel").value;
    const name = document.createElement("strong");
    name.textContent = field("name").value.trim() || text("项目预览", "Project preview");
    find("[data-preview]").replaceChildren(projectBadgeNode({colorHex, badgeShape, badgeLabel, iconName: project?.iconName}), name);
    if (customColor.value !== colorHex.toLowerCase()) customColor.value = colorHex.toLowerCase();
    for (const button of colors.children) {
      button.setAttribute("aria-pressed", String(button.dataset.color === colorHex));
    }
    for (const button of shapes.children) {
      button.setAttribute("aria-pressed", String(button.dataset.shape === badgeShape));
      button.replaceChildren(projectBadgeNode({colorHex, badgeShape: button.dataset.shape}));
    }
  }

  function option(group, key, value, label, fieldName) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn-icon";
    button.dataset[key] = value;
    button.title = label;
    button.setAttribute("aria-label", label);
    button.onclick = () => {
      field(fieldName).value = value;
      preview();
    };
    group.append(button);
    return button;
  }

  function mountOptions() {
    colors.replaceChildren();
    shapes.replaceChildren();
    folderName.placeholder = text("新文件夹名称", "New folder name");
    customColor.parentElement.title = text("自定义颜色", "Custom color");
    for (const [value, zh, en] of presets) {
      option(colors, "color", value, text(zh, en), "colorHex").style.backgroundColor = value;
    }
    for (const [value, [zh, en]] of Object.entries(projectBadgeShapes)) {
      option(shapes, "shape", value, text(zh, en), "badgeShape");
    }
  }
  customColor.oninput = () => {
    field("colorHex").value = projectBadgeColor(customColor.value);
    preview();
  };
  function updateLabel() {
    const label = field("badgeLabel");
    label.value = projectBadgeLabel(label.value);
    if (label.value && !field("badgeShape").value) field("badgeShape").value = "rounded";
    preview();
  }
  field("badgeLabel").addEventListener("input", event => {
    if (!event.isComposing) updateLabel();
  });
  field("badgeLabel").addEventListener("compositionend", updateLabel);
  field("name").addEventListener("input", preview);

  function renderFolders() {
    const paths = project ? [folder, ...attachedPaths] : ["", ...attachedPaths];
    const rows = paths.map(path => {
      const primary = path === folder;
      const caption = path || text("Sci-Station 管理的文件夹", "Sci-Station managed folder");
      const row = document.createElement("div");
      row.className = "project-folder-row";
      const name = document.createElement("span");
      name.className = "project-folder-path";
      name.textContent = caption;
      name.title = caption;
      if (!project) {
        const label = document.createElement("label");
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "primaryFolder";
        radio.value = path;
        radio.required = true;
        radio.checked = primary;
        radio.onchange = () => {
          folder = path;
          renderFolders();
          folderPanel.querySelector("input:checked")?.focus();
        };
        label.append(radio, name);
        row.append(label);
      } else {
        row.append(name);
      }
      const role = document.createElement("span");
      role.className = primary ? "badge project-primary-folder" : "badge";
      if (primary) role.textContent = text("主文件夹", "Primary");
      else if (path) role.textContent = text("附加目录", "Additional");
      if (role.textContent) row.append(role);
      if (path && (!project || !primary)) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "button ghost small";
        remove.dataset.removeFolder = path;
        remove.textContent = text("移除", "Remove");
        remove.setAttribute("aria-label", text("移除文件夹", "Remove folder") + " " + caption);
        remove.onclick = () => {
          repicked.delete(path);
          attachedPaths = attachedPaths.filter(value => value !== path);
          if (primary) folder = attachedPaths[0] || "";
          renderFolders();
          find("[data-add-folder]").focus();
        };
        row.append(remove);
      }
      return row;
    });
    folderPanel.replaceChildren(...rows);
  }

  function showNewFolder(show) {
    newFolderPanel.hidden = !show;
    newFolderToggle.setAttribute("aria-expanded", String(show));
    if (!show) folderName.value = "";
    else folderName.focus();
  }
  function controls(){
    const editing=Boolean(project), pending=Boolean(project?.conversationResetPending);
    find("#project-editor-title").textContent=editing?text("编辑项目信息","Edit project info"):text("新建项目","New project");
    find("[data-submit]").textContent=editing?text("保存更改","Save changes"):text("创建项目","Create project");
    find("[data-submit]").hidden=pending;
    find("[data-directories]").hidden=pending;
    find("[data-primary-hint]").hidden=editing;
    find(".project-directory-settings").hidden=!editing;
    find("[data-reset-pending]").hidden=!pending;
    find("[data-retry-reset]").hidden=!pending;
    if(pending) find(".project-directory-settings").open=true;
    find("[data-folder]").hidden=pending || Boolean(project?.managedDirectory);
    find("[data-folder]").textContent=text("重新选取主文件夹…","Choose primary folder again…");
    find("[data-revoke]").hidden=pending || !project?.directoryGrant || project.managedDirectory;
    find("[data-archive]").hidden=pending || !editing;
    renderFolders();
  }
  function setBusy(value){
    busy=value;
    for(const element of form.elements)element.disabled=value;
  }
  async function perform(operation){
    if(busy)return;
    setBusy(true);find("[data-error]").textContent="";
    try{await operation();}
    catch(error){find("[data-error]").textContent=error.message;}
    finally{setBusy(false);}
  }
  async function open(id,focus){
    if(busy || dialog.open)return;
    const ticket=++generation;
    const opener=document.activeElement;
    restore=focus || (()=>{if(opener?.isConnected)opener.focus();});
    repicked.clear();
    project=null;folder="";attachedPaths=[];form.reset();find(".project-directory-settings").open=false;find("[data-error]").textContent="";
    mountOptions();
    showNewFolder(false);
    controls();
    if(id)find("#project-editor-title").textContent=text("编辑项目信息","Edit project info");
    dialog.showModal();
    try{
      if(id){
        setBusy(true);
        project=await request("/api/research/projects/"+encodeURIComponent(id));
        if(ticket!==generation)return;
        folder=project.path;
        attachedPaths=extraPaths(project);
      }
      for(const [name,value] of Object.entries({
        name: project?.name || "",
        description: project?.description || "",
        colorHex: projectBadgeColor(project?.colorHex || (project ? defaultProjectColor : presets[0][0])),
        badgeShape: project ? project.badgeShape || "" : "rounded",
        badgeLabel: project?.badgeLabel || ""
      }))field(name).value=value;
      controls();setBusy(false);preview();
      (project?.conversationResetPending ? find("[data-retry-reset]") : field("name")).focus();
    }catch(error){
      setBusy(false);
      // A missing target must never turn into a new-project form.
      for(const element of form.elements)element.disabled=true;
      find("#project-editor-title").textContent=text("编辑项目信息","Edit project info");
      find("[data-error]").textContent=error.message;find("[data-close]").disabled=false;find("[data-cancel]").disabled=false;find("[data-cancel]").focus();
    }
  }
  function dismiss(){if(!busy)dialog.close();}
  find("[data-close]").onclick=dismiss;
  find("[data-cancel]").onclick=dismiss;
  dialog.addEventListener("cancel",e=>{if(busy)e.preventDefault();});
  dialog.addEventListener("close",()=>{if(!dialog.open){generation++;setBusy(false);restore?.();restore=null;}});
  async function notifyChanged(item,creating=false){
    const research=researchWorkspace;
    if(creating){
      if(research)await research.load(item.id,"overview",{historyMode:"push"});
      else location.assign(nav.research("overview",item.id));
    }else{
      if(research)await research.refresh();
      else await SciProjectSidebar.refresh();
      window.dispatchEvent(new CustomEvent("sci:projects-changed",{detail:{project:item}}));
    }
  }
  form.onsubmit=e=>{
    e.preventDefault();
    if(project?.conversationResetPending || !form.reportValidity())return;
    return perform(async()=>{
      const values = {
        name: field("name").value.trim(),
        description: field("description").value.trim(),
        colorHex: field("colorHex").value
      };
      const badgeShape = field("badgeShape").value;
      if (badgeShape) {
        values.badgeShape = badgeShape;
        values.badgeLabel = projectBadgeLabel(field("badgeLabel").value);
      }
      const creating=!project;
      if(project) values.revision=project.revision;
      const persisted = extraPaths(project);
      if (creating || repicked.size || persisted.length !== attachedPaths.length || persisted.some(path => !attachedPaths.includes(path))) {
        values.folders = [{path: folder, primary: true},
          ...attachedPaths.filter(path => path !== folder).map(path =>
            repicked.has(path) ? {path, primary: false, repicked: true} : {path, primary: false})];
      }
      const item=await request("/api/research/projects"+(project?"/"+encodeURIComponent(project.id):""),creating?"POST":"PATCH",values);
      repicked.clear();
      project=item;folder=item.path;attachedPaths=extraPaths(item);controls();
      await notifyChanged(item,creating);dialog.close();
    });
  };
  const resetPrefix="sci-station.project-conversation-reset.";
  const seenResets=new Map();
  function storedJSON(value) {
    try {return JSON.parse(value);} catch {return null;}
  }
  function confirmReset(item, path) {
    const confirmation=document.getElementById("project-directory-reset");
    confirmation.querySelector("h2").textContent=text(`切换「${item.name}」的项目文件夹？`,`Switch the project folder for “${item.name}”?`);
    confirmation.querySelector("#project-directory-reset-path").textContent=path;
    confirmation.returnValue="cancel";
    confirmation.showModal();
    return new Promise(resolve=>confirmation.addEventListener("close",()=>resolve(confirmation.returnValue==="reset"),{once:true}));
  }
  function purgeDrafts(id, next, workspace) {
    const older=value=>Number(value || 0)<next;
    const encoded=encodeURIComponent(id), oldScope=key=>key===id || (key.startsWith(id+":") && older(key.slice(id.length+1)));
    const railDraftPrefix="sci.shell.draft.", railPointerPrefix="sci.shell.conversation.";
    const notePrefix="sci-station.meeting-note."+id+".";
    try {
      for(const key of Object.keys(sessionStorage)) {
        if(key.startsWith("sci-station.lab-mode-draft.v1:"+encoded+":")) {
          if(older(key.split(":")[4])) sessionStorage.removeItem(key);
        } else if(key.startsWith(railDraftPrefix)) {
          const scope=storedJSON(key.slice(railDraftPrefix.length));
          if(Array.isArray(scope) && scope[0]===id && older(scope[7])) sessionStorage.removeItem(key);
        } else if(key.startsWith("sci-station.roundtable-followup.v1.") ||
          ["sci-station.paper-handoff","sci-station.roundtable-to-lab.v1","sci-station.lab-to-roundtable.v1"].includes(key)) {
          const draft=storedJSON(sessionStorage.getItem(key));
          const sameWorkspace=!key.startsWith("sci-station.roundtable-followup.v1.") || !draft?.workspace || draft.workspace===workspace;
          if(draft?.projectId===id && older(draft.projectGeneration) && sameWorkspace) sessionStorage.removeItem(key);
        }
      }
    } catch {}
    try {
      for(const key of ["studio.setup-drafts.v1","studio.continuous-drafts.v1"]) {
        const drafts=storedJSON(localStorage.getItem(key));
        if(!drafts || typeof drafts!=="object" || Array.isArray(drafts)) continue;
        const expired=Object.keys(drafts).filter(key=>{
          const [scope, owner]=key.split("|");
          return workspace && owner===encodeURIComponent(workspace) && oldScope(scope);
        });
        if(expired.length) {
          for(const scope of expired) delete drafts[scope];
          localStorage.setItem(key,JSON.stringify(drafts));
        }
      }
      for(const key of Object.keys(localStorage)) {
        if(key.startsWith(railPointerPrefix) && oldScope(key.slice(railPointerPrefix.length))) localStorage.removeItem(key);
        if(key.startsWith(notePrefix) && older(storedJSON(localStorage.getItem(key))?.projectGeneration)) localStorage.removeItem(key);
      }
    } catch {}
  }
  function applyReset(id, next, navigate=true, workspace="") {
    purgeDrafts(id,next,workspace);
    if(next>(seenResets.get(id) || 0)) {
      seenResets.set(id,next);
      window.dispatchEvent(new CustomEvent("sci:project-conversations-reset",{detail:{id,generation:next}}));
    }
    const url=new URL(location.href);
    if(!navigate || url.searchParams.get("project")!==id || nav.isSettings(url)) return false;
    for(const name of ["run","session","fromLab","fromRoundtable","tools"]) url.searchParams.delete(name);
    location.replace(url);
    return true;
  }
  window.addEventListener("storage",event=>{
    if(event.key?.startsWith(resetPrefix) && Number(event.newValue)>Number(event.oldValue || 0)) {
      const id=event.key.slice(resetPrefix.length);
      if(!applyReset(id,Number(event.newValue))) void notifyChanged({id}).catch(()=>{});
    }
  });
  function observeResets(persisted) {
    try {
      for(const key of Object.keys(localStorage).filter(key=>key.startsWith(resetPrefix))) {
        const id=key.slice(resetPrefix.length), next=Number(localStorage.getItem(key));
        if(persisted && next>(seenResets.get(id) || 0)) applyReset(id,next);
        else seenResets.set(id,next);
      }
    } catch {}
  }
  observeResets(false);
  window.addEventListener("pageshow",event=>{if(event.persisted) observeResets(true);});
  const projectEndpoint=id=>"/api/research/projects/"+encodeURIComponent(id);
  async function folderChanged(item,previous){
    const before = extraPaths(previous);
    const added = attachedPaths.filter(path => !before.includes(path));
    const removed = before.filter(path => !attachedPaths.includes(path));
    attachedPaths = [...new Set([...extraPaths(item).filter(path => !removed.includes(path)), ...added])]
      .filter(path => path !== item.path);
    project=item;folder=item.path;controls();
    const next=item.conversationGeneration || 0, advanced=next>(previous.conversationGeneration || 0);
    const workspace = advanced || previous.conversationResetPending
      ? await request("/api/health").then(info=>info.workspace, ()=> "") : "";
    if(item.conversationResetPending) {
      if(advanced) applyReset(item.id,next,false,workspace);
      return;
    }
    if(advanced || previous.conversationResetPending) {
      try {localStorage.setItem(resetPrefix+item.id,String(next));} catch {}
      if(applyReset(item.id,next,true,workspace))return;
    }
    await notifyChanged(item);
  }
  async function recoverFolderChange(previous,error){
    if(error.status && error.code!=="reset_pending") throw error;
    const latest=await request(projectEndpoint(previous.id)).catch(()=>{throw error;});
    if(!latest.conversationResetPending && !previous.conversationResetPending &&
       (latest.conversationGeneration || 0)<=(previous.conversationGeneration || 0)) throw error;
    await folderChanged(latest,previous);
  }
  async function updateFolder(path,retry=false){
    const previous=project, endpoint=projectEndpoint(previous.id)+"/directory";
    const input={revision:previous.revision,path};
    if(retry) input.resetConversations=true;
    let item;
    try {item=await request(endpoint,"POST",input);}
    catch(error) {
      if(retry || error.status!==409 || error.code!=="confirmation_required") return recoverFolderChange(previous,error);
      if(!await confirmReset(previous,path)) return;
      try {item=await request(endpoint,"POST",{...input,resetConversations:true});}
      catch(error) {return recoverFolderChange(previous,error);}
    }
    await folderChanged(item,previous);
  }
  find("[data-folder]").onclick=async()=>{
    await perform(async()=>{
      const picked=await request("/api/studio/pick-project","POST",{});
      if(!picked.path)return;
      await updateFolder(picked.path);
    });
    if(dialog.open) (project?.conversationResetPending ? find("[data-retry-reset]") : find("[data-folder]")).focus();
  };
  async function attachFolder(input, focusAfter) {
    await perform(async () => {
      const picked = await request("/api/studio/pick-project", "POST", input);
      if (!picked.path) return;
      if (picked.path === folder || attachedPaths.includes(picked.path)) {
        throw new Error(text("该文件夹已添加。", "This folder is already attached."));
      }
      if (!project && attachedPaths.length === 0) folder = picked.path;
      if (extraPaths(project).includes(picked.path)) repicked.add(picked.path);
      attachedPaths.push(picked.path);
      renderFolders();
      if (input.newFolderName) showNewFolder(false);
    });
    if (dialog.open) (newFolderPanel.hidden ? focusAfter : folderName).focus();
  }
  find("[data-add-folder]").onclick = () => attachFolder({}, find("[data-add-folder]"));
  newFolderToggle.onclick = () => showNewFolder(newFolderPanel.hidden);
  function createFolder() {
    const newFolderName = folderName.value.trim();
    if (!newFolderName) {
      find("[data-error]").textContent = text("请填写新文件夹名称。", "Enter a name for the new folder.");
      folderName.focus();
      return;
    }
    return attachFolder({newFolderName}, newFolderToggle);
  }
  find("[data-create-folder]").onclick = createFolder;
  folderName.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    void createFolder();
  });
  find("[data-retry-reset]").onclick=async()=>{
    if(!project?.conversationResetPending)return;
    await perform(()=>updateFolder(project.path,true));
    if(dialog.open) (project?.conversationResetPending ? find("[data-retry-reset]") : find("[data-folder]")).focus();
  };
  find("[data-revoke]").onclick=()=>perform(()=>updateFolder(""));
  find("[data-archive]").onclick=()=>perform(async()=>{
    if(!project || !window.confirm(text("将项目归档并保留本地文件夹？","Archive this project and keep its local folder?")+"\n"+project.name))return;
    const active=new URL(location.href).searchParams.get("project");
    await request("/api/research/projects/"+encodeURIComponent(project.id)+"?revision="+project.revision,"DELETE",{});
    if(active===project.id){
      if(researchWorkspace)await researchWorkspace.load(null,"projects",{historyMode:"replace"});
      else location.assign(nav.research("projects"));
    }else await notifyChanged(project);
    dialog.close();
  });
  find("[data-archived]").onclick=()=>{
    dialog.close();
    if(researchWorkspace)researchWorkspace.formAction("archived-projects");
    else location.assign(nav.route("/research",{view:"projects",command:"archivedProjects"}));
  };
  SciProjectEditor={open};
  return SciProjectEditor;
}
