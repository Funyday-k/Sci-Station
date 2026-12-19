import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError } from "@/bridge/api-client";
import { paperIdentifiers, patchPaperMetadata, previewPaperSource, type SourcePreview } from "@/bridge/paper-metadata";
import { fetchPaperDetail, type ResearchPaper } from "@/bridge/research-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { useSpaLeaveGuard } from "@/bridge/router";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { PaperMetadataForm } from "./PaperMetadataForm";
import { validPaperDate } from "./paperDates";
import { keys, metadataChanges, metadataLabels, paperValue, projectChoice, type Draft, type ProjectChoice } from "./paperMetadataFields";

export type ReviewMetadataWrite = (paper: ResearchPaper, changes: Record<string, unknown>) => string | undefined;

interface Props {
  action: "editMetadata" | "updateSource";
  en: boolean;
  paper: ResearchPaper;
  projects?: readonly ResearchProject[];
  onClose: () => void;
  onChange: (updated: ResearchPaper) => void;
  onBeforeSave?: ReviewMetadataWrite;
}

export function PaperMetadataDialog({ action, paper, projects = [], en, onClose, onChange, onBeforeSave }: Props) {
  const source = action === "updateSource";
  const [base, setBase] = useState(paper);
  const [draft, setDraft] = useState<Draft>({});
  const [choices, setChoices] = useState<Record<string, ProjectChoice>>({});
  const [preview, setPreview] = useState<SourcePreview>();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState<"lookup" | "save" | null>(null);
  const [confirm, setConfirm] = useState<{ retry?: () => void } | null>(null);
  const [approvedLeave, setApprovedLeave] = useState<(() => void) | null>(null);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<ResearchPaper>();
  const abort = useRef<AbortController | null>(null);
  const conflictNotice = useRef<HTMLDivElement>(null);
  const form = useId();
  const manual = metadataChanges(base, draft, choices);
  const changed = source ? selected.length > 0 : Object.keys(manual).length > 0;
  const guarded = !approvedLeave && (busy === "save" || (!source && changed));
  const requestLeave = useCallback((retry: () => void) => {
    if (busy !== "save") setConfirm(previous => previous?.retry ? previous : { retry });
    return false;
  }, [busy]);
  useSpaLeaveGuard(guarded ? requestLeave : null, true);
  const available = paperIdentifiers(base);
  const differences = keys.filter(key => preview && key in preview.fields);
  const current = base.arxiv || base.arxiv_id;
  const text = (zh: string, english: string) => en ? english : zh;

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { if (conflict) conflictNotice.current?.focus(); }, [conflict]);
  useEffect(() => {
    if (!approvedLeave) return;
    // The router rechecks every remaining guard on the original navigation.
    setApprovedLeave(null);
    onClose();
    approvedLeave();
  }, [approvedLeave, onClose]);

  function reviewLatest(latest: ResearchPaper) {
    // Carry forward only explicit edits. Untouched fields must reflect newer
    // changes even within the same project's reading settings.
    const restored: Record<string, ProjectChoice> = {};
    for (const [id, local] of Object.entries(choices)) {
      const prior = projectChoice(base, id);
      const changedEntries = Object.entries(local).filter(([key, value]) => prior[key as keyof ProjectChoice] !== value);
      if (changedEntries.length) restored[id] = { ...projectChoice(latest, id), ...Object.fromEntries(changedEntries) };
    }
    setChoices(restored);
    setDraft(Object.fromEntries(Object.entries(draft).filter(([key]) => key in manual)));
    setBase(latest);
    setConflict(undefined);
    setPreview(undefined);
    setSelected([]);
    setError("");
  }

  function dismiss() {
    if (busy === "save") return;
    if (!source && changed) setConfirm(previous => previous ?? {});
    else onClose();
  }

  function discard() {
    const retry = confirm?.retry;
    if (retry) setApprovedLeave(() => retry);
    else onClose();
  }

  async function showConflict() {
    try {
      const latest = await fetchPaperDetail(base.id);
      if (latest.revision !== base.revision) {
        setConflict(latest);
        return;
      }
    } catch { /* Retain the draft if the record is temporarily unreadable. */ }
    setError(text("保存冲突。请检查标识符、引用键和当前版本。", "Check for duplicate identifiers, citation keys or a changed revision."));
  }

  async function lookup(identifier: string) {
    if (busy) return;
    setError("");
    setBusy("lookup");
    setPreview(undefined);
    setSelected([]);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const result = await previewPaperSource(base, identifier, controller.signal);
      if (controller.signal.aborted) return;
      setPreview(result);
      // Explicitly require an opt-in to overwrite existing bibliographic edits.
      setSelected(keys.filter(key => key in result.fields &&
        (result.required?.includes(key) || (!result.publication_group?.includes(key) && !paperValue(base, key)))));
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError && err.status === 409) await showConflict();
      else setError(text("未获得匹配的来源记录，请核对标识符后重试。", "No matching source record was available. Check the identifier and retry."));
    } finally {
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !changed || !base.revision || conflict || confirm) return;
    let changes = manual;
    if (source) {
      if (!preview) return;
      changes = { source_preview: preview.source_preview, source_update: preview.source_update,
        ...Object.fromEntries(differences.filter(key => selected.includes(key)).map(key => [key, preview.fields[key]])) };
    } else {
      if (changes.title === "") return setError(text("请输入标题。", "Enter a title."));
      for (const key of ["published_date", "source_updated_date"] as const) {
        if (changes[key] && !validPaperDate(String(changes[key]))) {
          return setError(metadataLabels[key][en ? 1 : 0] + text("须为有效日期，格式为 YYYY、YYYY-MM 或 YYYY-MM-DD。",
            " must be a valid YYYY, YYYY-MM or YYYY-MM-DD date."));
        }
      }
    }
    const blocked = onBeforeSave?.(base, changes);
    if (blocked) return setError(blocked);
    setError("");
    setBusy("save");
    try {
      const saved = await patchPaperMetadata(base, changes);
      onChange(saved);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        if (source && (err.payload as {code?: string} | null)?.code === "source_preview_expired") {
          setPreview(undefined);
          setSelected([]);
          setError(text("预览已失效，请重新查询来源。", "This preview has expired. Check the source again."));
        } else await showConflict();
      } else {
        setError(!en && err instanceof Error ? err.message : text("保存失败，已保留草稿。", "Save failed. Check the fields and try again. Your draft is retained."));
      }
    } finally {
      setBusy(null);
    }
  }

  const dialogTitle = source ? text("预览来源版本更新", "Preview source update") : text("编辑全部元数据", "Edit all metadata");
  return <Dialog open onOpenChange={open => { if (!open) dismiss(); }}>
    <DialogContent title={dialogTitle} closeLabel={text("关闭", "Close")} className="w-[min(620px,calc(100vw-32px))]"
      footer={<>
        <div className="min-w-0 text-xs text-ink-muted">
          {confirm && <span role="alert">{text("放弃未保存的修改？", "Discard unsaved changes?")}</span>}
          {error && !confirm && <span role="alert" className="text-danger [overflow-wrap:anywhere]">{error}</span>}
          {busy && <span role="status">{busy === "save" ? text("正在保存…", "Saving…") : text("正在查询来源…", "Checking source…")}</span>}
        </div>
        <div className="flex shrink-0 gap-2">
          {confirm ? <>
            <Button onClick={() => setConfirm(null)}>{text("继续编辑", "Keep editing")}</Button>
            <Button variant="danger" onClick={discard}>{text("放弃修改", "Discard")}</Button>
          </> : <>
            <Button disabled={busy === "save"} onClick={dismiss}>{text("取消", "Cancel")}</Button>
            {source && preview && !differences.length ? <Button variant="primary" onClick={onClose}>{text("完成", "Done")}</Button> :
              <Button type="submit" form={form} variant="primary" disabled={!changed || !!busy || !base.revision || !!conflict}>
                {source ? text("应用所选更新", "Apply selected updates") : text("保存修改", "Save changes")}
              </Button>}
          </>}
        </div>
      </>}>
      {conflict && <div ref={conflictNotice} tabIndex={-1} role="alert" className="mb-3 space-y-2 text-sm">
        <p>{text("文献已在别处更新。请核对最新记录。", "This paper changed elsewhere. Review the latest record.")}</p>
        <p className="[overflow-wrap:anywhere]">{conflict.title}</p>
        {!source && keys.filter(key => key in manual && paperValue(base, key) !== paperValue(conflict, key)).map(key =>
          <p key={key} className="whitespace-pre-wrap [overflow-wrap:anywhere]">{metadataLabels[key][en ? 1 : 0]} · {paperValue(conflict, key) || "—"}</p>)}
        {!source && projects.filter(({id}) => choices[id] && JSON.stringify(projectChoice(base, id)) !== JSON.stringify(projectChoice(conflict, id)))
          .map(({id, name}) => {
            const latest = projectChoice(conflict, id);
            return <p key={id} className="[overflow-wrap:anywhere]">{name} · {[
              latest.member ? text("已关联", "Linked") : text("已移出", "Unlinked"),
              latest.core && text("核心文献", "Core"), latest.pinned && text("置顶", "Pinned"),
              latest.folder, latest.order, latest.purposes,
            ].filter(Boolean).join(" · ")}</p>;
          })}
        <Button onClick={() => reviewLatest(conflict)}>{source ? text("加载最新记录并重新选择来源", "Reload to choose a source") :
            text("保留草稿，核对最新记录", "Keep edits and review latest")}</Button>
      </div>}
      <form id={form} onSubmit={save}>
        <fieldset disabled={!!busy || !!confirm || !!conflict} className="min-w-0 space-y-3 text-sm">
          {source && <>
            <p className="font-medium text-ink-strong [overflow-wrap:anywhere]">{base.title}</p>
            {!available.length ? <p>{text("请先在元数据中填写 DOI、arXiv 或 INSPIRE 编号。", "Add a DOI, arXiv or INSPIRE ID to the metadata first.")}</p> :
              <div className="flex flex-wrap items-center gap-2">
                {available.map(item => <Button key={item.identifier} size="sm" title={item.identifier}
                  onClick={() => void lookup(item.identifier)}>{text("查询 ", "Check ") + item.label}</Button>)}
              </div>}
            {preview && <>
              <p className="text-ink-muted [overflow-wrap:anywhere]">{preview.source} · {preview.source_update}
                {preview.fields.arxiv && <> · {current || "—"} → {preview.fields.arxiv}</>}</p>
              {!differences.length ? <p>{text("文献元数据与可用版本一致。", "The available source matches this record.")}</p> :
                <fieldset className="min-w-0 space-y-2">
                  <legend className="mb-2 font-medium">{text("选择要应用的字段", "Choose fields to apply")}</legend>
                  {!!preview.publication_group?.length && <p className="text-xs text-ink-muted">
                    {text("为保持引用年份与正式出版信息一致，标记为“出版信息”的字段会一起选择。",
                      "Fields labeled “Publication” are selected together to keep the citation year and publication details consistent.")}
                  </p>}
                  {differences.map(key => <label key={key} className="flex min-w-0 items-start gap-2 rounded-md border border-line p-2">
                    <input type="checkbox" className="mt-1 accent-accent" aria-label={metadataLabels[key][en ? 1 : 0]}
                      checked={selected.includes(key)} disabled={preview.required?.includes(key)}
                      onChange={e => {
                        const group = preview.publication_group?.includes(key) ? preview.publication_group : [key];
                        setSelected(e.target.checked ? [...selected, ...group] : selected.filter(item => !group.includes(item)));
                      }} />
                    <span className="grid min-w-0 gap-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                      <strong>{metadataLabels[key][en ? 1 : 0]}{preview.required?.includes(key) && text(" · 版本关联", " · Version-linked")}
                        {preview.publication_group?.includes(key) && text(" · 出版信息", " · Publication")}</strong>
                      <span className="text-xs text-ink-muted">{text("当前　", "Current  ")}{paperValue(base, key) || "—"}</span>
                      <ins className="text-ink-strong no-underline">{paperValue(preview.fields, key) ?
                        text("来源　", "Source  ") + paperValue(preview.fields, key) :
                        text("清空旧值（新版本未提供）", "Clear previous value (not supplied for this version)")}</ins>
                    </span>
                  </label>)}
                </fieldset>}
            </>}
          </>}
          {!source && <PaperMetadataForm paper={base} en={en} projects={projects} draft={draft} onDraft={setDraft}
            choices={choices} onChoices={setChoices} />}
          {(base.has_pdf || base.markdown_source?.available) && <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
            {base.has_pdf && <>PDF · {base.pdf_arxiv || text("版本未知", "Version unknown")} · </>}
            {text("仅修改元数据，保留本地原件、批注和阅读位置。", "Only metadata changes. Local files, annotations and reading position are retained.")}
          </p>}
        </fieldset>
      </form>
    </DialogContent>
  </Dialog>;
}
