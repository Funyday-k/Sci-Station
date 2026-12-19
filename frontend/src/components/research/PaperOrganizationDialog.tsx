import { useEffect, useId, useRef, useState } from "react";
import { fetchPaperDetail, fetchPapers, type ResearchPaper } from "@/bridge/research-api";
import type { PaperOrganizationMode, PaperOrganizationPatch } from "@/bridge/paper-organization-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { PaperTag } from "./PaperTag";
import { ProjectBadge } from "./ProjectBadge";
import { ProjectRemovalNotice, sameProjectRemovalSettings } from "./ProjectRemovalNotice";

export type { PaperOrganizationPatch };
export type PaperOrganizationIntent = "add" | "remove" | "manage";

interface OrganizationDialogProps {
  en: boolean;
  mode: PaperOrganizationMode;
  intent?: PaperOrganizationIntent;
  papers: ResearchPaper[];
  allTags: string[];
  projects: readonly ResearchProject[];
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onRenameComplete?: (rename: NonNullable<PaperOrganizationPatch["rename"]>, sourceRemains: boolean) => void;
  onApply: (patch: PaperOrganizationPatch, records: ResearchPaper[]) => Promise<Set<string> | undefined>;
}

export function PaperOrganizationDialog(props: OrganizationDialogProps) {
  return props.mode === "tags" && props.intent === "manage"
    ? <WorkspaceTags {...props} />
    : <PaperMemberships {...props} />;
}

function useOrganizationApply({ busy, onOpenChange, onApply, onRenameComplete, en, mode }: OrganizationDialogProps) {
  const [saving, setSaving] = useState(false);
  const [failures, setFailures] = useState<ResearchPaper[]>([]);
  const [error, setError] = useState("");
  const [completion, setCompletion] = useState("");
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const pending = busy || saving;

  async function submit(patch: PaperOrganizationPatch, records: ResearchPaper[]) {
    if (pending || completion || !records.length) return;
    setSaving(true);
    setError("");
    try {
      if (patch.rename && !failures.length) {
        const { to } = patch.rename;
        if ((await fetchPapers()).some(paper => paper.tags?.includes(to))) {
          if (active.current) setError(en ? "This tag name is already in use. Choose a new name." : "此标签名已被使用，请换一个名称。");
          return;
        }
        if (!active.current) return;
      }
      // A retry is explicit and recalculates changes against the current paper
      // records, including records outside the current project.
      const pendingReads = await Promise.allSettled(failures.map(paper => fetchPaperDetail(paper.id)));
      if (!active.current) return;
      const inaccessible: ResearchPaper[] = [];
      const targets = failures.length ? pendingReads.flatMap((outcome, index) => {
        if (outcome.status === "fulfilled" && outcome.value.id === failures[index].id) return [outcome.value];
        inaccessible.push(failures[index]);
        return [];
      }) : records;
      if (mode === "projects" && patch.remove.length && failures.length) {
        const reviewed = new Map(failures.map(paper => [paper.id, paper]));
        if (targets.some(paper => {
          const before = reviewed.get(paper.id);
          return !before || !sameProjectRemovalSettings(before, paper, patch.remove);
        })) {
          setFailures([...inaccessible, ...targets]);
          setError(en ? "Project settings changed. Review the updated impact before confirming removal."
            : "项目关联设置已变化。请核对更新后的影响，再确认移出。");
          return;
        }
      }
      const remaining = targets.length ? await onApply(patch, targets) : new Set<string>();
      if (!active.current || !remaining) return;
      const retry = [...inaccessible, ...targets.filter(paper => remaining.has(paper.id))];
      if (retry.length) {
        setFailures(retry);
        if (inaccessible.length) setError(en ? "Some records could not be reloaded." : "部分文献无法重新加载。");
        return;
      }
      if (patch.rename) {
        const rename = patch.rename;
        try {
          const latest = await fetchPapers();
          if (!active.current) return;
          const count = latest.filter(paper => paper.tags?.includes(rename.from)).length;
          onRenameComplete?.(rename, count > 0);
          if (count > 0) {
            setFailures([]);
            setCompletion(en ? `${count} ${count === 1 ? "paper still uses" : "papers still use"} “${rename.from}”. Review those papers to rename the remaining tags.`
              : `仍有 ${count} 篇文献使用「${rename.from}」。请核对后再处理这些文献。`);
            return;
          }
        } catch {
          if (active.current) {
            setFailures([]);
            setCompletion(en ? "The selected papers were updated. Could not check for remaining uses of the old tag."
              : "已更新审核过的文献，暂无法核实是否还有文献使用旧标签。");
          }
          return;
        }
      }
      onOpenChange(false);
    } catch {
      if (active.current) setError(en ? "Could not apply these changes. Try again." : "无法应用这些修改，请重试。");
    } finally {
      if (active.current) setSaving(false);
    }
  }

  return { pending, failures, error, completion, submit, close: (open: boolean) => { if (!open && !pending) onOpenChange(false); } };
}

