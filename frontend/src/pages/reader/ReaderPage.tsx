import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Ellipsis,
  FileText,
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
import { ApiError } from "@/bridge/api-client";
import { navigate, useAppLocation, withModernQuery } from "@/bridge/router";
import { ScientificMarkdown } from "@/components/ai/ScientificMarkdown";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Popover } from "@base-ui/react/popover";
import { useAnnotationDrafts } from "@/components/research/annotationDrafts";
import { PaperDetailsPane } from "@/components/research/PaperDetailsPane";
import { paperFields } from "@/components/research/libraryDisplay";
import { usePaneSize } from "@/components/layout/libraryLayout";
import { PaneDivider } from "@/components/layout/PaneDivider";
import { PaperPdf } from "./PaperPdf";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";

export function ReaderPage() {
  const { search } = useAppLocation();
  const params = new URLSearchParams(search);
  const page = Number(params.get("page"));
  // Give each route its own record, drafts and pending requests.
  return <ReaderWorkspace key={search} projectId={params.get("project") || ""} requestedId={params.get("paper") || ""}
    initialPage={Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 0} />;
}

function ReaderWorkspace({ projectId, requestedId, initialPage }: {projectId: string; requestedId: string; initialPage: number}) {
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
  // The embedded original does not report scroll position. Keep the last
  // explicit page as both its resume hint and the editable default for notes.
  const [{ page, continuous }, setPosition] = useState({ page: initialPage, continuous: !initialPage });
  const [more, setMore] = useState(false);
  const [railOpen, setRailOpen] = useState(() => window.innerWidth >= 960);
  const [size, setSize] = usePaneSize("studio.library-detail-width", 320);
  const [overlaySize, setOverlaySize] = usePaneSize("studio.library-drawer-width", 356);
  const frame = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(() => window.innerWidth - 230);
  const drawer = available < 730;
  const maxWidth = Math.max(1, Math.min(456, drawer ? Math.floor(available * .94) : available - 440));
  const minWidth = Math.min(280, maxWidth);
  const width = Math.max(minWidth, Math.min(maxWidth, drawer ? overlaySize : size));
  const tags = useMemo(() => [...new Set(papers.flatMap(p => p.tags ?? []))].sort(), [papers]);
  const names = useMemo(() => new Map(projects.map(p => [p.id, p.name])), [projects]);
  const pdf = !!paper?.has_pdf && !showText;
  const scope = projectId ? "&project=" + encodeURIComponent(projectId) : "";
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

  function openPage(next: number, continuous = false) {
    setPosition({ page: next, continuous });
    setShowText(false);
    if (drawer) setRailOpen(false);
  }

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
    void fetchPaperDetail(selectedPaperId)
      .then(detail => { if (active && detail.id === selectedPaperId) setPaper(detail); })
      .catch(() => { if (active) setPaper(null); })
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
      breadcrumbParent={isEn ? "Reader" : "阅读器"}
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
              disabled={busy}
              onChange={e => navigate("/reader?paper=" + encodeURIComponent(e.target.value) + scope)}
              aria-label={isEn ? "Select paper" : "切换文献"}
              className="settings-input max-w-[min(180px,22vw)] truncate max-[670px]:hidden"
            >
              {!papers.some(item => item.id === selectedPaperId) && <option value={selectedPaperId}>{paper?.title || selectedPaperId}</option>}
              {papers.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title || item.id}
                </option>
              ))}
            </select>
          )}

          {paper && <Popover.Root open={more} onOpenChange={setMore}>
            <Popover.Trigger render={<Button variant="ghost" size="icon" />} aria-label={menu} title={menu}>
              <Ellipsis size={18} />
            </Popover.Trigger>
            {more && <Popover.Portal>
              <Popover.Positioner sideOffset={6} align="end" className="z-30">
                <Popover.Popup aria-label={menu} className="rounded-lg border border-line bg-elevated p-2 text-ink shadow-lg">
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
      topbarEndActions={<Button variant="ghost" size="icon" aria-pressed={railOpen} aria-label={details}
        title={railOpen ? isEn ? "Hide details" : "收起文献信息" : isEn ? "Show details" : "显示文献信息"}
        className="aria-pressed:bg-accent-soft aria-pressed:text-accent" onClick={() => setRailOpen(!railOpen)}>
        <PanelRight size={18} />
      </Button>}
    >
      {leaveDialog}
      <div ref={frame} className="relative flex h-full min-h-0 overflow-hidden">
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
            <PaperPdf en={isEn} paper={paper} page={page} continuous={continuous} onPage={openPage} />
          ) : (
            <article className="mx-auto max-w-[74ch] rounded-[16px] border border-line bg-elevated px-9 py-9 shadow-sm">
              <div className="mb-2 flex flex-wrap items-center gap-2 text-[11.5px] font-semibold tracking-wide text-accent uppercase">
                <span>{[paper.venue, paper.year, paper.arxiv_id].filter(Boolean).join(" · ") || (isEn ? "Research Paper" : "科研论文")}</span>
                {paper.file_sha256 && (
                  <Badge variant="success" className="normal-case">
                    <ShieldCheck className="h-3 w-3" strokeWidth={1.7} aria-hidden="true" />
                    <span>{isEn ? "SHA-256 Verified" : "SHA-256 已校验"}</span>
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
          <PaperDetailsPane en={isEn} width={width} onClose={() => setRailOpen(false)}
            record={paper ? { en: isEn, projects, row: { paper, values: paperFields(paper, names, isEn) }, allTags: tags, drafts, busy,
              currentPage: pdf ? page : undefined, onPage: openPage, onBusy: setBusy, onChange(updated) {
                if (updated.id !== selectedPaperId) return;
                if (updated.file_sha256 !== paper.file_sha256 || updated.has_pdf !== paper.has_pdf) {
                  setPosition({ page: 0, continuous: true });
                }
                setPaper(updated);
                setPapers(rows => rows.map(p => p.id === updated.id ? updated : p));
              } } : undefined} />
        </div>}
      </div>
    </AppShell>
  );
}
