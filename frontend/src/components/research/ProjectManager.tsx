import { useEffect, useState } from "react";
import { Menu } from "@base-ui/react/menu";
import { Archive, ChevronRight, Ellipsis, Pencil, Plus } from "lucide-react";
import { ApiError, requestJSON } from "@/bridge/api-client";
import { navigate, withModernQuery } from "@/bridge/router";
import type { ResearchProject } from "@/bridge/studio-api";
import { normalizeProjectColor, ProjectBadge } from "@/components/research/ProjectBadge";
import { ProjectEditorDialog } from "@/components/research/ProjectEditorDialog";
import { isOpen, useProjectSummary, type ProjectSummaryProps } from "@/components/research/ProjectSummary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";

interface ProjectManagerProps extends ProjectSummaryProps {
  onProjectChange: (project: ResearchProject, archived: boolean) => void;
  onRetry: () => void;
}

// Three chart plates from the project management mockup. Only the badge carries project identity.
function ProjectCover({project, index}: {project: ResearchProject; index: number}) {
  const color = normalizeProjectColor(project.colorHex || project.color);
  return <div className="relative h-[108px] overflow-hidden border-b border-line" aria-hidden="true"
    style={{ background: `color-mix(in srgb, ${color} 12%, var(--bg-subtle))`, color: `color-mix(in srgb, ${color} 76%, var(--ink-strong))` }}>
    <svg viewBox="0 0 360 148" preserveAspectRatio="xMidYMid slice" className="block h-full w-full"
      fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
      <g strokeWidth=".7" opacity=".2">
        {Array.from({length: 17}, (_, i) => <path key={i} d={`M${(i+1)*20} 0V148`} />)}
        {Array.from({length: 8}, (_, i) => <path key={i} d={`M0 ${(i+1)*18}H360`} />)}
      </g>
      {index % 3 === 0 ? <>
        <path d="M35 130C104 100 123 84 180 89S263 122 338 94" opacity=".25" />
        <path d="M35 118C105 87 122 69 181 73S266 101 338 76" opacity=".4" />
        <path d="M33 105C96 76 124 43 179 47S272 79 341 52" opacity=".55" />
        <path d="M35 94C95 65 126 27 179 32S278 60 339 29" opacity=".7" />
        <path d="M217 28v54m-27-27h54" opacity=".65" strokeDasharray="3 5" />
        <circle cx="217" cy="55" r="13" opacity=".75" />
        {[[81,72],[116,47],[146,65],[180,44],[217,55],[264,66],[304,37],[242,112]].map(([x,y],i) =>
          <circle key={x} cx={x} cy={y} r={i%3 ? 1.35 : 2.35} opacity=".7" stroke="none" fill="currentColor" />)}
      </> : index % 3 === 1 ? <>
        {[28,48,68,89,113].map((rx,i) => <ellipse key={rx} cx="189" cy="74" rx={rx} ry={rx*.47}
          transform="rotate(-22 189 74)" opacity={.8-i*.1} />)}
        <path d="M46 110c48-5 75-63 124-52c35 8 69 58 140 18" opacity=".85" strokeDasharray="3 5" />
        {[[114,92],[189,74],[254,103],[224,36],[309,76],[88,54]].map(([x,y],i) =>
          <circle key={x} cx={x} cy={y} r={i%2 ? 2.6 : 1.5} opacity=".72" stroke="none" fill="currentColor" />)}
      </> : <>
        <path d="M115 20h111l27 25v82H115zm111 0v25h27" opacity=".65" />
        {[48,59,72,85,98,112].map((y,i) => <path key={y} d={`M131 ${y}h${i%3 ? 104 : 50}`} opacity={i ? .38 : .92} />)}
        <path d="M98 29H85v105h146v-7m46-66h33m-33 13h19m-19 13h25" opacity=".46" />
        <circle cx="271" cy="74" r="2.3" fill="currentColor" />
      </>}
    </svg>
    <span className="absolute top-3 left-3 grid size-10 place-items-center rounded-[10px] border border-line bg-elevated shadow-xs">
      <ProjectBadge size={28} colorHex={color} badgeLabel={project.badgeLabel} badgeShape={project.badgeShape} />
    </span>
  </div>;
}

const menuItem = "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm data-highlighted:bg-subtle";