function Feedback({ en, failures, error }: { en: boolean; failures: ResearchPaper[]; error: string }) {
  if (!failures.length && !error) return null;
  return <div role="alert" className="mt-3 space-y-1 text-sm text-danger">
    {failures.length > 0 && <>
      <p>{en ? "Review and retry the papers that could not be updated." : "请核对未能更新的文献，然后重试。"}</p>
      <ul className="list-disc space-y-1 pl-4">{failures.map(paper =>
        <li key={paper.id} className="break-words">{paper.title || paper.id}</li>)}</ul>
    </>}
    {error && <p>{error}</p>}
  </div>;
}

function DialogActions({ en, disabled, pending, confirm, form, danger }: {
  en: boolean; disabled: boolean; pending: boolean; confirm: string; form: string; danger?: boolean;
}) {
  return <div className="ml-auto flex flex-wrap justify-end gap-2">
    <DialogClose render={<Button disabled={pending} />}>{en ? "Cancel" : "取消"}</DialogClose>
    <Button type="submit" form={form} variant={danger ? "danger" : "primary"} disabled={disabled || pending}>
      {pending ? en ? "Applying…" : "正在应用…" : confirm}
    </Button>
  </div>;
}

function PaperMemberships(props: OrganizationDialogProps) {
  const { en, mode, intent = "manage", papers, allTags, projects } = props;
  const { pending, failures, error, submit, close } = useOrganizationApply(props);
  const [chosen, setChosen] = useState(new Map<string, boolean>());
  const [newTag, setNewTag] = useState("");
  const [workspaceTags, setWorkspaceTags] = useState<string[]>([]);
  const [workspaceTagsUnavailable, setWorkspaceTagsUnavailable] = useState(false);
  const form = useId();
  const isTag = mode === "tags";
  useEffect(() => {
    if (!isTag || intent !== "add") return;
    let active = true;
    void fetchPapers().then(rows => {
      if (active) setWorkspaceTags(rows.flatMap(paper => paper.tags ?? []));
    }).catch(() => {
      if (active) setWorkspaceTagsUnavailable(true);
    });
    return () => { active = false; };
  }, [isTag, intent]);
  const tags = Array.from(new Set([...allTags, ...workspaceTags, ...papers.flatMap(paper => paper.tags ?? [])]));
  const projectNames = new Map(projects.map(project => [project.id, project]));
  const projectIds = Array.from(new Set([...projectNames.keys(), ...papers.flatMap(paper => paper.project_ids ?? [])]));
  const members = isTag ? "tags" as const : "project_ids" as const;
  const choices = (isTag ? tags : projectIds).map(id => ({
    id,
    count: papers.filter(paper => paper[members]?.includes(id)).length,
  })).filter(({ id, count }) => {
    if (intent === "remove") return count > 0;
    const canAdd = isTag || projectNames.has(id);
    return intent === "add" ? canAdd && count < papers.length : canAdd || count > 0;
  });
  const actionLabel = intent === "add" ? isTag ? en ? "Add tags" : "添加标签" : en ? "Add to projects" : "加入项目"
    : intent === "remove" ? isTag ? en ? "Remove tags" : "移除标签" : en ? "Remove from projects" : "移出项目"
    : isTag ? en ? "Manage tags" : "管理标签" : en ? "Manage projects" : "管理项目";
  const sortedChoices = choices.sort((a, b) => (projectNames.get(a.id)?.name ?? a.id)
    .localeCompare(projectNames.get(b.id)?.name ?? b.id, en ? "en" : "zh-CN"));
  const add = sortedChoices.filter(({ id, count }) =>
    chosen.get(id) === true && count < papers.length && (isTag || projectNames.has(id))).map(item => item.id);
  const remove = sortedChoices.filter(({ id, count }) => chosen.get(id) === false && count > 0).map(item => item.id);
  const typed = newTag.trim();
  if (isTag && intent !== "remove" && typed) add.push(typed);
  const patch = { add, remove: remove.filter(value => !add.includes(value)) };
  return <Dialog open onOpenChange={close}>
    <DialogContent title={actionLabel} closeLabel={en ? "Close" : "关闭"}
      footer={<DialogActions en={en} pending={pending} disabled={!add.length && !remove.length}
        confirm={failures.length ? en ? "Retry" : "重试" : en ? "Apply" : "应用"} form={form} />}>
      <p className="mb-3 text-sm text-ink-muted">{en ? `${papers.length} selected` : `已选 ${papers.length} 篇文献`}</p>
      <form id={form} onSubmit={event => { event.preventDefault(); void submit(patch, papers); }}>
        <fieldset disabled={pending || failures.length > 0} className="min-w-0 space-y-2">
          {isTag && intent !== "remove" && <label className="grid gap-1 text-sm">
            {en ? "New tag" : "新标签"}
            <input className="settings-input w-full" value={newTag} maxLength={128} onChange={event => setNewTag(event.target.value)} />
          </label>}
          {workspaceTagsUnavailable && <p role="status" className="text-sm text-ink-muted">
            {en ? "Could not load tags from other projects." : "无法加载其他项目中的标签。"}
          </p>}
          {sortedChoices.map(({ id, count }) => {
            const project = projectNames.get(id);
            const choice = chosen.get(id);
            const checked = intent === "manage" ? choice ?? count === papers.length
              : intent === "add" ? choice === true : choice === false;
            const mixed = intent === "manage" && choice === undefined && count > 0 && count < papers.length;
            return <label key={id} className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 hover:bg-hover">
              <input type="checkbox" data-checkbox-role="selection" checked={checked}
                ref={node => { if (node) node.indeterminate = mixed; }}
                onChange={event => {
                  const value = event.target.checked;
                  setChosen(previous => {
                    const next = new Map(previous);
                    if (intent === "manage" || value) next.set(id, intent === "remove" ? false : value);
                    else next.delete(id);
                    return next;
                  });
                }} />
              <span className="flex min-w-0 flex-1 items-center gap-1.5 break-words">
                {isTag ? <PaperTag name={id} /> : <>
                  {project && <ProjectBadge size={20} colorHex={project.colorHex || project.color} badgeShape={project.badgeShape} badgeLabel={project.badgeLabel} />}
                  <span className="min-w-0 [overflow-wrap:anywhere]">{project?.name || id}</span>
                </>}
              </span>
              <span className="shrink-0 text-xs text-ink-muted tabular-nums">{count} / {papers.length}</span>
            </label>;
          })}
          {!sortedChoices.length && (!isTag || intent === "remove") && <p className="text-sm text-ink-muted">
            {en ? "No matching items." : "暂无可操作的条目。"}
          </p>}
        </fieldset>
      </form>
      {!isTag && <ProjectRemovalNotice en={en} papers={failures.length ? failures : papers} projectIds={patch.remove} projects={projects} />}
      <Feedback en={en} failures={failures} error={error} />
    </DialogContent>
  </Dialog>;
}

