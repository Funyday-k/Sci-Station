import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Ellipsis,
  FileText,
  MessageSquare,
  PanelRight,
} from "lucide-react";
import {
  useAppearance,
  useInterfaceLanguage,
  type ColorSuite,
  type ReadingFont,
} from "@/bridge/appearance";
import {
  fetchPaperBody,
  fetchPapers,
  type ResearchPaper,
} from "@/bridge/research-api";
import {
  fetchProjects,
  getCachedProjects,
  updateStudioSettings,
  type ResearchProject,
} from "@/bridge/studio-api";
import { ApiError } from "@/bridge/api-client";
import { useAppLocation, withModernQuery } from "@/bridge/router";
import { ScientificMarkdown } from "@/components/ai/ScientificMarkdown";
import { AppShell } from "@/components/layout/AppShell";
import { Popover } from "@base-ui/react/popover";
import { useAnnotationDrafts } from "@/components/research/annotationDrafts";
import { PaperDetailsPane } from "@/components/research/PaperDetailsPane";
import { paperFields } from "@/components/research/libraryDisplay";
import { usePaneSize } from "@/components/layout/libraryLayout";
import { PaneDivider } from "@/components/layout/PaneDivider";
import { PaperTabs } from "@/components/research/PaperTabs";
import { ReadingDocument, type PageRequest } from "./ReadingDocument";
import { fetchReadingPaper, reconcilePositionSource, type Position } from "./readingPosition";
import { PdfMarkupProvider } from "./PdfMarkup";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";

export function ReaderPage() {
  const { search } = useAppLocation();
  const params = new URLSearchParams(search);
  const page = window.history.state?.readerJump === search ? 0 : Number(params.get("page"));
  // Give each route its own record, drafts and pending requests.
  return <ReaderWorkspace key={search} projectId={params.get("project") || ""} requestedId={params.get("paper") || ""}
    annotation={params.get("annotation") || ""}
    initialPage={Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 0} />;
}

