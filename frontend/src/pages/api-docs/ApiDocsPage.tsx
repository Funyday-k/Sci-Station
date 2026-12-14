import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, Download } from "lucide-react";
import { requestJSON } from "@/bridge/api-client";
import { useAppearance, useInterfaceLanguage } from "@/bridge/appearance";
import { useAppLocation, withModernQuery } from "@/bridge/router";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { useSettingsSidebar } from "@/pages/settings/SettingsPage";
import { groupsFor, type ApiOperation } from "../../../../web/static/modules/api/operations.js";

function OperationTable({ tag, rows, isEn }: { tag: string; rows: ApiOperation[]; isEn: boolean }) {
  return <div className="min-w-0 overflow-x-auto rounded-md border border-line bg-surface">
    <table className="w-full table-fixed border-collapse text-left text-sm">
      <caption className="p-3 text-left font-semibold text-ink-strong">
        {tag || (isEn ? "Other operations" : "其他操作")}
      </caption>
      <thead className="bg-subtle text-ink-strong">
        <tr>
          <th scope="col" className="w-[43%] p-3">{isEn ? "Method and path" : "方法与路径"}</th>
          <th scope="col" className="w-[41%] p-3">{isEn ? "Operation and request" : "操作与请求"}</th>
          <th scope="col" className="p-3">{isEn ? "Responses" : "响应"}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(operation => <tr key={operation.method + operation.path} className="border-t border-line align-top [overflow-wrap:anywhere]">
          <td className="p-3">
            <Badge variant="neutral">{operation.method}</Badge>{" "}<code>{operation.path}</code>
          </td>
          <td className="p-3">
            <p className="m-0 text-ink-strong">{operation.summary}</p>
            {operation.parameters.length > 0 && <p className="mt-1 mb-0 text-ink-muted">
              {isEn ? "Parameters: " : "参数："}{operation.parameters.map(({ name, location, required }) =>
                `${name} (${location}${required ? (isEn ? ", required" : "，必填") : ""})`
              ).join(", ")}
            </p>}
            {operation.requestTypes.length > 0 && <p className="mt-1 mb-0 text-ink-muted">
              {isEn ? "Body: " : "请求体："}{operation.requestTypes.join(", ")}
              {operation.requestRequired && (isEn ? " (required)" : "（必填）")}
            </p>}
          </td>
          <td className="p-3">
            {operation.statuses.join(", ")}
            {operation.responseTypes.length > 0 && <p className="mt-1 mb-0 text-ink-muted">{operation.responseTypes.join(", ")}</p>}
          </td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

export function ApiDocsPage() {
  const appearance = useAppearance();
  const { locale } = useInterfaceLanguage();
  const { hash, search } = useAppLocation();
  const sidebar = useSettingsSidebar(locale, "about");
  const isEn = locale === "en";
  const title = isEn ? "Local API Guide" : "本机 API 文档";
  const [groups, setGroups] = useState<Map<string, ApiOperation[]>>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState("");
  const project = new URLSearchParams(search).get("project");
  const aboutPath = "/settings?" + new URLSearchParams(project ? { section: "about", project } : { section: "about" });

  useEffect(() => {
    setFailed(false);
    const controller = new AbortController();
    void requestJSON<unknown>("/openapi.json", { signal: controller.signal })
      .then(contract => {
        if (!controller.signal.aborted) setGroups(groupsFor(contract));
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    const target = document.getElementById(hash.slice(1));
    if (target instanceof HTMLDetailsElement) target.open = true;
    if (target) target.scrollIntoView();
    else if (!hash) document.getElementById("main-content")?.scrollTo?.(0, 0);
  }, [hash]);

  const matching = useMemo(() => {
    const words = filter.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return [...(groups ?? [])].flatMap(([tag, rows]) => {
      const visible = words.length === 0 ? rows : rows.filter(operation => {
        const searchable = [tag, operation.method, operation.path, operation.summary,
          ...operation.parameters.map(parameter => parameter.name), ...operation.statuses,
          ...operation.requestTypes, ...operation.responseTypes].join(" ").toLowerCase();
        return words.every(word => searchable.includes(word));
      });
      return visible.length ? [{ tag, rows: visible }] : [];
    });
  }, [filter, groups]);

  return <AppShell {...sidebar} title={title} breadcrumbParent={isEn ? "Settings" : "设置"} locale={locale}
    theme={appearance.theme} readingFont={appearance.readingFont} onSelectColorSuite={appearance.setColorTheme}
    onToggleTheme={() => appearance.setTheme(appearance.theme === "dark" ? "light" : "dark")}
    onToggleReadingFont={() => appearance.setReadingFont(appearance.readingFont === "serif" ? "sans" : "serif")}>
    <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 text-ink sm:px-7">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="m-0 font-reading text-2xl font-semibold tracking-tight text-ink-strong">{title}</h1>
          <a href={withModernQuery(aboutPath)} className={buttonVariants({ variant: "ghost", size: "sm" })}>
            <ChevronLeft className="size-4" aria-hidden="true" />{isEn ? "Back to About" : "返回关于"}
          </a>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink-muted">
            {isEn ? "Service address " : "服务地址 "}<code className="text-ink">{window.location.origin}</code>
          </p>
          <a href="/openapi.json" download="sci-station-openapi.json" className={buttonVariants({ variant: "primary" })}>
            <Download className="size-4" aria-hidden="true" />{isEn ? "Download OpenAPI 3.1" : "下载 OpenAPI 3.1"}
          </a>
        </div>
      </div>
      <Card aria-labelledby="requests" className="space-y-2 text-sm">
        <CardTitle id="requests">{isEn ? "Request conventions" : "请求约定"}</CardTitle>
        <p>{isEn ? "Include the local request marker where required by the contract: " : "按契约要求携带本机请求标记 "}
          <code>X-Sci-Station: 1</code>{isEn ? "." : "。"}</p>
        <p>{isEn
          ? "Use a loopback Host with the current port. If present, Origin must match the service exactly. Operations requiring a desktop session specify the corresponding proof header in the contract."
          : "使用当前端口的回环 Host。若提供 Origin，须与服务地址完全匹配。需要桌面会话的操作在契约中列明对应的凭证标头。"}</p>
        <details id="research-api" className="space-y-2 border-t border-line pt-3">
          <summary className="cursor-pointer font-medium text-ink-strong">{isEn ? "Additional workspace operations" : "科研工作区辅助接口"}</summary>
          <p>{isEn ? "Sci-Station also uses auxiliary routes for the following workflows." : "以下工作流还使用契约未覆盖的辅助接口。"}</p>
          <ul className="list-disc space-y-1 ps-5">
            <li>{isEn ? "Project tasks and materials, some Wiki operations, review records and workspace layout." : "项目任务和材料、部分 Wiki 操作、审阅记录及工作区布局。"}</li>
            <li>{isEn ? "Library organization, recommendations, reading progress and annotations." : "文献库组织、推荐、阅读进度及标注。"}</li>
            <li>{isEn ? "AI Lab conversation management, run review, skills and connectors." : "AI 实验室会话管理、运行回顾、技能及连接器。"}</li>
            <li>{isEn ? "Research tools for discovery, calendars, reminders and MinerU conversion." : "文献发现、日历、提醒及 MinerU 转换等科研工具。"}</li>
          </ul>
        </details>
      </Card>
      <section aria-labelledby="api-operations-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle id="api-operations-heading">{isEn ? "Published operations" : "已发布操作"}</CardTitle>
          {groups && <input type="search" className="settings-input w-full max-w-xs"
            aria-label={isEn ? "Search API operations" : "搜索 API 操作"}
            placeholder={isEn ? "Search method, path or operation…" : "搜索方法、路径或操作…"}
            value={filter} onChange={event => setFilter(event.target.value)} />}
        </div>
        {failed ? <div role="alert" className="flex flex-wrap items-center gap-2">
          {isEn ? "Could not load the operation list." : "无法加载接口列表。"}
          <Button size="sm" onClick={() => setAttempt(value => value + 1)}>{isEn ? "Retry" : "重试"}</Button>
        </div>
          : !groups ? <p role="status">{isEn ? "Loading the OpenAPI contract…" : "正在加载 OpenAPI 契约…"}</p>
          : matching.length === 0 && <p role="status">{isEn ? "No matching operations." : "没有符合条件的操作。"}</p>}
        {matching.map(({ tag, rows }) => <OperationTable key={tag} tag={tag} rows={rows} isEn={isEn} />)}
      </section>
      <a href="/openapi.json" className="text-sm font-medium text-accent hover:underline" target="_blank" rel="noreferrer">
        {isEn ? "View the full OpenAPI JSON" : "查看完整 OpenAPI JSON"}
      </a>
    </div>
  </AppShell>;
}
