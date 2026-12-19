import { useEffect, useId, useRef, useState } from "react";
import { Copy, Download, Pencil } from "lucide-react";
import { ApiError } from "@/bridge/api-client";
import { fetchPaperDetail, type ResearchPaper } from "@/bridge/research-api";
import {
  citationFormats, citekeyMode, previewCitations, saveCitation, saveCitekey,
  type CitationPreview, type CitationSource, type PreviewFormat,
} from "@/bridge/paper-citations";
import { FormatOptions, useCitationPreferences } from "@/components/settings/CitationKeySettings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { copyPaperText } from "./useLibraryExport";

export { CitationSettingsButton } from "@/components/settings/CitationKeySettings";

interface ReferenceProps {
  en: boolean;
  paper: ResearchPaper & { inspire_id?: string };
  expanded?: boolean;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onChange: (paper: ResearchPaper) => void;
}

function CitationKeyEditor({ en, paper, busy, onChange, onBusy, suggestion, onClose }: ReferenceProps & {
  suggestion?: string;
  onClose: (saved: boolean) => void;
}) {
  const form = useId();
  const [draft, setDraft] = useState(paper.citekey || suggestion || "");
  const [baseline, setBaseline] = useState(paper.revision);
  const [error, setError] = useState("");
  const key = draft.trim();
  const valid = /^[\p{L}\p{N}_:.+/\-]{1,160}$/u.test(key);
  const locked = !valid || !paper.revision || key === paper.citekey || busy;

  async function submit() {
    if (locked || !paper.revision) return;
    const stale = en ? "The paper was updated. Review the saved key and your draft before saving again."
      : "文献已更新，请核对当前引用键和草稿后再保存。";
    if (paper.revision !== baseline) {
      setBaseline(paper.revision);
      setError(stale);
      return;
    }
    setError("");
    onBusy(true);
    try {
      onChange(await saveCitekey(paper.id, paper.revision, key));
      onClose(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        try {
          const fresh = await fetchPaperDetail(paper.id);
          if (fresh.revision === baseline) {
            setError(en ? "This citation key is already used by another paper." : "这个引用键已被其他文献使用。");
          } else {
            setBaseline(fresh.revision);
            onChange(fresh);
            setError(stale);
          }
        } catch {
          setError(en ? "Reopen the paper to check its current key." : "请重新打开文献，核对当前引用键。");
        }
      } else setError(en ? "Could not save this key. Please retry." : "无法保存引用键，请重试。");
    } finally {
      onBusy(false);
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(false); }}>
    <DialogContent title={en ? "Edit citation key" : "修改引用键"} closeLabel={en ? "Close" : "关闭"} footer={<>
      <Button variant="ghost" disabled={busy} onClick={() => onClose(false)}>{en ? "Cancel" : "取消"}</Button>
      <Button variant="primary" type="submit" form={form} disabled={locked}>{en ? "Save citation key" : "保存引用键"}</Button>
    </>}>
      <form id={form} className="space-y-3 text-sm [overflow-wrap:anywhere]" onSubmit={e => { e.preventDefault(); void submit(); }}>
        <p className="text-ink-muted">{en ? "Saved key" : "当前引用键"} <code>{paper.citekey || (en ? "None" : "未设置")}</code></p>
        <label className="block">
          {en ? "Citation key" : "引用键"}
          <input className="settings-input mt-1 w-full font-mono" autoFocus required value={draft} spellCheck={false}
            aria-invalid={!valid} disabled={busy} onChange={e => { setDraft(e.target.value); setError(""); }} />
        </label>
        {!valid && <p role="alert" className="text-danger">{en
          ? "Use 1–160 letters, digits or _ : . + / - without spaces."
          : "请输入 1–160 个字母、数字或 _ : . + / - ，不能包含空格。"}</p>}
        {suggestion && <Button size="sm" className="h-auto max-w-full py-1 whitespace-normal" disabled={busy || suggestion === key}
          onClick={() => { setDraft(suggestion); setError(""); }}>
          {en ? "Use default" : "使用默认命名"} · {suggestion}
        </Button>}
        <p className="text-xs text-ink-muted">{en ? "Existing citations in files and the workspace bibliography will keep their old keys."
          : "已有文件中的引用和工作区书目会保留原键。"}</p>
        {error && <p role="alert" className="text-danger">{error}</p>}
      </form>
    </DialogContent>
  </Dialog>;
}