function ReaderWorkspace({ projectId, requestedId, initialPage, annotation }: {
  projectId: string; requestedId: string; initialPage: number; annotation: string;
}) {
  const { theme, readingFont, setTheme, setColorTheme, setReadingFont } = useAppearance({
    persist: true,
  });

  const { locale } = useInterfaceLanguage();
  const isEn = locale === "en";
  const { drafts, leaveDialog } = useAnnotationDrafts(isEn);
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);
  const [papers, setPapers] = useState<ResearchPaper[]>([]);
  const selectedPaperId = requestedId || papers[0]?.id || "";
  const [paper, setPaper] = useState<ResearchPaper | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(!!requestedId);
  const [body, setBody] = useState<{ markdown: string } | "error" | null>(null);
  const [showText, setShowText] = useState(false);
  const [original, setOriginal] = useState(false);
  const [visiblePage, setVisiblePage] = useState(initialPage);
  const [target, setTarget] = useState<PageRequest>({page: initialPage, continuous: !initialPage, annotation});
  const reading = useRef<Position | null>(null);
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [navigation, setNavigation] = useState(false);
  const [annotationRequest, setAnnotationRequest] = useState(0);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const [more, setMore] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [size, setSize] = usePaneSize("studio.library-detail-width", 320);
  const [overlaySize, setOverlaySize] = usePaneSize("studio.library-drawer-width", 356);
  const frame = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(() => window.innerWidth - 230);
  const drawer = available < (navigation && !original && !showText ? 980 : 730);
  const maxWidth = Math.max(1, Math.min(456, drawer ? Math.floor(available * .94) : available - 440));
  const minWidth = Math.min(280, maxWidth);
  const width = Math.max(minWidth, Math.min(maxWidth, drawer ? overlaySize : size));
  const tags = useMemo(() => [...new Set(papers.flatMap(p => p.tags ?? []))].sort(), [papers]);
  const names = useMemo(() => new Map(projects.map(p => [p.id, p.name])), [projects]);
  const pdf = !!paper?.has_pdf && !showText;
  const activeProjectId = projectId && (!paper || (paper.project_ids?.includes(projectId) &&
    projects.some(project => project.id === projectId))) ? projectId : "";
  const scope = activeProjectId ? "&project=" + encodeURIComponent(activeProjectId) : "";
  const details = isEn ? "Paper details" : "文献信息";
  const menu = isEn ? "More paper actions" : "更多文献操作";
  const menuItem = buttonVariants({ variant: "ghost", className: "w-full justify-start gap-2" });

  useEffect(() => {
    if (!frame.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setAvailable(entry.contentRect.width);
    });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);

  function openPage(next: number, continuous = false, annotation?: string) {
    setTarget({ page: next, continuous, annotation });
    setVisiblePage(next);
    setOriginal(false);
    setShowText(false);
    if (drawer) setRailOpen(false);
  }

  const consumePage = useCallback(() => {
    setTarget({ page: 0, continuous: true });
    // Back/Forward should resume the paper after the first explicit jump.
    if (initialPage && window.location.search) {
      window.history.replaceState({ ...window.history.state, readerJump: window.location.search }, "");
    }
  }, [initialPage]);

  function updatePaper(updated: ResearchPaper) {
    if (updated.id !== selectedPaperId || (updated.revision ?? 0) < (paper?.revision ?? 0)) return;
    if (updated.file_sha256 !== paper?.file_sha256 || updated.has_pdf !== paper?.has_pdf) {
      reconcilePositionSource(updated);
      reading.current = null;
      setTarget({ page: 0, continuous: true });
      setVisiblePage(0);
      setOriginal(false);
      setNavigation(false);
    }
    setPaper(updated);
    setPapers(rows => rows.map(p => p.id === updated.id ? updated : p));
  }

  function closeRail() {
    setRailOpen(false);
    setAnnotationRequest(0);
    detailsButton.current?.focus();
  }

  useEffect(() => {
    function command(event: Event) {
      if (event.defaultPrevented || !(event instanceof CustomEvent) || event.detail !== "inspector") return;
      event.preventDefault();
      if (document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) return;
      if (railOpen) closeRail();
      else setRailOpen(true);
    }
    window.addEventListener("scistation:command", command);
    return () => window.removeEventListener("scistation:command", command);
  }, [railOpen]);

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
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [projectId]);

  useEffect(() => {
    if (!selectedPaperId) return;
    let active = true;
    setLoading(true);
    void fetchReadingPaper(selectedPaperId)
      .then(detail => {
        if (active && detail.id === selectedPaperId) {
          reconcilePositionSource(detail);
          setPaper(detail);
        }
      })
      .catch(error => {
        if (!active) return;
        if (error instanceof ApiError && error.status === 404) reconcilePositionSource({ id: selectedPaperId });
        setPaper(null);
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [selectedPaperId]);

  const bodyId = !pdf && paper?.id;
  useEffect(() => {
    setBody(null);
    if (!bodyId) return;
    let active = true;
    void fetchPaperBody(bodyId)
      .then(res => { if (active) setBody({ markdown: res.markdown || res.content || res.text || "" }); })
      .catch(error => {
        if (active) setBody(error instanceof ApiError && error.status === 404 ? { markdown: "" } : "error");
      });
    return () => { active = false; };
  }, [bodyId]);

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

  return (
    <AppShell
      title={paper?.title || (isEn ? "Paper Reader" : "论文阅读")}
      readerNavigation={<PaperTabs en={isEn} reader activeId={selectedPaperId} active={paper} project={activeProjectId} />}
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
          {paper && <Popover.Root open={more} onOpenChange={setMore}>
            <Popover.Trigger render={<Button variant="ghost" size="icon" />} aria-label={menu} title={menu}>
              <Ellipsis size={18} />
            </Popover.Trigger>
            {more && <Popover.Portal>
              <Popover.Positioner sideOffset={6} align="end" className="z-30">
                <Popover.Popup aria-label={menu} className="rounded-lg border border-line bg-elevated p-2 text-ink shadow-lg">
                  {paper.has_pdf && pdf && paper.file_sha256 && <Button variant="ghost" className={menuItem} onClick={() => {
                    setOriginal(!original); setMore(false);
                  }}>
                    <FileText size={15} />{original ? isEn ? "Resume tracked reading" : "返回进度阅读" : isEn ? "View PDF original" : "查看 PDF 原件"}
                  </Button>}
                  {paper.has_pdf && <Button variant="ghost" className={menuItem} onClick={() => { setShowText(!showText); setMore(false); }}>
                    <FileText size={15} />{pdf ? isEn ? "View converted text" : "查看转换正文" : isEn ? "Open PDF" : "打开 PDF"}
                  </Button>}
                  <a className={menuItem} href={withModernQuery("/lab?paper=" + encodeURIComponent(paper.id) + scope)}>
                    <MessageSquare size={15} />{isEn ? "Ask AI Assistant" : "在 AI 助手中追问"}
                  </a>
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>}
          </Popover.Root>}
        </div>
      }
      topbarEndActions={<Button ref={detailsButton} variant="ghost" size="icon" aria-pressed={railOpen} aria-label={details}
        aria-expanded={railOpen} aria-controls={railOpen ? "library-inspector" : undefined}
        title={railOpen ? isEn ? "Hide details" : "收起文献信息" : isEn ? "Show details" : "显示文献信息"}
        className="aria-pressed:bg-accent-soft aria-pressed:text-accent" onClick={() => railOpen ? closeRail() : setRailOpen(true)}>
        <PanelRight size={18} />
      </Button>}
    >
      {leaveDialog}
      <div ref={frame} className="flex h-full min-h-0 flex-col overflow-hidden">
        <div ref={setToolbar} className="shrink-0 empty:hidden" />
        <div className="relative flex min-h-0 flex-1 overflow-hidden" onKeyDown={event => {
          if (railOpen && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing &&
              event.target instanceof Element && !event.target.closest("input, textarea, [contenteditable], [role=dialog]")) closeRail();
        }}>
        <div className={cn("min-w-0 flex-1 bg-canvas", pdf ? "overflow-hidden" : "overflow-y-auto px-6 py-7")}>
          {loading ? <p role="status" className="p-4 text-ink-muted">{isEn ? "Loading…" : "正在加载…"}</p> : !paper ? (
            <div className="mx-auto max-w-[68ch] rounded-[14px] border border-line bg-elevated p-8 text-center shadow-xs">
              <BookOpen className="mx-auto mb-3 h-7 w-7 text-accent" strokeWidth={1.6} aria-hidden="true" />
              <h1 className="m-0 font-reading text-[22px] font-semibold text-ink-strong">
                {selectedPaperId ? isEn ? "Could not load paper" : "无法加载文献" : isEn ? "No paper selected" : "尚未选择文献"}
              </h1>
              <p className="mt-2 mb-5 text-[13.5px] text-ink-muted">
                {isEn
                  ? "Choose a paper from the library or discover papers with the AI assistant."
                  : "从文献库选择一篇论文，或使用 AI 助手发现新论文。"}
              </p>
              <div className="flex justify-center gap-2">
                <a
                  href={withModernQuery("/research?view=library" + scope)}
                  className="inline-flex h-8 items-center rounded-[6px] bg-accent px-3.5 text-[13px] font-medium text-accent-ink no-underline hover:bg-accent-hover"
                >
                  {isEn ? "Open Workbench" : "前往科研工作台"}
                </a>
                <a
                  href={withModernQuery("/lab?skill=discover" + scope)}
                  className="inline-flex h-8 items-center rounded-[6px] border border-button-line bg-elevated px-3.5 text-[13px] font-medium text-ink-strong no-underline hover:bg-subtle"
                >
                  {isEn ? "Discover Papers" : "文献发现"}
                </a>
              </div>
            </div>
          ) : pdf ? (
            <PdfMarkupProvider key={JSON.stringify([paper.id, paper.file_sha256])}
              en={isEn} paper={paper} drafts={drafts} busy={busy} onBusy={setBusy} onChange={updatePaper}
              onShowAnnotations={() => { setRailOpen(true); setAnnotationRequest(n => n + 1); }}>
              <ReadingDocument en={isEn} paper={paper} target={target} onPage={openPage} onConsumed={consumePage}
                reading={reading} toolbar={toolbar} navigation={navigation} onNavigation={setNavigation}
                overlay={available < 680} onVisible={setVisiblePage} original={original} />
            </PdfMarkupProvider>
          ) : (
            <article className="mx-auto max-w-[74ch] rounded-[16px] border border-line bg-elevated px-9 py-9 shadow-sm">
              <div className="mb-2 flex flex-wrap items-center gap-2 text-[11.5px] font-semibold tracking-wide text-accent uppercase">
                <span>{[paper.venue, paper.year, paper.arxiv_id].filter(Boolean).join(" · ") || (isEn ? "Research Paper" : "科研论文")}</span>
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

                {body === null ? (
                  <p role="status" className="text-sm text-ink-muted">{isEn ? "Loading text…" : "正在加载正文…"}</p>
                ) : body !== "error" && body.markdown ? (
                  <section className="border-t border-line pt-5">
                    <ScientificMarkdown content={body.markdown} />
                  </section>
                ) : (
                  <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-dashed border-button-line bg-canvas px-4 py-3 text-[13px] text-ink-muted">
                    <span className="w-full">
                      {body === "error"
                        ? isEn ? "Could not load the paper text." : "无法加载文献正文。"
                        : isEn ? "This paper has no converted text yet." : "该文献暂无转换正文。"}
                    </span>
                    {paper.has_pdf && <>
                      {/* The existing converter handles preview, upload confirmation and revision-checked saves. */}
                      {body !== "error" && <>
                        <a href={"/tools?ui=classic&tab=convert&paper=" + encodeURIComponent(paper.id) + scope}
                          className="font-medium text-accent hover:underline">
                          {isEn ? "Open PDF conversion tool" : "打开 PDF 转换工具"}
                        </a>
                        <a href={withModernQuery("/settings?section=storage" + scope + "#mineru")}
                          className="font-medium text-accent hover:underline">
                          {isEn ? "Configure conversion service" : "配置转换服务"}
                        </a>
                      </>}
                      <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setShowText(false)}>
                        {isEn ? "Open PDF" : "查看原件 PDF"}
                      </Button>
                    </>}
                  </div>
                )}
              </div>
            </article>
          )}
        </div>

        {railOpen && <div className={cn("flex min-h-0 shrink-0 bg-surface", drawer && "absolute inset-y-0 right-0 z-20 shadow-lg")}>
          <PaneDivider reverse controls="library-inspector" label={isEn ? "Resize paper details" : "调整文献信息栏宽度"}
            min={minWidth} max={maxWidth} value={width} initial={drawer ? 356 : 320} onResize={drawer ? setOverlaySize : setSize} />
          <PaperDetailsPane en={isEn} width={width} annotationRequest={annotationRequest}
            record={paper ? { en: isEn, projects, row: { paper, values: paperFields(paper, names, isEn) }, allTags: tags, drafts, busy,
              currentPage: pdf ? visiblePage : undefined, onPage: (page, mark) => openPage(page, false, mark?.id),
              onBusy: setBusy, onChange: updatePaper } : undefined} />
        </div>}
        </div>
      </div>
    </AppShell>
  );
}