export function ProjectManager(props: ProjectManagerProps) {
  const { locale, projects, tasksByProject, projectsReady, failedTaskProjects, loadError, papersReady,
    onCreateProject, onProjectChange, onRetry } = props;
  const en = locale === "en";
  const { checkbox, countLabel, error: taskError, paperCounts } = useProjectSummary(props);
  const [editing, setEditing] = useState<ResearchProject>();
  const [archiving, setArchiving] = useState<ResearchProject>();
  const [archived, setArchived] = useState<ResearchProject[]>([]);
  const [archiveFailed, setArchiveFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!projectsReady) return;
    const controller = new AbortController();
    void requestJSON<ResearchProject[]>("/api/research/projects?archived=1", {signal: controller.signal})
      .then(rows => {
        if (controller.signal.aborted) return;
        setArchived(rows);
        setArchiveFailed(false);
      })
      .catch(() => { if (!controller.signal.aborted) setArchiveFailed(true); });
    return () => controller.abort();
  }, [projects, projectsReady]);

  async function changeArchive(project: ResearchProject, archive: boolean) {
    if (saving || !project.revision) return;
    setSaving(true);
    setError("");
    const endpoint = "/api/research/projects/" + encodeURIComponent(project.id);
    try {
      if (archive) {
        await requestJSON<void>(endpoint + "?revision=" + project.revision, {method: "DELETE"});
        setArchiving(undefined);
        onProjectChange(project, true);
      } else {
        const restored = await requestJSON<ResearchProject>(endpoint + "/restore", {method: "POST", body: {revision: project.revision}});
        setArchived(previous => previous.filter(p => p.id !== project.id));
        onProjectChange(restored, false);
      }
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 409 || cause.status === 404)) {
        // The confirmed revision is no longer usable. Review the refreshed row before retrying.
        setArchiving(undefined);
        onRetry();
        setError(en ? `${cause.message} Check the latest project details before trying again.`
          : `${cause.message}。请核对最新项目信息后再操作。`);
        return;
      }
      setError(cause instanceof Error ? cause.message : en ? "Could not update project." : "项目更新失败。");
    } finally {
      setSaving(false);
    }
  }

  return <div className="mx-auto grid w-full max-w-[1320px] grid-cols-1 @container gap-5 px-4 py-5 sm:px-7 sm:py-7">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="font-reading text-[26px] font-semibold tracking-tight text-ink-strong">{en ? "Projects" : "项目管理"}</h1>
        <CardDescription>{countLabel(projectsReady ? projects.length : undefined, "个项目", "project")}</CardDescription>
      </div>
      <Button variant="primary" onClick={onCreateProject}><Plus size={16} aria-hidden="true" />{en ? "New Project" : "新建项目"}</Button>
    </header>

    {(loadError || archiveFailed || failedTaskProjects.size > 0) && <div className="flex items-center gap-3 text-sm text-ink-muted" role="status">
      {en ? "Some project data could not be refreshed." : "部分项目数据未能刷新。"}
      <Button size="sm" onClick={onRetry}>{en ? "Retry" : "重试"}</Button>
    </div>}
    {taskError && <p role="alert" className="text-sm text-danger">{taskError}</p>}
    {error && !archiving && <p role="alert" className="text-sm text-danger">{error}</p>}
    <div className="grid min-w-0 grid-cols-1 gap-4 @min-[552px]:grid-cols-2 @min-[860px]:grid-cols-3">
      {projects.map((project, index) => {
        const href = "/research?project=" + encodeURIComponent(project.id);
        const pending = failedTaskProjects.has(project.id) ? undefined : tasksByProject.get(project.id)?.filter(isOpen);
        const updatedAt = project.updatedAt || "";
        return <Card key={project.id} aria-label={project.name} className="flex min-w-0 flex-col overflow-hidden p-0">
          <ProjectCover project={project} index={index} />
          <div className="flex min-w-0 flex-1 flex-col gap-2 p-4">
            <CardTitle className="text-[20px] leading-tight wrap-anywhere">{project.name}</CardTitle>
            <CardDescription className="mt-0 line-clamp-2 min-h-[3em] text-[13px] leading-normal wrap-anywhere">
              {project.description?.trim() || (en ? "No project description yet." : "暂未填写项目简介。")}
            </CardDescription>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
              <span>{countLabel(papersReady ? paperCounts.get(project.id) ?? 0 : undefined, "篇文献", "paper")}</span>
              {Number.isFinite(Date.parse(updatedAt)) && <time dateTime={updatedAt}>
                {en ? "Updated " : "更新于 "}{new Date(updatedAt).toLocaleDateString(locale)}
              </time>}
            </div>
            <div className="mt-1 flex-1 space-y-1 rounded-md border border-line bg-subtle px-3 py-2">
              <a href={withModernQuery(href + "&view=tasks")} className="flex items-center justify-between gap-2 rounded-sm text-ink-muted hover:text-ink-strong">
                <Badge variant={pending?.length ? "warning" : "neutral"} className="text-xs font-semibold">
                  {countLabel(pending?.length, "项待办", "open task")}
                </Badge>
                <ChevronRight aria-hidden="true" size={15} />
              </a>
              {pending && (pending.length ? <ul>
                {pending.slice(0, 2).map(task => <li key={task.id}>{checkbox(project, task, true)}</li>)}
              </ul> : <p className="text-sm text-ink-muted">{en ? "No pending tasks." : "暂无待办事项。"}</p>)}
            </div>
          </div>
          <footer className="flex items-center justify-between gap-2 border-t border-line px-4 py-2">
            <Button size="sm" onClick={() => navigate(href)}>{en ? "Open project" : "打开项目"}</Button>
            <Menu.Root modal={false} disabled={saving || !project.revision || !projectsReady}>
              <Menu.Trigger render={<Button variant="ghost" size="icon" />} aria-label={en ? `Manage ${project.name}` : `管理项目 ${project.name}`}>
                <Ellipsis size={18} aria-hidden="true" />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner side="top" align="end" sideOffset={4} className="z-20">
                  <Menu.Popup className="min-w-32 rounded-md border border-line bg-elevated p-1 text-ink shadow-md">
                    <Menu.Item className={menuItem} onClick={() => { setError(""); setEditing(project); }}>
                      <Pencil size={14} aria-hidden="true" />{en ? "Edit" : "编辑"}
                    </Menu.Item>
                    <Menu.Item className={menuItem} onClick={() => { setError(""); setArchiving(project); }}>
                      <Archive size={14} aria-hidden="true" />{en ? "Archive" : "归档"}
                    </Menu.Item>
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          </footer>
        </Card>;
      })}
    </div>
    {projectsReady && !projects.length && <CardDescription>{en ? "No active projects." : "暂无进行中的项目。"}</CardDescription>}
    {archived.length > 0 && <details className="min-w-0 rounded-[10px] border border-line bg-elevated px-4 py-3">
      <summary className="cursor-pointer text-sm font-semibold">{en ? "Archived projects" : "已归档项目"} ({archived.length})</summary>
      <ul className="mt-2 divide-y divide-line">
        {archived.map(project => <li key={project.id} className="flex items-center justify-between gap-3 py-2 text-sm">
          <span className="truncate">{project.name}</span>
          <Button size="sm" disabled={saving || !project.revision} onClick={() => void changeArchive(project, false)}>
            {en ? "Restore project" : "恢复项目"}
          </Button>
        </li>)}
      </ul>
    </details>}
    <ProjectEditorDialog open={!!editing} locale={locale} project={editing} onOpenChange={open => { if (!open) setEditing(undefined); }}
      onConflict={onRetry} onSaved={project => onProjectChange(project, false)} />
    <Dialog open={!!archiving} onOpenChange={open => { if (!open && !saving) { setArchiving(undefined); setError(""); } }}>
      <DialogContent title={en ? "Archive project" : "归档项目"} closeLabel={en ? "Close" : "关闭"} footer={<>
        <DialogClose render={<Button disabled={saving}>{en ? "Cancel" : "取消"}</Button>} />
        <Button variant="primary" disabled={saving} onClick={() => archiving && void changeArchive(archiving, true)}>{en ? "Archive" : "归档"}</Button>
      </>}>
        <p className="wrap-anywhere text-sm">{en ? `Archive “${archiving?.name}”? Its local folder will be kept.`
          : `归档「${archiving?.name}」？本地文件夹会保留。`}</p>
        {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      </DialogContent>
    </Dialog>
  </div>;
}
