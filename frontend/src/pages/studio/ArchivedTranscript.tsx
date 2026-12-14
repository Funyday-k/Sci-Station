import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { useAppearance, useInterfaceLanguage } from "@/bridge/appearance";
import { fetchLabSession, type LabSession } from "@/bridge/lab-api";
import { fetchProjects, getCachedProjects } from "@/bridge/studio-api";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";

// An older archive has no project grant. Show only the recorded speech, verbatim,
// even when a previous application run left the saved status as "running".
export function ArchivedTranscript({ id, hash }: { id: string; hash: string }) {
  const { locale } = useInterfaceLanguage();
  const appearance = useAppearance();
  const isEn = locale === "en";
  const [projects, setProjects] = useState(getCachedProjects);
  const [record, setRecord] = useState<LabSession | null>();

  useEffect(() => {
    let live = true;
    void fetchProjects().then(list => { if (live) setProjects(list); }).catch(() => {});
    void fetchLabSession(id).then(session => {
      if (live) setRecord(session.id === id && session.project && !session.project_id ? session : null);
    }).catch(() => { if (live) setRecord(null); });
    return () => { live = false; };
  }, [id]);

  useEffect(() => {
    if (!record || !hash.startsWith("#round-")) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [record, hash]);

  return <AppShell title={isEn ? "Conversation history" : "历史会话"} breadcrumbParent={isEn ? "AI Assistant" : "AI 助手"}
    projects={projects} locale={locale} theme={appearance.theme} readingFont={appearance.readingFont}
    onSelectColorSuite={appearance.setColorTheme}
    onToggleTheme={() => appearance.setTheme(appearance.theme === "dark" ? "light" : "dark")}
    onToggleReadingFont={() => appearance.setReadingFont(appearance.readingFont === "serif" ? "sans" : "serif")}>
    <div className="mx-auto max-w-[76ch] space-y-5 px-5 py-6 text-ink [overflow-wrap:anywhere]">
      {record === undefined ? <p role="status">{isEn ? "Loading record…" : "正在加载会话记录…"}</p>
        : !record ? <p role="alert">{isEn ? "This record is unavailable." : "无法读取这份会话记录。"}</p>
        : <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Badge>{isEn ? "Read-only session record" : "只读会话记录"}</Badge>
            <a href={`/api/studio/sessions/${encodeURIComponent(id)}/export.md`} download
              className={buttonVariants({ size: "sm" })}>
              <Download className="size-4" aria-hidden="true" />{isEn ? "Export Markdown" : "导出 Markdown"}
            </a>
          </div>
          <h1 id="transcript-title" className="font-reading text-2xl font-semibold text-ink-strong">
            {record.title || record.topic}
          </h1>
          {record.title && <p className="whitespace-pre-wrap leading-relaxed">{record.topic}</p>}
          {!record.rounds?.length && <p className="text-sm text-ink-muted">
            {isEn ? "No saved rounds." : "暂无已保存的轮次。"}
          </p>}
          {record.rounds?.map(round => <Card key={round.number} id={`round-${round.number}`} className="scroll-mt-4 space-y-4">
            <CardTitle>{isEn ? `Round ${round.number}` : `第 ${round.number} 轮`}</CardTitle>
            {round.note && <div>
              <h3 className="mb-1 text-sm font-semibold text-ink-strong">{isEn ? "Host" : "主持人"}</h3>
              <p className="whitespace-pre-wrap leading-relaxed">{round.note}</p>
            </div>}
            {round.turns?.map((turn, index) => turn.text && <article key={index}
              id={`round-${round.number}-${turn.seat}`} className="scroll-mt-4 border-t border-line pt-3">
              <h3 className="mb-1 text-sm font-semibold text-ink-strong">
                {turn.model_label || turn.seat} {turn.model && <small className="font-normal text-ink-muted">{turn.model}</small>}
              </h3>
              <p className="whitespace-pre-wrap leading-relaxed">{turn.text}</p>
            </article>)}
          </Card>)}
        </>}
    </div>
  </AppShell>;
}
