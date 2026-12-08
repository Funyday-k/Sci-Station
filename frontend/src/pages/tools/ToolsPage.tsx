import { useEffect, useState } from "react";
import {
  BookOpen,
  Calendar,
  Compass,
  FileSpreadsheet,
  RefreshCw,
  Search,
} from "lucide-react";
import { requestJSON } from "@/bridge/api-client";
import {
  useAppearance,
  useInterfaceLanguage,
  type ColorSuite,
  type ReadingFont,
} from "@/bridge/appearance";
import { fetchPapers, type ResearchPaper } from "@/bridge/research-api";
import {
  fetchProjects,
  getCachedProjects,
  updateStudioSettings,
  type ResearchProject,
} from "@/bridge/studio-api";
import { useAppLocation } from "@/bridge/router";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";

type ToolsTab = "discover" | "convert" | "calendar";

interface DiscoveryPaper {
  id?: string;
  title?: string;
  authors?: string[];
  summary?: string;
  arxiv?: string;
  doi?: string;
  score?: number;
}

interface DiscoveryResponse {
  id?: string;
  source?: string;
  papers?: DiscoveryPaper[];
  items?: DiscoveryPaper[];
}

interface ReminderSettings {
  available?: boolean;
  enabled?: boolean;
  sync_new?: boolean;
  platform?: string;
}

function initialTab(): ToolsTab {
  try {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t === "convert" || t === "calendar") return t;
  } catch {
    // Ignore invalid URL.
  }
  return "discover";
}