function WorkspaceTags(props: OrganizationDialogProps) {
  const { en } = props;
  const apply = useOrganizationApply(props);
  const [papers, setPapers] = useState<ResearchPaper[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryLoad, setRetryLoad] = useState(0);
  const [tag, setTag] = useState("");
  const [target, setTarget] = useState("");
  const [operation, setOperation] = useState<"rename" | "remove">("rename");
  const [review, setReview] = useState(false);
  const form = useId();

  useEffect(() => {
    let active = true;
    setLoadFailed(false);
    void fetchPapers().then(rows => { if (active) setPapers(rows); })
      .catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, [retryLoad]);

  const tags = Array.from(new Set(papers?.flatMap(paper => paper.tags ?? []))).sort((a, b) => a.localeCompare(b, en ? "en" : "zh-CN"));
  const selected = tag || tags[0] || "";
  const records = papers?.filter(paper => paper.tags?.includes(selected)) ?? [];
  const rename = operation === "rename";
  const name = target.trim();
  const duplicateName = rename && name !== selected && tags.includes(name);
  const canApply = records.length > 0 && (!rename || (!!name && name !== selected && !duplicateName));
  const confirm = apply.failures.length ? en ? "Retry" : "重试"
    : rename ? en ? "Rename tag" : "重命名标签"
    : review ? en ? "Remove tag from library" : "从全库移除标签"
    : en ? "Review removal" : "预览移除";

  return <Dialog open onOpenChange={apply.close}>
    <DialogContent title={en ? "Manage tags" : "管理标签"} closeLabel={en ? "Close" : "关闭"}
      footer={apply.completion
        ? <Button className="ml-auto" variant="primary" onClick={() => apply.close(false)}>{en ? "Done" : "完成"}</Button>
        : <DialogActions en={en} pending={apply.pending} confirm={confirm} form={form} disabled={!canApply} danger={review} />}>
      {apply.completion ? <p role="status" className="text-sm [overflow-wrap:anywhere]">{apply.completion}</p> : loadFailed ? <div className="space-y-2">
        <p role="alert" className="text-sm text-danger">{en ? "Could not load library tags." : "无法加载全库标签。"}</p>
        <Button onClick={() => setRetryLoad(value => value + 1)}>{en ? "Reload" : "重新加载"}</Button>
      </div> : !papers ? <p role="status">{en ? "Loading library tags…" : "正在加载全库标签…"}</p>
        : !tags.length ? <p className="text-sm text-ink-muted">{en ? "The library has no tags." : "文献库暂无标签。"}</p>
        : <form id={form} onSubmit={event => {
          event.preventDefault();
          if (!canApply || apply.pending) return;
          if (!rename && !review) { setReview(true); return; }
          const patch = rename ? { add: [], remove: [], rename: { from: selected, to: name } } : { add: [], remove: [selected] };
          void apply.submit(patch, records);
        }}>
          <fieldset className="space-y-3" disabled={apply.pending || !!apply.failures.length}>
            {!review && <>
              <label className="grid gap-1 text-sm">
                {en ? "Library tag" : "全库标签"}
                <select className="settings-input w-full" value={selected} onChange={event => setTag(event.target.value)}>
                  {tags.map(tag => <option key={tag} value={tag}>{tag}</option>)}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                {en ? "Action" : "操作"}
                <select className="settings-input w-full" value={operation}
                  onChange={event => setOperation(event.target.value === "rename" ? "rename" : "remove")}>
                  <option value="rename">{en ? "Rename" : "重命名"}</option>
                  <option value="remove">{en ? "Remove from library" : "从全库移除"}</option>
                </select>
              </label>
              {rename && <label className="grid gap-1 text-sm">
                {en ? "New tag name" : "新标签名"}
                <input className="settings-input w-full" required maxLength={128} value={target} aria-invalid={duplicateName || undefined}
                  onChange={event => setTarget(event.target.value)} />
                {duplicateName && <span role="alert" className="text-danger">
                  {en ? "This tag name is already in use. Choose a new name." : "此标签名已被使用，请换一个名称。"}
                </span>}
              </label>}
            </>}
            <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{rename
              ? en ? `${records.length} papers in the library use “${selected}”.` : `全库有 ${records.length} 篇文献使用「${selected}」。`
              : en ? `Remove “${selected}” from ${records.length} papers across the library.` : `从全库的 ${records.length} 篇文献移除「${selected}」。`}</p>
          </fieldset>
        </form>}
      <Feedback en={en} failures={apply.failures} error={apply.error} />
    </DialogContent>
  </Dialog>;
}
