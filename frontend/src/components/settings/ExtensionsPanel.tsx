import { useEffect, useState, type ReactNode } from "react";
import {
  changePlugin, loadPlugins, loadProjectMcp, saveProjectMcp,
  type Plugin, type PluginCatalog, type PluginChange, type ProjectMcp,
} from "@/bridge/extensions-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";

const permissions: Record<string, [string, string]> = {
  "round.guidance": ["为所有项目的后续讨论提供指引", "Provide guidance for future rounds in all projects"],
  "report.guidance": ["为所有项目的新报告提供指引", "Provide guidance for new reports in all projects"],
  "code.execute": ["手动运行工具时执行插件代码", "Execute plugin code when you run a tool"],
  "meeting.public_turns": ["读取当前会议的议题与公开发言", "Read the topic and public turns of the current meeting"],
  "meeting.report": ["读取当前会议的议题与定稿报告", "Read the topic and final report of the current meeting"],
};

function Row({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <Card className="flex min-w-0 items-center gap-3 rounded-[10px] px-4 py-3 shadow-none">
      <div className="min-w-0 flex-1">
        <h3 className="m-0 truncate text-sm font-semibold text-ink-strong" title={title}>{title}</h3>
        <CardDescription className="truncate" title={detail}>{detail}</CardDescription>
      </div>
      {children}
    </Card>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return <Card className="rounded-[10px] px-4 py-3 text-sm text-ink-muted shadow-none">{children}</Card>;
}

function Failure({ message, retry, isEn }: { message: string; retry: () => void; isEn: boolean }) {
  return <div role="alert" className="flex items-center gap-2 text-sm text-danger">
    <span className="min-w-0 break-words">{message}</span>
    <Button size="sm" onClick={retry}>{isEn ? "Reload" : "重新加载"}</Button>
  </div>;
}

interface PanelProps {
  projects: ResearchProject[];
  projectId: string | null;
  isEn: boolean;
}

export function ExtensionsPanel({ projects, projectId, isEn }: PanelProps) {
  const [catalog, setCatalog] = useState<PluginCatalog>();
  const [reload, setReload] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [review, setReview] = useState<{ plugin: Plugin; action: "install" | "uninstall" }>();
  const [grants, setGrants] = useState<string[]>([]);
  const [selected, setSelected] = useState(projectId);
  const project = projects.find(p => p.id === selected) ?? (selected ? undefined : projects[0]);

  useEffect(() => setSelected(projectId), [projectId]);
  useEffect(() => {
    const ctrl = new AbortController();
    setError("");
    setCatalog(undefined);
    void loadPlugins(ctrl.signal)
      .then(view => { if (!ctrl.signal.aborted) setCatalog(view); })
      .catch(err => { if (!ctrl.signal.aborted) setError(err.message); });
    return () => ctrl.abort();
  }, [reload]);

  const installed = catalog?.installed ?? [];
  const byId = new Map(installed.map(item => [item.id, item]));
  const available = (catalog?.available ?? []).filter(item => {
    const old = byId.get(item.id);
    return !old || (item.source_id === old.source_id &&
      item.version.localeCompare(old.version, "en", { numeric: true }) > 0);
  });
  const source = catalog?.sources?.find(s => s.id === review?.plugin.source_id);
  const installing = review?.action === "install";
  const updating = installing && byId.has(review.plugin.id);

  function openReview(plugin: Plugin, action: "install" | "uninstall") {
    setNotice("");
    setGrants([]);
    setReview({ plugin, action });
  }

  async function apply(change: PluginChange) {
    setError("");
    setBusy(true);
    setNotice("");
    try {
      setCatalog(await changePlugin(change));
      setNotice(isEn ? "Extension settings saved." : "已保存扩展设置。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReview(undefined);
      setBusy(false);
    }
  }

  return <div className="space-y-6">
    <section className="space-y-2">
      <div>
        <CardTitle>{isEn ? "Installed Extensions" : "已安装的扩展"}</CardTitle>
        <CardDescription>{isEn ? "Changes apply to all projects in this workspace." : "启用或停用当前工作区的扩展，适用于所有项目。"}</CardDescription>
      </div>
      {error && <Failure isEn={isEn} message={error} retry={() => setReload(n => n + 1)} />}
      {!error && !catalog && <Notice>{isEn ? "Loading extensions…" : "正在加载扩展…"}</Notice>}
      {catalog && !installed.length && <Notice>{isEn ? "No extensions installed." : "尚未安装扩展。"}</Notice>}
      {installed.map(plugin => <Row key={plugin.id} title={plugin.name} detail={plugin.description}>
        <Button size="sm" variant="ghost" disabled={busy || !!error}
          aria-label={(isEn ? "Uninstall " : "卸载 ") + plugin.name}
          onClick={() => openReview(plugin, "uninstall")}>{isEn ? "Uninstall" : "卸载"}</Button>
        <Switch aria-label={plugin.name} checked={plugin.enabled} disabled={busy || !!error}
          onCheckedChange={on => void apply({ plugin, action: on ? "enable" : "disable" })} />
      </Row>)}
      <div role="status" className="text-xs text-ink-muted empty:hidden">{notice}</div>
    </section>

    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle>{isEn ? "MCP Connectors" : "MCP 连接器"}</CardTitle>
          <CardDescription>{isEn ? "Manage public MCP resources for one project at a time." : "按项目管理可读取的公开 MCP 资源。"}</CardDescription>
        </div>
        {!!projects.length && <select className="settings-input max-w-[min(100%,15rem)] truncate"
          aria-label={isEn ? "MCP project" : "MCP 所属项目"} value={project?.id ?? ""}
          onChange={event => setSelected(event.target.value)}>
          {!project && <option disabled value="">{isEn ? "Select project" : "选择项目"}</option>}
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>}
      </div>
      {project ? <ProjectConnector key={project.id} project={project} isEn={isEn} /> :
        <Notice>{isEn ? "Select an active project to manage its connector." : "请选择一个活跃项目来管理连接器。"}</Notice>}
    </section>

    {!!available.length && <section className="space-y-2">
      <CardTitle>{isEn ? "Available Extensions" : "可安装的扩展"}</CardTitle>
      {available.map(plugin => <Row key={plugin.source_id + "/" + plugin.id} title={plugin.name}
        detail={plugin.description}>
        <span className="text-xs text-ink-muted">v{plugin.version}</span>
        <Button size="sm" disabled={busy || !!error} onClick={() => openReview(plugin, "install")}
          aria-label={(byId.has(plugin.id) ? (isEn ? "Update " : "更新 ") : (isEn ? "Install " : "安装 ")) + plugin.name}>
          {byId.has(plugin.id) ? (isEn ? "Update" : "更新") : (isEn ? "Install" : "安装")}
        </Button>
      </Row>)}
    </section>}

    {review && <Dialog open onOpenChange={open => { if (!open && !busy) setReview(undefined); }}>
      <DialogContent title={installing ? (isEn ? "Review extension" : "确认扩展权限") : (isEn ? "Uninstall extension?" : "卸载扩展？")}
        closeLabel={isEn ? "Close" : "关闭"}
        footer={<>
          <Button disabled={busy} onClick={() => setReview(undefined)}>{isEn ? "Cancel" : "取消"}</Button>
          <Button variant={installing ? "primary" : "danger"}
            disabled={busy || (installing && !review.plugin.capabilities.every(c => grants.includes(c)))}
            onClick={() => void apply(installing
              ? { action: "install", plugin: review.plugin, grants }
              : { action: "uninstall", plugin: review.plugin })}>
            {updating ? (isEn ? "Update" : "确认更新") : installing ? (isEn ? "Install and enable" : "安装并启用") : (isEn ? "Uninstall" : "确认卸载")}
          </Button>
        </>}>
        <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
          <div>
            <strong>{review.plugin.name} · {review.plugin.version}</strong>
            <CardDescription>{review.plugin.id} · {review.plugin.author}</CardDescription>
            <CardDescription>{isEn ? "Source" : "来源"} · {source?.name || review.plugin.source_id}
              {source?.builtin ? (isEn ? " (built-in)" : "（内置）") : source?.url && " · " + source.url}</CardDescription>
          </div>
          <p>{review.plugin.description}</p>
          {installing ? <div className="space-y-2">
            {updating && <p>{isEn ? "The current on/off setting will be retained." : "更新后保留当前启用状态。"}</p>}
            <p className="font-medium">{review.plugin.capabilities.length
              ? (isEn ? "Grant the following permissions" : "授予以下权限")
              : (isEn ? "No permissions required." : "此版本无需授权。")}</p>
            {review.plugin.capabilities.map(cap => <label key={cap} className="flex items-start gap-2">
              <input type="checkbox" className="mt-1 accent-accent" checked={grants.includes(cap)}
                onChange={event => setGrants(event.target.checked ? [...grants, cap] : grants.filter(c => c !== cap))} />
              {permissions[cap]?.[isEn ? 1 : 0] ?? cap}
            </label>)}
          </div> : <p>{isEn ? "This removes the extension from all projects in this workspace." : "此工作区的所有项目将不再使用该扩展。"}</p>}
        </div>
      </DialogContent>
    </Dialog>}
  </div>;
}

function validEndpoint(value: string) {
  if (!value.trim()) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function ProjectConnector({ project, isEn }: { project: ResearchProject; isEn: boolean }) {
  const [saved, setSaved] = useState<ProjectMcp>();
  const [draft, setDraft] = useState<ProjectMcp>();
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const ctrl = new AbortController();
    setSaved(undefined);
    setError("");
    void loadProjectMcp(project.id, ctrl.signal)
      .then(data => { if (!ctrl.signal.aborted) setSaved(data); })
      .catch(err => { if (!ctrl.signal.aborted) setError(err.message); });
    return () => ctrl.abort();
  }, [project.id, reload]);

  async function confirm(next: ProjectMcp) {
    setBusy(true);
    setNotice("");
    try {
      setSaved(await saveProjectMcp(project.id, { ...next, endpoint: next.endpoint.trim() }));
      setNotice(isEn ? "Connector saved." : "已保存连接器。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setDraft(undefined);
    }
  }

  if (error) return <Failure isEn={isEn} message={error} retry={() => setReload(n => n + 1)} />;
  if (!saved) return <Notice>{isEn ? "Loading connector…" : "正在读取连接器…"}</Notice>;
  const toggling = draft && draft.mcpEnabled !== saved.mcpEnabled;
  const invalid = draft && !toggling && !validEndpoint(draft.endpoint);
  return <>
    <Row title={isEn ? "Public resources" : "公开资源"} detail={saved.endpoint || (isEn ? "No endpoint configured." : "尚未配置服务地址。")}>
      <Button size="sm" variant={saved.endpoint ? "ghost" : "secondary"} onClick={() => setDraft(saved)}>
        {saved.endpoint ? (isEn ? "Edit" : "编辑") : (isEn ? "Configure" : "配置")}
      </Button>
      {saved.endpoint && <Switch aria-label={project.name + " MCP"} checked={saved.mcpEnabled}
        onCheckedChange={mcpEnabled => setDraft({ ...saved, mcpEnabled })} />}
    </Row>
    <div role="status" className="text-xs text-ink-muted empty:hidden">{notice}</div>
    {draft && <Dialog open onOpenChange={open => { if (!open && !busy) setDraft(undefined); }}>
      <DialogContent title={toggling
        ? (draft.mcpEnabled ? (isEn ? "Enable MCP?" : "启用 MCP？") : (isEn ? "Disable MCP?" : "停用 MCP？"))
        : (isEn ? "MCP connector" : "MCP 连接器")}
        closeLabel={isEn ? "Close" : "关闭"}
        footer={<>
          <Button disabled={busy} onClick={() => setDraft(undefined)}>{isEn ? "Cancel" : "取消"}</Button>
          <Button variant="primary" disabled={busy || invalid || (!draft.endpoint.trim() && draft.mcpEnabled)
            || (!toggling && draft.endpoint.trim() === saved.endpoint)}
            onClick={() => void confirm(draft)}>
            {toggling ? (isEn ? "Confirm" : "确认") : (isEn ? "Save" : "保存")}
          </Button>
        </>}>
        <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
          <strong>{project.name}</strong>
          {toggling ? <p>{draft.endpoint}</p> : <label className="block space-y-2">
            <span>{isEn ? "Public HTTPS endpoint" : "公开 HTTPS 服务地址"}</span>
            <input type="url" maxLength={2048} className="settings-input block w-full" value={draft.endpoint}
              placeholder="https://example.org/mcp" disabled={busy} aria-invalid={invalid}
              onChange={event => setDraft({ ...draft, endpoint: event.target.value })} />
          </label>}
          {invalid && <p role="alert" className="text-xs text-danger">
            {isEn ? "Enter an HTTPS address on port 443." : "请填写使用 443 端口的有效 HTTPS 地址。"}
          </p>}
          {!toggling && <p className="text-xs text-ink-muted">
            {isEn ? "Omit credentials, query strings and fragments. " : "地址中不可包含凭据、查询参数或片段。"}
            {saved.mcpEnabled
              ? (isEn ? "This change will apply to an enabled connector." : "该连接器已启用，保存后新地址将立即生效。")
              : saved.endpoint ? (isEn ? "Clear the address to remove it." : "清空并保存可移除地址。")
                : (isEn ? "Enable the connector after saving." : "保存后可通过开关启用连接器。")}
          </p>}
        </div>
      </DialogContent>
    </Dialog>}
  </>;
}