export function PaperReferences(props: ReferenceProps) {
  const { paper, en, busy, expanded = true } = props;
  const { id, revision } = paper;
  const preferences = useCitationPreferences();
  const mode = citekeyMode(preferences);
  const [format, setFormat] = useState<PreviewFormat>(preferences.format);
  const [source, setSource] = useState<CitationSource>("library");
  const [preview, setPreview] = useState<CitationPreview>();
  const [editing, setEditing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const previewNode = useRef<HTMLTextAreaElement>(null);
  const lookup = useRef<AbortController | null>(null);
  const exporting = useRef<AbortController | null>(null);
  const ready = expanded && !!revision;
  const selected = ready && preview?.revision === revision && preview?.source === source ? preview : undefined;
  const text = selected?.formats[format];
  const original = en ? "Original BibTeX" : "原始 BibTeX";
  const label = format === "original" ? original : citationFormats[format];

  function load(next: CitationSource) {
    if (!revision || !ready) return;
    lookup.current?.abort();
    const request = new AbortController();
    lookup.current = request;
    setSource(next);
    setFailed(false);
    setNotice("");
    setPreview(undefined);
    setFormat(value => value === "original" ? "bibtex" : value);
    void previewCitations(id, revision, next, mode, request.signal).then(
      data => { if (!request.signal.aborted) setPreview(data); },
      () => { if (!request.signal.aborted) setFailed(true); },
    );
  }

  // Mounting, folding and saving never send a paper identifier to a provider.
  // Only choosing a website or explicitly retrying its query does so.
  useEffect(() => {
    if (ready) load("library");
    return () => { lookup.current?.abort(); exporting.current?.abort(); };
  }, [id, revision, ready, mode]);
  useEffect(() => { setFormat(preferences.format); }, [preferences.format]);

  async function copy() {
    if (!text) return;
    try {
      await copyPaperText(text);
      setNotice(en ? label + " copied" : "已复制 " + label);
    } catch {
      previewNode.current?.select();
      setNotice(en ? "Select the preview and copy it manually." : "请选中预览文字后手动复制。");
    }
  }
  async function save() {
    if (!selected || !text || saving) return;
    const request = new AbortController();
    exporting.current = request;
    setSaving(true);
    setNotice("");
    try {
      const result = await saveCitation(id, selected, format, request.signal);
      if (result === "saved") setNotice(en ? "Reference saved" : "引用已保存");
      if (result === "download") setNotice(en ? "Download started" : "已开始下载");
    } catch (err) {
      if (!request.signal.aborted) setNotice(err instanceof ApiError && err.status === 409
        ? en ? "The paper changed. Reopen it to refresh the preview." : "文献已变化，请重新打开并核对预览。"
        : en ? "Could not save the citation." : "导出引用失败，请重试。");
    } finally {
      setSaving(false);
    }
  }
  const editLabel = en ? "Edit citation key" : "修改引用键";
  return <div className="min-w-0 space-y-2">
    <div className="grid min-w-0 grid-cols-2 gap-2">
      <label className="min-w-0 space-y-1">
        <span className="text-ink-muted">{en ? "Source" : "来源"}</span>
        <select aria-label={en ? "Citation source" : "引用来源"} className="settings-input block w-full min-w-0"
          value={source} disabled={!ready || saving} onChange={event => load(event.target.value as CitationSource)}>
          <option value="library">{en ? "Library" : "库内记录"}</option>
          {paper.inspire_id && <option value="inspire">INSPIRE</option>}
          {paper.doi && <option value="crossref">Crossref</option>}
          {(paper.arxiv_id || paper.arxiv) && <option value="arxiv">arXiv</option>}
        </select>
      </label>
      <label className="min-w-0 space-y-1">
        <span className="text-ink-muted">{en ? "Format" : "格式"}</span>
        <select aria-label={en ? "Citation format" : "引用格式"} className="settings-input block w-full min-w-0" value={format}
          disabled={saving} onChange={event => { setFormat(event.target.value as PreviewFormat); setNotice(""); }}>
          <FormatOptions />
          {selected?.formats.original && <option value="original">{original}</option>}
        </select>
      </label>
    </div>
    {!ready ? <p className="text-ink-muted">{en ? "No record revision available." : "缺少文献记录版本，无法加载引用。"}</p>
      : failed ? <div role="alert" className="text-danger">
          {en ? "Could not verify this citation source." : "无法核实该来源的引用信息。"}
          <Button variant="ghost" size="sm" onClick={() => load(source)}>{en ? "Retry" : "重试"}</Button>
        </div>
      : !selected ? <p role="status" className="text-ink-muted">{en ? "Loading citation…" : "正在加载引用…"}</p>
      : !text ? <p className="text-ink-muted">{en ? "Save a valid citation key to preview BibTeX." : "请先保存有效的引用键，再预览 BibTeX。"}</p>
      : <textarea ref={previewNode} aria-label={en ? "Citation preview" : "引用预览"} readOnly rows={5} value={text ?? ""}
          className="block w-full resize-y rounded-md bg-subtle px-2 py-1.5 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]" />}
    {format === "original" && <p className="text-xs text-ink-muted">{en
      ? "Retained source text. The original key and metadata may differ from this record."
      : "这是保留的来源原文，引用键和元数据可能与当前记录不同。"}</p>}
    {selected?.source_key && selected.source_key !== paper.citekey && <p className="text-xs text-ink-muted">
      {en ? "Source key" : "来源键"} <code>{selected.source_key}</code>
    </p>}
    <div className="flex min-w-0 items-center gap-1">
      <span className="shrink-0 text-ink-muted">{paper.citekey ? en ? "Citation key" : "引用键" : en ? "Suggested key" : "建议键"}</span>
      <code className="ml-auto min-w-0 text-ink-strong [overflow-wrap:anywhere]">
        {paper.citekey || selected?.suggested_key || (en ? "None" : "未设置")}
      </code>
      <Button variant="ghost" size="icon" className="size-7 shrink-0" title={editLabel} aria-label={editLabel}
        disabled={busy || !revision || saving} onClick={() => setEditing(true)}>
        <Pencil size={14} aria-hidden="true" />
      </Button>
    </div>
    {!paper.citekey && selected?.suggested_key && <p className="text-xs text-ink-muted">
      {en ? "This preview key has not been saved. Edit the key to confirm it." : "预览中的建议键尚未保存，可在修改引用键时确认。"}
    </p>}
    <div className="flex flex-wrap justify-end gap-1.5">
      <Button size="sm" variant="ghost" disabled={!text || !selected?.confirmations[format] || saving} onClick={() => void save()}>
        <Download size={14} aria-hidden="true" />{en ? "Export" : "导出"}
      </Button>
      <Button size="sm" disabled={!text || saving} onClick={() => void copy()}>
        <Copy size={14} aria-hidden="true" />{en ? "Copy " + label : "复制 " + label}
      </Button>
    </div>
    {notice && <p className="text-xs text-ink-muted" role="status">{notice}</p>}
    {editing && <CitationKeyEditor {...props} suggestion={selected?.suggested_key}
      onClose={saved => { setEditing(false); if (saved) setNotice(en ? "Citation key saved" : "引用键已保存"); }} />}
  </div>;
}
