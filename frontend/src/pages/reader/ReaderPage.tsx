import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  FileText,
  Highlighter,
  MessageSquare,
  PanelRight,
  ShieldCheck,
} from "lucide-react";
import {
  useAppearance,
  useInterfaceLanguage,
  type ColorSuite,
  type ReadingFont,
} from "@/bridge/appearance";
import {
  fetchPaperBody,
  fetchPaperDetail,
  fetchPapers,
  type ResearchPaper,
} from "@/bridge/research-api";
import {
  fetchProjects,
  getCachedProjects,
  updateStudioSettings,
  type ResearchProject,
} from "@/bridge/studio-api";
import { useAppLocation } from "@/bridge/router";
import { ScientificMarkdown } from "@/components/ai/ScientificMarkdown";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

function queryParam(name: string): string {
  try {
    return new URLSearchParams(window.location.search).get(name) || "";
  } catch {
    return "";
  }
}

export function ReaderPage() {
  const { theme, readingFont, setTheme, setColorTheme, setReadingFont } = useAppearance({
    persist: true,
  });

  const { locale } = useInterfaceLanguage();
  const { search } = useAppLocation();
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);
  const [papers, setPapers] = useState<ResearchPaper[]>([]);
  const [selectedPaperId, setSelectedPaperId] = useState<string>(() => queryParam("paper"));
  const [paper, setPaper] = useState<ResearchPaper | null>(null);
  const [bodyMarkdown, setBodyMarkdown] = useState<string>("");
  const [viewMode, setViewMode] = useState<"editorial" | "pdf">("editorial");
  const [railOpen, setRailOpen] = useState(true);

  const projectId = useMemo(() => new URLSearchParams(search).get("project") || "", [search]);

  useEffect(() => {
    const nextPaper = new URLSearchParams(search).get("paper") || "";
    if (nextPaper) setSelectedPaperId(nextPaper);
  }, [search]);
  const isEn = locale === "en";

  useEffect(() => {
    let active = true;
    void fetchProjects()
      .then((list) => {
        if (active) setProjects(list);
      })
      .catch(() => {});

    void fetchPapers(projectId || undefined)
      .then((list) => {
        if (!active) return;
        setPapers(list);
        if (!selectedPaperId && list.length > 0) {
          setSelectedPaperId(list[0].id);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [projectId, selectedPaperId]);

  useEffect(() => {
    if (!selectedPaperId) {
      setPaper(null);
      setBodyMarkdown("");
      return;
    }
    let active = true;
    void fetchPaperDetail(selectedPaperId)
      .then((detail) => {
        if (active) setPaper(detail);
      })
      .catch(() => {
        if (active) setPaper(null);
      });

    void fetchPaperBody(selectedPaperId)
      .then((res) => {
        if (active) setBodyMarkdown(res.markdown || res.content || res.text || "");
      })
      .catch(() => {
        if (active) setBodyMarkdown("");
      });

    return () => {
      active = false;
    };
  }, [selectedPaperId]);

  function syncTheme(next: "light" | "dark") {
    setTheme(next);
    void updateStudioSettings({ appearance: next }).catch(() => {});
  }

  function syncSuite(next: ColorSuite) {
    setColorTheme(next);
    void updateStudioSettings({ color_theme: next }).catch(() => {});
  }

  function syncReadingFont(next: ReadingFont) {
    setReadingFont(next);
    void updateStudioSettings({ reading_font: next }).catch(() => {});
  }

  const pdfURL = paper?.has_pdf
    ? `/api/research/papers/${encodeURIComponent(paper.id)}/pdf`
    : "";

  return (
    <AppShell
      title={paper?.title || (isEn ? "Paper Reader" : "论文阅读")}
      breadcrumbParent={isEn ? "Reader" : "论文精读"}
      locale={locale}
      mode="workspace"
      projects={projects}
      theme={theme}
      readingFont={readingFont}
      onToggleTheme={() => syncTheme(theme === "dark" ? "light" : "dark")}
      onSelectColorSuite={syncSuite}
      onToggleReadingFont={() => syncReadingFont(readingFont === "serif" ? "sans" : "serif")}
      topbarActions={
        <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
          {papers.length > 0 && (
            <select
              value={selectedPaperId}
              onChange={(e) => setSelectedPaperId(e.target.value)}
              aria-label={isEn ? "Select paper" : "切换文献"}
              className="h-7 max-w-[180px] truncate rounded-[7px] border border-line bg-subtle px-2 text-[12px] font-medium text-ink-strong"
            >
              {papers.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title || item.id}
                </option>
              ))}
            </select>
          )}

          <div className="inline-flex shrink-0 rounded-[8px] border border-line bg-subtle p-0.5 whitespace-nowrap">
            <button
              type="button"
              aria-pressed={viewMode === "editorial"}
              onClick={() => setViewMode("editorial")}
              className={cn(
                "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-[6px] px-2.5 py-1 text-[12px] font-medium whitespace-nowrap transition-colors",
                viewMode === "editorial"
                  ? "bg-elevated text-ink-strong shadow-xs"
                  : "text-ink-muted hover:text-ink-strong"
              )}
            >
              <BookOpen className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Editorial" : "温润精读"}</span>
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "pdf"}
              disabled={!paper?.has_pdf}
              onClick={() => setViewMode("pdf")}
              className={cn(
                "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-[6px] px-2.5 py-1 text-[12px] font-medium whitespace-nowrap transition-colors disabled:opacity-45",
                viewMode === "pdf"
                  ? "bg-elevated text-ink-strong shadow-xs"
                  : "text-ink-muted hover:text-ink-strong"
              )}
            >
              <FileText className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>PDF</span>
            </button>
          </div>

          <Button
            variant="ghost"
            size="icon"
            aria-pressed={railOpen}
            aria-label={isEn ? "Toggle annotations rail" : "切换批注与伴读栏"}
            onClick={() => setRailOpen((open) => !open)}
          >
            <PanelRight className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
          </Button>
        </div>
      }
    >
      <div className="flex h-full min-h-0">
        <div className="min-w-0 flex-1 overflow-y-auto bg-canvas px-6 py-7">
          {!paper ? (
            <div className="mx-auto max-w-[68ch] rounded-[14px] border border-line bg-elevated p-8 text-center shadow-xs">
              <BookOpen className="mx-auto mb-3 h-7 w-7 text-accent" strokeWidth={1.6} aria-hidden="true" />
              <h1 className="m-0 font-reading text-[22px] font-semibold text-ink-strong">
                {isEn ? "No paper selected" : "尚未选择待精读文献"}
              </h1>
              <p className="mt-2 mb-5 text-[13.5px] text-ink-muted">
                {isEn
                  ? "Choose a paper from your Research Workbench or discover new literature in Science Tools."
                  : "请先在科研工作台导入或选择一篇文献，或前往科研工具检索导入新论文。"}
              </p>
              <div className="flex justify-center gap-2">
                <a
                  href="/research?ui=modern"
                  className="inline-flex h-8 items-center rounded-[6px] bg-accent px-3.5 text-[13px] font-medium text-accent-ink no-underline hover:bg-accent-hover"
                >
                  {isEn ? "Open Workbench" : "前往科研工作台"}
                </a>
                <a
                  href="/tools?ui=modern"
                  className="inline-flex h-8 items-center rounded-[6px] border border-button-line bg-elevated px-3.5 text-[13px] font-medium text-ink-strong no-underline hover:bg-subtle"
                >
                  {isEn ? "Discover Papers" : "文献发现"}
                </a>
              </div>
            </div>
          ) : viewMode === "pdf" && pdfURL ? (
            <div className="mx-auto flex h-full max-w-[1000px] flex-col overflow-hidden rounded-[12px] border border-line bg-elevated shadow-sm">
              <iframe
                title={paper.title || "PDF Preview"}
                src={pdfURL}
                className="h-full min-h-[540px] w-full border-0"
              />
            </div>
          ) : (
            <article className="mx-auto max-w-[74ch] rounded-[16px] border border-line bg-elevated px-9 py-9 shadow-sm">
              <div className="mb-2 flex flex-wrap items-center gap-2 text-[11.5px] font-semibold tracking-wide text-accent uppercase">
                <span>{[paper.venue, paper.year, paper.arxiv_id].filter(Boolean).join(" · ") || "Research Paper"}</span>
                {paper.file_sha256 && (
                  <Badge variant="success" className="normal-case">
                    <ShieldCheck className="h-3 w-3" strokeWidth={1.7} aria-hidden="true" />
                    <span>SHA-256 Verified</span>
                  </Badge>
                )}
              </div>

              <h1 className="m-0 font-reading text-[26px] leading-snug font-semibold tracking-tight text-ink-strong">
                {paper.title || paper.id}
              </h1>

              {paper.authors && paper.authors.length > 0 && (
                <div className="mt-2.5 border-b border-line pb-5 text-[12.5px] text-ink-muted">
                  {paper.authors.join(", ")}
                </div>
              )}

              <div className="mt-6 space-y-5">
                {paper.abstract && (
                  <section>
                    <h2 className="mt-0 mb-2 font-sans text-[12px] font-semibold tracking-wide text-ink-muted uppercase">
                      {isEn ? "Abstract" : "摘要"}
                    </h2>
                    <ScientificMarkdown content={paper.abstract} />
                  </section>
                )}

                {bodyMarkdown ? (
                  <section className="border-t border-line pt-5">
                    <ScientificMarkdown content={bodyMarkdown} />
                  </section>
                ) : (
                  <div className="flex h-13 items-center justify-between rounded-[10px] border border-dashed border-button-line bg-canvas px-4 text-[13px] text-ink-muted">
                    <span>
                      {isEn
                        ? "Converted Markdown body is not available yet."
                        : "该文献尚未生成 Markdown 正文，可切换原件 PDF 或使用 PDF 转换。"}
                    </span>
                    {paper.has_pdf ? (
                      <Button variant="secondary" size="sm" onClick={() => setViewMode("pdf")}>
                        {isEn ? "Open PDF" : "查看原件 PDF"}
                      </Button>
                    ) : (
                      <a
                        href="/tools?ui=modern&tab=convert"
                        className="font-medium text-accent no-underline hover:underline"
                      >
                        {isEn ? "Convert PDF →" : "前往 PDF 转换 →"}
                      </a>
                    )}
                  </div>
                )}
              </div>
            </article>
          )}
        </div>

        {railOpen && (
          <aside
            aria-label={isEn ? "Annotations and AI assist" : "批注与伴读"}
            className="flex w-[310px] shrink-0 flex-col border-l border-line bg-surface"
          >
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-ink-strong">
                <Highlighter className="h-4 w-4 text-accent" strokeWidth={1.65} aria-hidden="true" />
                <span>{isEn ? "Annotations & Assist" : "批注与伴读"}</span>
              </div>
              <Badge variant="neutral">{paper?.annotations?.length ?? 0}</Badge>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {paper && (
                <div className="rounded-[10px] border border-line bg-canvas p-3">
                  <div className="mb-2 text-[12px] font-medium text-ink-strong">
                    {isEn ? "Discuss this paper with AI" : "结合本文发起 AI 伴读"}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href={
                        projectId
                          ? `/lab?ui=modern&project=${encodeURIComponent(projectId)}`
                          : "/lab?ui=modern"
                      }
                      className="inline-flex h-7 items-center gap-1.5 rounded-[6px] bg-accent px-2.5 text-[12px] font-medium text-accent-ink no-underline hover:bg-accent-hover"
                    >
                      <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
                      <span>{isEn ? "Ask AI Lab" : "在 AI 助手中追问"}</span>
                    </a>
                    <a
                      href={`/reader?paper=${encodeURIComponent(paper.id)}&ui=classic`}
                      className="inline-flex h-7 items-center rounded-[6px] border border-button-line bg-elevated px-2.5 text-[12px] font-medium text-ink-strong no-underline hover:bg-subtle"
                    >
                      {isEn ? "PDFKit Classic" : "经典 PDFKit 标选"}
                    </a>
                  </div>
                </div>
              )}

              {paper?.annotations && paper.annotations.length > 0 ? (
                paper.annotations.map((ann) => (
                  <div
                    key={ann.id}
                    className="rounded-[10px] border border-line bg-canvas p-3 text-[12.5px]"
                  >
                    {ann.page && (
                      <Badge variant="accent" className="mb-1.5">
                        {isEn ? `p. ${ann.page}` : `第 ${ann.page} 页`}
                      </Badge>
                    )}
                    {ann.selected_text && (
                      <blockquote className="m-0 mb-2 border-l-2 border-accent pl-2.5 font-reading text-ink-muted">
                        {ann.selected_text}
                      </blockquote>
                    )}
                    {ann.note && <p className="m-0 text-ink-strong">{ann.note}</p>}
                  </div>
                ))
              ) : (
                <div className="rounded-[10px] border border-dashed border-button-line bg-canvas p-4 text-[12.5px] text-ink-muted">
                  {isEn
                    ? "No saved passage annotations on this paper yet."
                    : "本文暂无已保存的原文高亮批注。"}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </AppShell>
  );
}
