import { useEffect, useRef } from "react";
import { requestJSON } from "@/bridge/api-client";
import type { ResearchPaper } from "@/bridge/research-api";
import { navigate, useAppLocation } from "@/bridge/router";
import type { PaperImportMode } from "./ImportPaperDialog";
import { bibQuery, copyPaperText, useLibraryExport } from "./useLibraryExport";

const commands = new Set([
  "importPDF", "importIdentifier", "find", "findNext", "findPrevious", "inspector",
  "reader", "externalPDF", "reveal", "preview", "copyCitation", "copyBibtex", "bibtex", "deletePaper",
]);

interface LibraryCommands {
  en: boolean;
  busy: boolean;
  batch: boolean;
  projectId: string;
  papers: ResearchPaper[];
  onImport: (mode: PaperImportMode) => void;
  onFindStep: (step: number) => void;
  onInspect: () => void;
  onOpen: (id: string) => void;
  onRemove: () => void;
}

function citation(paper: ResearchPaper) {
  const authors = paper.authors?.join(", ") || "Unknown";
  const venue = paper.publication_title?.trim() || paper.venue?.trim();
  return `${authors} (${paper.year || "n.d."}). ${paper.title || paper.id}.${venue ? " " + venue + "." : ""}`;
}

export function useLibraryCommands({
  en, busy, batch, projectId, papers, onImport, onFindStep, onInspect, onOpen, onRemove,
}: LibraryCommands) {
  const { search, pathname, hash } = useAppLocation();
  const { status, setNotice, saveBibTeX } = useLibraryExport(en);
  const focusSearch = useRef<(() => void) | null>(null);

  function run(command: string) {
    const finding = command === "find" || command === "findNext" || command === "findPrevious";
    // Never edit the obscured selection behind a sheet, editor or context menu.
    if (document.querySelector('dialog[open], [role="alertdialog"], [role="menu"], [role="dialog"]:not([data-library-search])') ||
        (!finding && document.querySelector("[data-library-search]"))) return;
    if (busy) return;
    if (command === "importPDF" || command === "importIdentifier") {
      onImport(command === "importPDF" ? "pdf" : "identifier");
      return;
    }
    if (finding || command === "inspector") {
      if (batch) return setNotice(en ? "Exit bulk selection first." : "请先退出多选。");
      if (command === "inspector") onInspect();
      else if (command === "find") focusSearch.current?.();
      else onFindStep(command === "findNext" ? 1 : -1);
      return;
    }
    if (!papers.length) return setNotice(en ? "Select a paper first." : "请先选择文献。");
    if (command === "deletePaper") {
      if (!document.activeElement?.closest('input:not([type="checkbox"]), textarea, select, [contenteditable="true"], [role="textbox"]')) onRemove();
      return;
    }
    const query = bibQuery(projectId, papers.map(paper => paper.id));
    if (command === "bibtex") {
      void saveBibTeX(query, "selected.bib");
      return;
    }
    if (command === "copyCitation" || command === "copyBibtex") {
      const content = command === "copyCitation" ? papers.map(citation).join("\n")
        : requestJSON<string>("/api/research/papers/bibtex" + query);
      void copyPaperText(content).then(
        () => setNotice(en ? "Copied to clipboard" : "已复制到剪贴板"),
        () => setNotice(en ? "Could not copy the references." : "无法复制所选文献的引用。"),
      );
      return;
    }
    if (command !== "preview" && papers.length !== 1) {
      return setNotice(en ? "Select exactly one paper." : "此操作只能用于一篇文献。");
    }
    if (command === "reader") return onOpen(papers[0].id);
    const paper = papers.find(paper => paper.has_pdf);
    if (!paper) return setNotice(en ? "No local PDF is available." : "所选文献没有本地 PDF。");
    void requestJSON("/api/research/papers/" + encodeURIComponent(paper.id) + "/native-file", {
      method: "POST", body: { action: command === "reveal" ? "reveal" : "open" },
    }).catch(() => setNotice(en ? "Could not access the PDF on this device." : "无法在本机访问该 PDF。"));
  }

  useEffect(() => {
    function handle(event: Event) {
      if (event.defaultPrevented || !(event instanceof CustomEvent) || !commands.has(event.detail)) return;
      event.preventDefault();
      run(event.detail);
    }
    window.addEventListener("scistation:command", handle);
    return () => window.removeEventListener("scistation:command", handle);
  });

  // An off-page menu action reaches us via navigation. Only entry actions
  // are allowed in a URL. Never act on a selected paper from a deep link.
  useEffect(() => {
    if (busy || search !== window.location.search || !focusSearch.current) return;
    const params = new URLSearchParams(search);
    if ((params.get("project") || "") !== projectId) return;
    const command = params.get("command");
    if (command !== "find" && command !== "importPDF" && command !== "importIdentifier") return;
    params.delete("command");
    if (navigate(pathname + "?" + params + hash, { replace: true })) run(command);
  });

  return { focusSearch, status };
}
