import { useEffect, useRef, useState } from "react";
import { FileUp, Plus } from "lucide-react";
import { requestJSON } from "@/bridge/api-client";
import { citekeyMode } from "@/bridge/paper-citations";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";

export type PaperImportMode = "identifier" | "pdf";

export function ImportPaperDialog({
  open,
  preferredMode,
  onOpenChange,
  projectId,
  locale,
  onImported,
}: {
  open: boolean;
  preferredMode?: PaperImportMode;
  onOpenChange: (next: boolean) => void;
  projectId?: string;
  locale: "zh-CN" | "en";
  onImported: (summary: string) => void;
}) {
  const isEn = locale === "en";
  const [mode, setMode] = useState<PaperImportMode>(preferredMode ?? "identifier");
  const [pdfIdentifier, setPdfIdentifier] = useState("");
  const [identifierText, setIdentifierText] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [fetchPdf, setFetchPdf] = useState(true);
  const [lookupMetadata, setLookupMetadata] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState("");

  useEffect(() => {
    if (open && preferredMode) {
      setMode(preferredMode);
      setErrorText("");
    }
  }, [open, preferredMode]);

  async function handleImport(event?: React.FormEvent) {
    event?.preventDefault();
    if (busy) return;
    const ids = identifierText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (mode === "pdf" ? !pdfFile : ids.length === 0) return;

    setBusy(true);
    setErrorText("");
    const citekey_mode = citekeyMode();
    const fallback = isEn ? " Generated a citation key from local metadata." : " 已根据本地元数据生成引用键。";
    try {
      if (mode === "pdf" && pdfFile) {
        const meta: Record<string, unknown> = {
          citekey_mode,
          skip_metadata_lookup: true,
          ...(pdfIdentifier.trim() ? { identifier: pdfIdentifier.trim() } : {}),
          ...(projectId ? { project_ids: [projectId] } : {}),
        };
        const form = new FormData();
        form.append("file", pdfFile);
        form.append("metadata", JSON.stringify(meta));
        const saved = await requestJSON<{citekey_fallback?: boolean}>("/api/research/papers", { method: "POST", body: form });
        setPdfIdentifier("");
        setPdfFile(null);
        onOpenChange(false);
        onImported((isEn ? `Imported PDF: ${pdfFile.name}` : `已导入本地 PDF：${pdfFile.name}`) + (saved?.citekey_fallback ? fallback : ""));
        return;
      }

      let importedCount = 0;
      let generated = 0;
      for (const item of ids) {
        const saved = await requestJSON<{citekey_fallback?: boolean}>("/api/research/papers", {
          method: "POST",
          body: {
            identifier: item, fetch_pdf: fetchPdf, allow_link_only: fetchPdf, citekey_mode,
            skip_metadata_lookup: !lookupMetadata,
            ...(projectId ? { project_ids: [projectId] } : {}),
          },
        });
        importedCount++;
        if (saved?.citekey_fallback) generated++;
        setIdentifierText(ids.slice(importedCount).join("\n"));
      }

      setIdentifierText("");
      onOpenChange(false);
      onImported((isEn
          ? `Imported ${importedCount} paper(s) into library.`
          : `已成功导入 ${importedCount} 篇文献至文献库。`) +
        (generated ? isEn ? ` Generated ${generated} citation key(s) from metadata.` : `其中 ${generated} 篇已根据元数据生成引用键。` : ""));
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
                disabled={busy || (mode === "pdf" ? !pdfFile : !identifierText.trim())}
                onClick={() => void handleImport()}
              >
                <Plus className="h-4 w-4" strokeWidth={1.7} aria-hidden="true" />
                <span>{busy ? (isEn ? "Importing…" : "导入中…") : isEn ? "Import" : "开始导入"}</span>
              </Button>
            </div>
          </>
        }
      >
        <form onSubmit={(e) => void handleImport(e)}>
          <fieldset className="space-y-4 border-0 p-0" disabled={busy}>
            <div className="inline-flex gap-1 rounded-[8px] border border-line bg-subtle p-1">
              {(["identifier", "pdf"] as const).map((id) => (
                <Button key={id} size="sm" aria-pressed={mode === id}
                  variant={mode === id ? "secondary" : "ghost"}
                  onClick={() => { setMode(id); setErrorText(""); }}>
                  {id === "identifier" ? "DOI / arXiv / URL" : isEn ? "Local PDF" : "本地 PDF"}
                </Button>
              ))}
            </div>
            {mode === "identifier" ? (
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
            ) : (
              <div className="space-y-1.5">
                <span className="block text-[12.5px] font-medium text-ink-muted">
                  {isEn ? "Local PDF file" : "本地 PDF 文件"}
                </span>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[8px] border border-dashed border-control-line bg-canvas px-3.5 py-2.5 text-[12.5px] text-ink transition-colors hover:border-accent/50">
                  <span className="inline-flex items-center gap-2 truncate">
                    <FileUp className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.65} aria-hidden="true" />
                    <span className="truncate">
                      {pdfFile ? pdfFile.name : isEn ? "Choose PDF file…" : "点击选择本地 PDF 文件…"}
                    </span>
                  </span>
                  <input
                    ref={fileInput}
                    type="file"
                    accept="application/pdf,.pdf"
                    className="sr-only"
                    onChange={(e) => setPdfFile(e.target.files?.[0] ?? null)}
                  />
                </label>
                {pdfFile && <Button size="sm" onClick={() => {
                  if (fileInput.current) fileInput.current.value = "";
                  setPdfFile(null);
                }}>{isEn ? "Clear file" : "清除文件"}</Button>}
                <label className="block text-[12.5px] text-ink-muted">
                  {isEn ? "DOI or identifier (optional)" : "DOI 或标识符（选填）"}
                  <input value={pdfIdentifier} onChange={(e) => setPdfIdentifier(e.target.value)}
                    className="mt-1 h-9 w-full rounded-[6px] border border-control-line bg-surface px-3" />
                </label>
              </div>)}

            {mode === "identifier" && <div className="space-y-2.5 border-t border-line pt-3">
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
            </div>}

            {errorText && (
              <p className="m-0 text-[12px] text-danger" role="alert">
                {errorText}
              </p>
            )}
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
