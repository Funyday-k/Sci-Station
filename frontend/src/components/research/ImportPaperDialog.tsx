import { useState } from "react";
import { FileUp, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";

export function ImportPaperDialog({
  open,
  onOpenChange,
  projectId,
  locale,
  onImported,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  projectId?: string;
  locale: "zh-CN" | "en";
  onImported: (summary: string) => void;
}) {
  const isEn = locale === "en";
  const [identifierText, setIdentifierText] = useState("");
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [fetchPdf, setFetchPdf] = useState(true);
  const [lookupMetadata, setLookupMetadata] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState("");

  async function handleImport(event?: React.FormEvent) {
    event?.preventDefault();
    if (busy) return;
    const ids = identifierText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (!pdfFile && ids.length === 0) {
      setErrorText(
        isEn
          ? "Enter a DOI / arXiv ID / URL, or select a local PDF file."
          : "请输入 DOI / arXiv ID / 链接，或选择本地 PDF 文件。"
      );
      return;
    }

    setBusy(true);
    setErrorText("");
    try {
      if (pdfFile) {
        const meta: Record<string, unknown> = {
          skip_metadata_lookup: !lookupMetadata,
          ...(ids[0] ? { identifier: ids[0] } : {}),
          ...(projectId ? { project_id: projectId } : {}),
        };
        const form = new FormData();
        form.append("pdf", pdfFile);
        form.append("metadata", JSON.stringify(meta));
        const res = await fetch("/api/research/papers", {
          method: "POST",
          body: form,
          credentials: "same-origin",
        });
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        setIdentifierText("");
        setPdfFile(null);
        onOpenChange(false);
        onImported(isEn ? `Imported PDF: ${pdfFile.name}` : `已导入本地 PDF：${pdfFile.name}`);
        return;
      }

      let importedCount = 0;
      for (const item of ids) {
        const res = await fetch("/api/research/papers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            identifier: item,
            fetch_pdf: fetchPdf,
            allow_link_only: fetchPdf,
            skip_metadata_lookup: !lookupMetadata,
            ...(projectId ? { project_id: projectId } : {}),
          }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        importedCount++;
      }

      setIdentifierText("");
      onOpenChange(false);
      onImported(
        isEn
          ? `Imported ${importedCount} paper(s) into library.`
          : `已成功导入 ${importedCount} 篇文献至文献库。`
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : isEn ? "Import failed." : "导入失败。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={isEn ? "Import Paper" : "导入文献"}
        closeLabel={isEn ? "Close" : "关闭"}
        footer={
          <>
            <span className="text-[12px] text-ink-muted">
              {isEn ? "Supports DOI, arXiv ID, URL, or local PDF" : "支持 DOI、arXiv ID、链接或本地 PDF"}
            </span>
            <div className="flex items-center gap-2">
              <DialogClose
                render={
                  <Button variant="secondary" disabled={busy}>
                    {isEn ? "Cancel" : "取消"}
                  </Button>
                }
              />
              <Button
                variant="primary"
                disabled={busy || (!pdfFile && !identifierText.trim())}
                onClick={() => void handleImport()}
              >
                <Plus className="h-4 w-4" strokeWidth={1.7} aria-hidden="true" />
                <span>{busy ? (isEn ? "Importing…" : "导入中…") : isEn ? "Import" : "开始导入"}</span>
              </Button>
            </div>
          </>
        }
      >
        <form onSubmit={(e) => void handleImport(e)} className="space-y-4">
          <label className="block space-y-1.5 text-[12.5px] font-medium text-ink-muted">
            <span>{isEn ? "DOI / arXiv ID / URL (one per line)" : "DOI / arXiv ID / 论文链接（可每行一条批量导入）"}</span>
            <textarea
              rows={3}
              value={identifierText}
              onChange={(e) => setIdentifierText(e.target.value)}
              placeholder="2404.10066&#10;10.1038/s41586-023-00000-0"
              className="w-full resize-none rounded-[6px] border border-control-line bg-surface px-3 py-2 font-mono text-[12.5px] text-ink-strong"
            />
          </label>

          <div className="space-y-1.5">
            <span className="block text-[12.5px] font-medium text-ink-muted">
              {isEn ? "Or upload a local PDF file" : "或上传本地 PDF 文件"}
            </span>
            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[8px] border border-dashed border-control-line bg-canvas px-3.5 py-2.5 text-[12.5px] text-ink transition-colors hover:border-accent/50">
              <span className="inline-flex items-center gap-2 truncate">
                <FileUp className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.65} aria-hidden="true" />
                <span className="truncate">
                  {pdfFile ? pdfFile.name : isEn ? "Choose PDF file…" : "点击选择本地 PDF 文件…"}
                </span>
              </span>
              <input
                type="file"
                accept="application/pdf,.pdf"
                className="sr-only"
                onChange={(e) => setPdfFile(e.target.files?.[0] ?? null)}
              />
            </label>
          </div>

          <div className="space-y-2.5 border-t border-line pt-3">
            <label className="flex cursor-pointer items-center justify-between gap-3 text-[12.5px] text-ink">
              <span>{isEn ? "Fetch open-access PDF automatically" : "自动获取开放获取 PDF 原文"}</span>
              <Switch
                checked={fetchPdf}
                onCheckedChange={setFetchPdf}
                aria-label={isEn ? "Fetch PDF automatically" : "自动获取 PDF 原文"}
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-3 text-[12.5px] text-ink">
              <span>{isEn ? "Look up bibliographic metadata" : "自动补全作者、期刊与年份元数据"}</span>
              <Switch
                checked={lookupMetadata}
                onCheckedChange={setLookupMetadata}
                aria-label={isEn ? "Look up metadata" : "自动补全元数据"}
              />
            </label>
          </div>

          {errorText && (
            <p className="m-0 text-[12px] text-danger" role="alert">
              {errorText}
            </p>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
