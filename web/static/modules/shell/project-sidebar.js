import { SciStationNav } from "./workspace-nav.js";
import { SciShellLayout } from "./shell-navigation.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { RoundtableIcons } from "../shared/ui-icons.js";
import { SciStationModules } from "../shared/research-modules.js";

export function isProjectCollapsed(id, active, state) {
  if (state?.collapsedProjects?.includes(id)) return true;
  if (state?.expandedProjects?.includes(id)) return false;
  return id !== active;
}

export let SciProjectSidebar;

export function initializeProjectSidebar(openEditor) {
  const nav = SciStationNav, layout = SciShellLayout;
  const tree = document.getElementById("projectnav"), menu = document.getElementById("project-row-menu");
  const {text} = SciStationI18n;
  const glyphs = {overview:"dashboard",papers:"book",notes:"file",tasks:"agenda",materials:"folder",knowledge:"book",graph:"subagent",
    code:"file",data:"folder",experiments:"tools",writing:"file",theory:"book",calendar:"agenda",recommendations:"search",lab:"model"};
  const configs = new Map(), pending = new Map();
  let projects = [], signature = "", menuTarget = null, listVersion = 0;
  const observer = new IntersectionObserver(entries => {
    for(const entry of entries)if(entry.isIntersecting){
      observer.unobserve(entry.target);
      populate(entry.target);
    }
  }, {rootMargin:"300px"});
  function button(glyph,label) {
    const node=document.createElement("button");
    node.className="btn-icon";
    node.type="button";const svg=RoundtableIcons.iconNode(glyph);if(svg)node.append(svg);node.title=label;node.setAttribute("aria-label",label);
    return node;
  }
  function activeTab(url) {
    if(url.pathname==="/lab")return "lab";
    if(url.pathname==="/reader")return "papers";
    if(url.pathname==="/studio")return "lab";
    if(url.pathname==="/tools")return {discover:"recommendations",calendar:"calendar"}[url.searchParams.get("tab")] || "";
    if(url.pathname!=="/research")return "";
    if(url.searchParams.get("view")==="meetings")return "lab";
    return url.searchParams.get("tab")==="calendar" ? "calendar" : url.searchParams.get("view") || "overview";
  }
  function moduleURL(key,id) {
    if(key==="lab")return nav.route("/lab",{project:id});
    if(key==="recommendations")return nav.route("/tools",{project:id,tab:"discover"});
    return nav.research(key,id);
  }
  async function populate(group) {
    const id=group.dataset.moduleProject;
    try{
      if(!configs.has(id)){
        if(!pending.has(id)){
          const request=SciStationModules.load(id).finally(()=>{if(pending.get(id)===request)pending.delete(id);});
          pending.set(id,request);
        }
        const result=await pending.get(id);
        if(!group.isConnected)return;
        if(!configs.has(id))configs.set(id,result);
      }
      if(!group.isConnected || group.hidden)return;
      const config=configs.get(id),url=new URL(location.href);
      const labels={...nav.projectNames, calendar:text("日历","Calendar"), recommendations:text("文献推荐","Recommendations"),lab:"AI"};
      let keys=Object.keys(glyphs).filter(key=>nav.enabled(config,nav.viewModules[key]));
      const hasOverview=keys.includes("overview");
      keys=layout.ordered(keys,config?.pinnedOrder || [],key=>nav.viewModules[key]);
      keys=layout.ordered(keys.filter(key=>key!=="overview"),layout.state.tabOrder,key=>key);
      if(hasOverview)keys.unshift("overview");
      group.replaceChildren(...keys.map(key=>{
        const a=document.createElement("a"), caption=document.createElement("span");
        a.dataset.tabKey=key;a.href=moduleURL(key,id);const svg=RoundtableIcons.iconNode(glyphs[key]);if(svg)a.append(svg);caption.textContent=labels[key];a.append(caption);
        if(id===url.searchParams.get("project")){
          if(key===activeTab(url))a.setAttribute("aria-current","page");
          if(url.pathname==="/research" && key!=="calendar" && key!=="lab" && key!=="recommendations")a.dataset.view=key;
        }
        return a;
      }));
      layout.decorateTabs(group,keys);
    }catch(error){
      if(!group.isConnected)return;
      const retry=document.createElement("button");retry.type="button";retry.className="button secondary small";retry.textContent=text("重试加载项目模块","Retry loading project modules");
      retry.title=error.message;retry.onclick=()=>populate(group);group.replaceChildren(retry);
    }
  }
  function rowFor(id){return tree.querySelector('[data-row-project="'+CSS.escape(id)+'"]');}
  function focusRow(id,part="link"){
    const target=rowFor(id)?.querySelector('[data-row-part="'+part+'"]');
    const fallback = document.getElementById(
      document.getElementById("workspace-sidebar").hidden ? "workspace-nav-toggle" : "btn-sidebar-collapse"
    );
    (target?.checkVisibility() ? target : fallback)?.focus();
  }
  function changeFold(id,collapsed,part) {
    return layout.save({projectId:id,collapsed}).then(()=>focusRow(id,part));
  }
  function render() {
    const state=layout.state;
    if(!state)return;
    const url=new URL(location.href), active=url.searchParams.get("project");
    const next=JSON.stringify([projects.map(p=>[p.id,p.revision,p.name,p.colorHex,p.iconName]),active,activeTab(url),
      state.tabOrder,state.collapsedProjects,state.expandedProjects,state.pinnedProjects,document.documentElement.lang]);
    if(next===signature)return;
    signature=next;
    const focused=document.activeElement, focusedRow=focused?.closest("[data-row-project]")?.dataset.rowProject;
    observer.disconnect();
    const groups=[];
    tree.replaceChildren(...layout.ordered(projects,state.pinnedProjects,p=>p.id).map(project=>{
      const id=project.id, current=id===active, collapsed=isProjectCollapsed(id,active,state);
      const row=document.createElement("div"),link=document.createElement("a"),label=document.createElement("span");
      row.className="shell-project-row";row.dataset.rowProject=id;
      const fold=button("chevronRight",text(collapsed?"展开项目模块":"折叠项目模块",collapsed?"Expand project sections":"Collapse project sections")+" · "+project.name);
      fold.classList.add("project-fold");fold.dataset.rowPart="fold";fold.setAttribute("aria-expanded",String(!collapsed));
      fold.onclick=()=>changeFold(id,!collapsed,"fold").catch(()=>{});
      link.href=nav.research("overview",id);link.dataset.project=id;link.dataset.rowPart="link";link.className="project-item";
      link.replaceChildren(nav.projectBadgeNode(project),label);label.textContent=project.name;link.title=project.name;
      if(current){link.classList.add("active");link.setAttribute("aria-current","true");}
      const pinned=state.pinnedProjects.includes(id);
      row.classList.toggle("pinned",pinned);
      const more=button(pinned?"pin":"more",text("项目操作","Project actions")+" · "+project.name);more.classList.add("project-more");
      more.dataset.rowPart="more";more.setAttribute("aria-haspopup","menu");more.setAttribute("aria-expanded",String(menuTarget?.id===id));
      more.onclick=()=>openMenu(project,more);
      const group=document.createElement("nav");group.className="project-modules";group.dataset.moduleProject=id;
      group.id=current?"project-modules":"project-modules-"+id;group.hidden=collapsed;group.setAttribute("aria-label",project.name+" · "+text("项目模块","Project sections"));
      fold.setAttribute("aria-controls",group.id);
      row.oncontextmenu=e=>{
        if(group.contains(e.target))return;
        e.preventDefault();openMenu(project,link,{x:e.clientX,y:e.clientY});
      };
      row.onkeydown=e=>{
        if(group.contains(e.target))return;
        if(e.key==="ContextMenu" || e.shiftKey && e.key==="F10" || e.target===more && e.key==="ArrowDown"){
          e.preventDefault();openMenu(project,e.target);
        }else if(!e.altKey && ["ArrowLeft","ArrowRight"].includes(e.key)){
          const close=e.key==="ArrowLeft";
          e.preventDefault();if(collapsed!==close)changeFold(id,close,e.target.dataset.rowPart).catch(()=>{});
        }
      };
      row.append(fold,link,more,group);if(!collapsed)groups.push(group);return row;
    }));
    for(const group of groups){
      if(group.dataset.moduleProject===active || configs.has(group.dataset.moduleProject))populate(group);
      else observer.observe(group);
    }
    if(focusedRow && focused.dataset.rowPart)focusRow(focusedRow,focused.dataset.rowPart);
  }
  function closeMenu(restore=true) {
    const target=menuTarget;
    if(!target)return;
    menuTarget=null;menu.hidePopover();
    rowFor(target.id)?.querySelector(".project-more")?.setAttribute("aria-expanded","false");
    if(restore)focusRow(target.id,target.part);
  }
  function openMenu(project,opener,point) {
    closeMenu(false);
    const id=project.id,part=opener.dataset.rowPart || "link";
    menuTarget={id,part};
    rowFor(id).querySelector(".project-more").setAttribute("aria-expanded","true");
    const active=new URL(location.href).searchParams.get("project");
    const collapsed=isProjectCollapsed(id,active,layout.state),pinned=layout.state.pinnedProjects.includes(id);
    const actions=[
      [text("打开项目","Open project"),()=>rowFor(id)?.querySelector("[data-project]")?.click()],
      [text(collapsed?"展开项目模块":"折叠项目模块",collapsed?"Expand sections":"Collapse sections"),()=>changeFold(id,!collapsed,part)],
      [text("编辑项目信息","Edit project info"),()=>openEditor(id,()=>focusRow(id,part))],
      [text(pinned?"取消固定项目":"固定项目",pinned?"Unpin project":"Pin project"),()=>layout.save({projectId:id,pinned:!pinned}).then(()=>focusRow(id,part))]
    ];
    menu.replaceChildren(...actions.map(([label,action])=>{
      const item=document.createElement("button");item.type="button";item.className="menu-item";item.textContent=label;item.setAttribute("role","menuitem");item.tabIndex=-1;
      item.onclick=()=>{closeMenu();Promise.resolve(action()).catch(()=>{});};return item;
    }));
    menu.setAttribute("aria-label",project.name);
    const rect=opener.getBoundingClientRect();menu.showPopover();
    menu.style.left=Math.max(4,Math.min(point?.x ?? rect.left,innerWidth-menu.offsetWidth-4))+"px";
    menu.style.top=Math.max(4,Math.min(point?.y ?? rect.bottom,innerHeight-menu.offsetHeight-4))+"px";
    menu.firstElementChild.focus();
  }
  menu.onkeydown=e=>{
    const items=Array.from(menu.children),index=items.indexOf(document.activeElement);
    if(e.key==="Escape" || e.key==="Tab"){if(e.key==="Escape")e.preventDefault();closeMenu();return;}
    const to={ArrowDown:(index+1)%items.length,ArrowUp:(index+items.length-1)%items.length,Home:0,End:items.length-1}[e.key];
    if(to!==undefined){e.preventDefault();items[to].focus();}
  };
  document.addEventListener("pointerdown",e=>{if(menuTarget && !menu.contains(e.target))closeMenu(false);});
  window.addEventListener("resize",()=>closeMenu());
  async function refresh() {
    const version=++listVersion;
    const items=await layout.request("/api/research/projects");
    if(version===listVersion){projects=items;render();}
  }
  function setProjects(items,id,config){
    listVersion++;projects=items;
    if(id && config){
      if(config.revision!==configs.get(id)?.revision)signature="";
      configs.set(id,config);
    }
    render();
  }
  SciProjectSidebar={render,refresh,setProjects};
  document.getElementById("new-project").onclick=()=>openEditor(null);
  window.addEventListener("sci:modules",e=>{
    if(e.detail.project){pending.delete(e.detail.project);configs.set(e.detail.project,e.detail.state);}
    else {pending.clear();configs.clear();}
    signature="";render();
  });
  if(document.body.dataset.workspaceSurface!=="research")refresh().catch(error=>{tree.textContent=error.message;});
  return SciProjectSidebar;
}
