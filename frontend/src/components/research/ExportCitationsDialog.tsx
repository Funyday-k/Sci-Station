import { useEffect, useRef, useState } from "react";
import { exportCitations, readCitationPreferences, type CitationFormat } from "@/bridge/paper-citations";
import type { ResearchPaper } from "@/bridge/research-api";
import { FormatOptions } from "@/components/settings/CitationKeySettings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { citationExportError, useLibraryExport } from "./useLibraryExport";

interface ExportProps {
  en: boolean;
  papers: readonly ResearchPaper[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ExportCitationsDialog({ en, papers, open, onOpenChange }: ExportProps) {
  const [format, setFormat] = useState<CitationFormat>(() => readCitationPreferences().format);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const { status, setNotice } = useLibraryExport(en);
  useEffect(() => {
    if (open) {
      setFormat(readCitationPreferences().format);
      setError("");
      setSaving(false);
    }
    return () => { pending.current?.abort(); pending.current = null; };
  }, [open]);

  async function save() {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setSaving(true);
    setError("");
    try {
      const result = await exportCitations(papers, format, request.signal);
      if (request.signal.aborted || result === "cancelled") return;
      setNotice(result === "saved" ? en ? "References saved" : "引用已保存" : en ? "Download started" : "已开始下载");
      onOpenChange(false);
    } catch (err) {
      if (request.signal.aborted) return;
      setError(citationExportError(err, en, en ? "Could not export references. Please retry." : "无法导出引用，请重试。"));
    } finally {
      if (pending.current === request) { pending.current = null; setSaving(false); }
    }
  }
  const missing = !papers.length || papers.some(p => !p.id || !p.revision);
  return <>
    <Dialog open={open} onOpenChange={next => { if (!saving) onOpenChange(next); }}>
      <DialogContent title={en ? "Export references · " + papers.length : "导出引用 · " + papers.length + " 篇"}
        closeLabel={en ? "Close" : "关闭"} footer={<>
          <Button variant="ghost" disabled={saving} onClick={() => onOpenChange(false)}>{en ? "Cancel" : "取消"}</Button>
          <Button variant="primary" disabled={missing || saving} onClick={() => void save()}>
            {saving ? en ? "Exporting…" : "正在导出…" : en ? "Export" : "导出"}
          </Button>
        </>}>
        <label className="settings-row">
          <span>{en ? "Export format" : "导出格式"}</span>
          <select className="settings-input" value={format} disabled={saving}
            onChange={e => { setFormat(e.target.value as CitationFormat); setError(""); }}>
            <FormatOptions />
          </select>
        </label>
        <p className="mt-2 text-sm text-ink-muted">{en ? "Uses current library metadata and saved citation keys." : "使用当前库内元数据和已保存的引用键。"}</p>
        {(error || missing) && <p role="alert" className="mt-2 text-sm text-danger">{error || (en ? "Refresh the selection." : "请刷新所选文献。")}</p>}
      </DialogContent>
    </Dialog>
    {status}
  </>;
}