export function ToolsPage() {
  const { theme, readingFont, setTheme, setColorTheme, setReadingFont } = useAppearance({
    persist: true,
  });

  const { locale } = useInterfaceLanguage();
  const { search } = useAppLocation();
  const [tab, setTab] = useState<ToolsTab>(initialTab);
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);

  useEffect(() => {
    const t = new URLSearchParams(search).get("tab");
    if (t === "discover" || t === "convert" || t === "calendar") {
      setTab(t);
    }
  }, [search]);
  const [papers, setPapers] = useState<ResearchPaper[]>([]);
  const [discovery, setDiscovery] = useState<DiscoveryResponse | null>(null);
  const [reminderSettings, setReminderSettings] = useState<ReminderSettings | null>(null);

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("cs.AI");
  const [crossList, setCrossList] = useState(true);
  const [searching, setSearching] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  const isEn = locale === "en";

  useEffect(() => {
    let active = true;
    void fetchProjects()
      .then((list) => {
        if (active) setProjects(list);
      })
      .catch(() => {});

    void fetchPapers()
      .then((list) => {
        if (active) setPapers(list);
      })
      .catch(() => {});

    void requestJSON<DiscoveryResponse>("/api/research/tools/discover")
      .then((data) => {
        if (active) setDiscovery(data);
      })
      .catch(() => {});

    void requestJSON<ReminderSettings>("/api/research/tools/reminder-settings")
      .then((data) => {
        if (active) setReminderSettings(data);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  async function handleRunDiscovery(event: React.FormEvent) {
    event.preventDefault();
    setSearching(true);
    setStatusMessage(isEn ? "Searching literature…" : "正在检索最新文献…");
    try {
      const result = await requestJSON<DiscoveryResponse>("/api/research/tools/discover", {
        method: "POST",
        body: {
          query: query.trim(),
          category,
          cross_list: crossList,
        },
      });
      setDiscovery(result);
      const count = (result.papers || result.items || []).length;
      setStatusMessage(
        isEn ? `Found ${count} candidate papers` : `检索完成，共发现 ${count} 篇候选文献`
      );
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : isEn ? "Discovery failed" : "检索失败");
    } finally {
      setSearching(false);
    }
  }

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

  const discoveryItems = discovery?.papers || discovery?.items || [];
  const pdfPapers = papers.filter((p) => p.has_pdf);

  return (
    <AppShell
      title={isEn ? "Science Tools" : "科研工具"}
      breadcrumbParent="Sci-Station"
      locale={locale}
      mode="workspace"
      projects={projects}
      theme={theme}
      readingFont={readingFont}
      onToggleTheme={() => syncTheme(theme === "dark" ? "light" : "dark")}
      onSelectColorSuite={syncSuite}
      onToggleReadingFont={() => syncReadingFont(readingFont === "serif" ? "sans" : "serif")}
      topbarActions={
        <div className="inline-flex shrink-0 items-center rounded-[8px] border border-line bg-subtle p-0.5 whitespace-nowrap">
          {(
            [
              ["discover", isEn ? "Discover" : "文献发现", Compass],
              ["convert", isEn ? "PDF Convert" : "PDF 转换", FileSpreadsheet],
              ["calendar", isEn ? "Calendar" : "日历与提醒", Calendar],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
              className={cn(
                "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-[6px] px-2.5 py-1 text-[12px] font-medium whitespace-nowrap transition-colors",
                tab === id
                  ? "bg-elevated text-ink-strong shadow-xs"
                  : "text-ink-muted hover:text-ink-strong"
              )}
            >
              <Icon className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      }
    >
      <div className="mx-auto max-w-[920px] space-y-6 px-8 py-7">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="m-0 font-reading text-[26px] font-semibold tracking-tight text-ink-strong">
              {tab === "discover"
                ? isEn
                  ? "Literature Discovery"
                  : "文献发现与筛选"
                : tab === "convert"
                  ? isEn
                    ? "PDF to Markdown Conversion"
                    : "PDF 转换（MinerU）"
                  : isEn
                    ? "System Calendar & Reminders"
                    : "系统日历与提醒同步"}
            </h1>
            <p className="mt-1 mb-0 text-[13.5px] text-ink-muted">
              {isEn
                ? "Unified research utilities built on the Warm Editorial workstation shell."
                : "在温润阅读工作台中一站式完成新文献检索、PDF 结构化转换与科研日程同步。"}
            </p>
          </div>
          <a
            href={`/tools?tab=${tab}&ui=classic`}
            className="text-[12.5px] text-ink-muted no-underline hover:text-ink-strong"
          >
            {isEn ? "Classic Tools View →" : "切换经典工具视图 →"}
          </a>
        </header>

        {tab === "discover" && (
          <>
            <Card>
              <form onSubmit={(e) => void handleRunDiscovery(e)} className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-[1.6fr_1fr_auto]">
                  <label className="block space-y-1 text-[12px] font-medium text-ink-muted">
                    <span>{isEn ? "Keywords or topic" : "检索主题或关键词"}</span>
                    <input
                      type="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={
                        isEn
                          ? "e.g. flow matching molecular dynamics"
                          : "例如：flow matching 分子采样 扩散模型"
                      }
                      className="h-9 w-full rounded-[6px] border border-control-line bg-surface px-3 text-[13.5px] text-ink-strong"
                    />
                  </label>

                  <label className="block space-y-1 text-[12px] font-medium text-ink-muted">
                    <span>{isEn ? "arXiv Category" : "arXiv 学科分类"}</span>
                    <input
                      type="text"
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      className="h-9 w-full rounded-[6px] border border-control-line bg-surface px-3 font-mono text-[13px] text-ink-strong"
                    />
                  </label>

                  <div className="flex items-end">
                    <Button type="submit" variant="primary" disabled={searching} className="h-9">
                      <Search className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                      <span>{searching ? (isEn ? "Searching…" : "检索中…") : isEn ? "Discover" : "开始发现"}</span>
                    </Button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4 border-t border-line pt-3">
                  <label className="inline-flex cursor-pointer items-center gap-2.5 text-[13px] text-ink">
                    <Switch
                      checked={crossList}
                      onCheckedChange={setCrossList}
                      aria-label={isEn ? "Include cross-listed papers" : "包含交叉收录"}
                    />
                    <span>{isEn ? "Include cross-listed papers" : "包含交叉收录论文"}</span>
                  </label>
                  <span className="text-[12px] text-success" role="status" aria-live="polite">
                    {statusMessage}
                  </span>
                </div>
              </form>
            </Card>

            <section className="space-y-3">
              <h2 className="m-0 text-[14.5px] font-semibold text-ink-strong">
                {isEn ? "Discovery Feed" : "最新候选文献"}
              </h2>
              {discoveryItems.length > 0 ? (
                <div className="space-y-2.5">
                  {discoveryItems.slice(0, 15).map((item, idx) => (
                    <Card key={item.id || item.arxiv || idx} className="p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="font-reading text-[16px] font-semibold text-ink-strong">
                            {item.title || item.arxiv || `Paper #${idx + 1}`}
                          </div>
                          {item.authors && item.authors.length > 0 && (
                            <div className="mt-0.5 text-[12px] text-ink-muted">
                              {item.authors.slice(0, 4).join(", ")}
                            </div>
                          )}
                        </div>
                        {item.arxiv && <Badge variant="accent">{item.arxiv}</Badge>}
                      </div>
                      {item.summary && (
                        <p className="mt-2 mb-0 line-clamp-3 font-reading text-[13.5px] leading-relaxed text-ink">
                          {item.summary}
                        </p>
                      )}
                    </Card>
                  ))}
                </div>
              ) : (
                <div className="flex h-13 items-center justify-between rounded-[10px] border border-dashed border-button-line bg-canvas px-4 text-[13px] text-ink-muted">
                  <span>
                    {isEn
                      ? "No cached discovery feed yet. Enter a topic above to run literature discovery."
                      : "暂无缓存的发现列表，请在上方输入研究主题后发起检索。"}
                  </span>
                </div>
              )}
            </section>
          </>
        )}

        {tab === "convert" && (
          <Card>
            <div className="flex items-start justify-between gap-4">
              <div>
                <CardTitle>{isEn ? "Local PDFs & Markdown Status" : "本地 PDF 与结构化正文状态"}</CardTitle>
                <CardDescription>
                  {isEn
                    ? "Track which library PDFs have converted Markdown bodies ready for warm editorial reading."
                    : "查看文献库中各篇 PDF 的 Markdown 转换状态，转换完成后即可在阅读器中以书卷衬线精读。"}
                </CardDescription>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void fetchPapers().then(setPapers).catch(() => {})}
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{isEn ? "Refresh" : "刷新"}</span>
              </Button>
            </div>

            <div className="mt-4 space-y-2">
              {pdfPapers.length > 0 ? (
                pdfPapers.map((paper) => (
                  <div
                    key={paper.id}
                    className="flex items-center justify-between rounded-[8px] border border-line bg-surface px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[13.5px] font-medium text-ink-strong">
                        {paper.title || paper.id}
                      </div>
                      <div className="text-[11.5px] text-ink-muted">
                        {paper.markdown_source?.available
                          ? isEn
                            ? "Markdown ready"
                            : "已生成结构化 Markdown"
                          : isEn
                            ? "PDF only"
                            : "仅 PDF 原件"}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={paper.markdown_source?.available ? "success" : "neutral"}>
                        {paper.markdown_source?.available ? "Markdown" : "PDF"}
                      </Badge>
                      <a
                        href={`/reader?paper=${encodeURIComponent(paper.id)}&ui=modern`}
                        className="inline-flex items-center gap-1 text-[12px] font-medium text-accent no-underline hover:underline"
                      >
                        <BookOpen className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                        <span>{isEn ? "Read" : "阅读"}</span>
                      </a>
                    </div>
                  </div>
                ))
              ) : (
                <div className="flex h-12 items-center justify-between rounded-[8px] border border-dashed border-button-line bg-canvas px-4 text-[13px] text-ink-muted">
                  <span>{isEn ? "No local PDFs imported yet." : "当前尚未导入本地 PDF。"}</span>
                  <a
                    href="/research?ui=modern"
                    className="font-medium text-accent no-underline hover:underline"
                  >
                    {isEn ? "Open Workbench →" : "前往科研工作台 →"}
                  </a>
                </div>
              )}
            </div>
          </Card>
        )}

        {tab === "calendar" && (
          <Card>
            <CardTitle>{isEn ? "Calendar & Reminders Integration" : "系统日历与提醒事项集成"}</CardTitle>
            <CardDescription>
              {isEn
                ? "macOS EventKit integration syncs project tasks and research deadlines."
                : "在 macOS 原生客户端中可通过 EventKit 同步项目实验任务与截止日期。"}
            </CardDescription>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[9px] border border-line bg-surface px-4 py-3">
              <div className="text-[13px] text-ink">
                {reminderSettings?.available
                  ? isEn
                    ? "Native reminder bridge is available."
                    : "本机系统提醒集成已就绪。"
                  : isEn
                    ? "Open inside the native macOS Sci-Station app to authorize EventKit."
                    : "请在 macOS 原生 Sci-Station 桌面端中授权系统日历与提醒访问。"}
              </div>
              <Badge variant={reminderSettings?.available ? "success" : "neutral"}>
                {reminderSettings?.available ? "Ready" : "Native macOS"}
              </Badge>
            </div>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
