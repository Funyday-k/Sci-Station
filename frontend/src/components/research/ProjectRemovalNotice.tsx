import type { ResearchPaper } from "@/bridge/research-api";
import type { ResearchProject } from "@/bridge/studio-api";

function removedSettings(paper: ResearchPaper, id: string) {
  const core = !!paper.core_project_ids?.includes(id);
  if (!core && !paper.project_ids?.includes(id)) return null;
  const link = paper.project_links?.[id];
  return { core, folder: link?.folder_path?.trim() || "", pinned: !!link?.is_pinned,
    order: link?.sort_order ?? null, uses: link?.use_for ?? [] };
}

export function sameProjectRemovalSettings(before: ResearchPaper, after: ResearchPaper, ids: readonly string[]) {
  return ids.every(id => JSON.stringify(removedSettings(before, id)) === JSON.stringify(removedSettings(after, id)));
}

export function ProjectRemovalNotice({ en, papers, projectIds, projects }: {
  en: boolean;
  papers: readonly ResearchPaper[];
  projectIds: readonly string[];
  projects: readonly ResearchProject[];
}) {
  const impacts = projectIds.flatMap(id => {
    const affected = papers.flatMap(paper => {
      const settings = removedSettings(paper, id);
      return settings ? [settings] : [];
    });
    if (!affected.length) return [];
    const losses = [
      { count: affected.filter(link => link.core).length, label: en ? "Core paper marks" : "核心文献标记" },
      { count: affected.filter(link => link.folder).length, label: en ? "Project folder assignments" : "项目内文件夹归类" },
      { count: affected.filter(link => link.pinned).length, label: en ? "Pins" : "置顶" },
      { count: affected.filter(link => link.order !== null).length, label: en ? "Custom order settings" : "自定义顺序" },
      { count: affected.filter(link => link.uses.length).length, label: en ? "Use-for settings" : "用途设置" },
    ].filter(({ count }) => count > 0);
    return [{ id, name: projects.find(project => project.id === id)?.name || id, count: affected.length, losses }];
  });
  if (!impacts.length) return null;
  return <div role="status" className="mt-3 space-y-1.5 border-t border-line pt-2 text-sm [overflow-wrap:anywhere]">
    {impacts.map(({ id, name, count, losses }) => <div key={id} className="space-y-1">
      <p className="font-medium text-ink-strong">
        {en ? `Remove ${count} ${count === 1 ? "paper" : "papers"} from “${name}”` : `从「${name}」移出 ${count} 篇文献`}
      </p>
      {losses.length > 0 && <p className="text-ink-muted">
        {en ? "Project settings removed" : "同时清除本项目内的设置"}
        {" · "}{losses.map(({ count, label }) => `${label} × ${count}`).join(" · ")}
      </p>}
    </div>)}
  </div>;
}
