import { useEffect, useRef, useState } from "react";
import { ChevronLeft, Plus } from "lucide-react";
import { ApiError, requestJSON } from "@/bridge/api-client";
import { useAppearance, useInterfaceLanguage } from "@/bridge/appearance";
import {
  authorPromptTurn, decidePromptReview, fetchPromptLibrary, previewPromptChange,
  type PromptAuthorDraft, type PromptAuthorTurn, type PromptChangeInput, type PromptLibrary,
  type PromptReview, type PromptSurface, type PromptTemplate, type PromptTemplateDraft,
} from "@/bridge/prompts-api";
import { useAppLocation, useSpaLeaveGuard, withModernQuery } from "@/bridge/router";
import { fetchModelCatalog, type ModelCatalogResponse, type WorkspaceModule } from "@/bridge/studio-api";
import { AppShell } from "@/components/layout/AppShell";
import { ModelPicker } from "@/components/ai/ModelPicker";
import type { ModelOption } from "@/components/ai/model-picker-options";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import { useSettingsSidebar } from "@/pages/settings/SettingsPage";

const purposes = {
  planner: ["议程规划", "Agenda planning", "根据当前议题与材料规划圆桌议程。", "Plan a roundtable agenda from the current topic and materials."],
  tool_loop: ["讨论与追问", "Discussion and follow-ups", "引导讨论、追问和已授权的工具调用。", "Guide discussion, follow-ups and authorized tool calls."],
  paper_summary: ["单席论文精读", "Single-seat paper reading", "围绕研究问题精读给定论文并引用证据。", "Read the supplied paper in depth and cite evidence for the research question."],
} satisfies Record<PromptSurface, string[]>;
const surfaces = Object.keys(purposes) as PromptSurface[];
const formLabel = "grid min-w-0 gap-1.5 text-sm font-medium text-ink";

function editorDraft(surface: PromptSurface, template?: PromptTemplate): PromptTemplateDraft {
  return {
    surface, id: template?.id ?? "", title: template?.title ?? "", description: template?.description ?? "",
    system: template?.system ?? "", body: template?.body ?? "", active: template?.active ?? false,
    enabled: template?.enabled ?? true,
  };
}

function selectTemplate(library: PromptLibrary, surface: PromptSurface, id?: string) {
  const items = library.templates.filter(item => item.surface === surface);
  return editorDraft(surface, id === undefined
    ? items.find(item => item.active) ?? items[0]
    : items.find(item => item.id === id));
}

function isEdited(draft: PromptTemplateDraft, saved?: PromptTemplate) {
  return JSON.stringify(draft) !== JSON.stringify(editorDraft(draft.surface, saved));
}

function templateState(item: PromptTemplateDraft, en: boolean) {
  if (item.active) return en ? "Default" : "默认";
  if (item.enabled) return en ? "Enabled" : "已启用";
  return en ? "Disabled" : "已停用";
}

function isConflict(error: unknown) {
  return error instanceof ApiError && error.status === 409;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function ReviewVersion({ item, heading, en }: { item: PromptTemplate | null; heading: string; en: boolean }) {
  return <section className="min-w-0 space-y-2 rounded-md border border-line bg-surface p-3">
    <h3 className="text-xs font-semibold text-ink-muted">{heading}</h3>
    {item ? <>
      <p className="break-words font-semibold text-ink-strong">{item.title}</p>
      <div className="flex items-center gap-2 text-xs text-ink-muted"><Badge>{templateState(item, en)}</Badge>v{item.version}</div>
      {[item.description, item.system, item.body].map((value, index) => value && (
        <p key={index} className="whitespace-pre-wrap break-words text-sm">{value}</p>
      ))}
    </> : <p className="text-sm text-ink-muted">{en ? "No template" : "无模板"}</p>}
  </section>;
}

type CatalogModel = ModelOption & { efforts?: string[] };
const effortLabels: Record<string, [string, string]> = {
  auto: ["自动", "Auto"], none: ["无", "None"], minimal: ["极低", "Minimal"], low: ["低", "Low"],
  medium: ["中", "Medium"], high: ["高", "High"], xhigh: ["极高", "Extra high"], max: ["最大", "Max"], ultra: ["超高", "Ultra"],
};

function AuthorInterview({ en, project, selection, revision, locked, onReview, onConflict, onClose }: {
  en: boolean; project: string; selection: PromptTemplateDraft; revision: number; locked: boolean;
  onReview: (draft: PromptAuthorDraft) => void; onConflict: () => void; onClose: () => void;
}) {
  const purpose = purposes[selection.surface][en ? 1 : 0];
  const [message, setMessage] = useState(() => en
    ? `Help me develop ${selection.title || "a new template"} for ${purpose}. Ask about the scenario, role, output and boundaries before proposing a draft.`
    : `请通过访谈帮我为「${purpose}」完善${selection.title ? "模板「" + selection.title + "」" : "一套新模板"}。请先询问具体场景、角色约束、输出结构与边界要求，再生成可审核的草稿。`);
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [catalogReady, setCatalogReady] = useState(false);
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("auto");
  const [turns, setTurns] = useState<PromptAuthorTurn[]>([]);
  const [draft, setDraft] = useState<PromptAuthorDraft>();
  const priorDraft = useRef<PromptAuthorDraft>(undefined);
  const request = useRef<AbortController | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    void fetchModelCatalog().then((catalog: ModelCatalogResponse & { default_model?: string }) => {
      if (!live) return;
      const items = (catalog.models ?? []).map(item => ({ ...item, label: item.label || item.id }));
      setModels(items);
      setModel(items.find(item => item.id === catalog.default_model)?.id ?? items[0]?.id ?? "");
      setCatalogReady(true);
    }).catch(e => { if (live) setError(errorText(e)); });
    return () => { live = false; request.current?.abort(); };
  }, []);

  const efforts = [...new Set(["auto", ...(models.find(item => item.id === model)?.efforts ?? [])])];
  async function send() {
    if (request.current || !model || !message.trim() || locked) return;
    const nextTurn = { role: "user", text: message.trim() } as const;
    // The author endpoint accepts 15 alternating turns, including the opening exchange.
    const history = turns.length > 14 ? [...turns.slice(0, 2), ...turns.slice(-12)] : turns;
    const controller = new AbortController();
    request.current = controller;
    setSending(true);
    setError("");
    try {
      const result = await authorPromptTurn({
        revision, surface: selection.surface, template_id: selection.id, project, model,
        effort, language: en ? "en" : "zh-Hans", turns: [...history, nextTurn], prior_draft: priorDraft.current,
      }, controller.signal);
      if (controller.signal.aborted) return;
      setTurns([...turns, nextTurn, { role: "assistant", text: result.message }]);
      setMessage("");
      setDraft(result.draft);
      if (result.draft) priorDraft.current = result.draft;
    } catch (e) {
      if (!controller.signal.aborted) {
        if (isConflict(e)) onConflict();
        else setError(errorText(e));
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSending(false);
    }
  }

  return <div className="mt-4 space-y-4 border-t border-line pt-4">
    <div className="flex flex-wrap items-end gap-3">
      <div className={formLabel}>
        <span>{en ? "Linked model" : "已链接模型"}</span>
        <ModelPicker models={models} selectedId={model} en={en} disabled={sending || locked}
          label={en ? "Linked model" : "已链接模型"}
          placeholder={en ? "No model selected" : "未选择模型"}
          className="h-8 border border-line bg-surface"
          onSelect={next => { setModel(next); setEffort("auto"); }} />
      </div>
      <label className={formLabel}>{en ? "Reasoning effort" : "思考程度"}
        <select className="settings-input" value={effort} disabled={!model || sending || locked}
          onChange={event => setEffort(event.target.value)}>
          {efforts.map(value => <option key={value} value={value}>{effortLabels[value]?.[en ? 1 : 0] ?? value}</option>)}
        </select>
      </label>
    </div>
    {catalogReady && !model && <p role="status" className="text-sm text-ink-muted">
      {en ? "Link a model in Models & Providers to start the interview." : "请先在「模型与服务商」链接模型，再开始访谈。"}
    </p>}
    {turns.length > 0 && <ol role="log" aria-label={en ? "Interview" : "访谈记录"} className="space-y-3">
      {turns.map((turn, index) => <li key={index} className="min-w-0">
        <strong className="text-xs text-ink-muted">{turn.role === "user" ? (en ? "You" : "你") : "AI"}</strong>
        <p className="whitespace-pre-wrap break-words text-sm">{turn.text}</p>
      </li>)}
    </ol>}
    <form className="space-y-3" onSubmit={event => { event.preventDefault(); void send(); }}>
      <label className={formLabel}>{en ? "Message to AI" : "发给 AI 的消息"}
        <textarea autoFocus required maxLength={4000} rows={3} className="settings-input" value={message}
          disabled={sending || locked} onChange={event => setMessage(event.target.value)} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={!message.trim() || !model || sending || locked}>
          {sending ? (en ? "Waiting for AI…" : "等待 AI 回复…") : (en ? "Send" : "发送")}
        </Button>
        <Button variant="ghost" onClick={onClose} disabled={locked}>{en ? "Close interview" : "关闭访谈"}</Button>
      </div>
    </form>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {draft && <div className="space-y-2 rounded-md bg-subtle p-3">
      <h3 className="break-words font-semibold">{draft.title}</h3>
      {[draft.description, draft.system, draft.body].map((value, index) => value && (
        <p key={index} className="whitespace-pre-wrap break-words text-sm">{value}</p>
      ))}
      <Button disabled={locked || sending} onClick={() => onReview(draft)}>{en ? "Review and save draft" : "审核并保存草稿"}</Button>
    </div>}
  </div>;
}

function PromptWorkbench({ project }: { project: string }) {
  const { locale } = useInterfaceLanguage();
  const en = locale === "en";
  const appearance = useAppearance();
  const sidebar = useSettingsSidebar(locale, "cli");
  const [library, setLibrary] = useState<PromptLibrary>();
  const [draft, setDraft] = useState(() => editorDraft("planner"));
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [status, setStatus] = useState("");
  const [reviewError, setReviewError] = useState("");
  const [pending, setPending] = useState<{ review: PromptReview; input: PromptChangeInput; fromAI: boolean }>();
  const [interview, setInterview] = useState(false);
  const titleField = useRef<HTMLInputElement>(null);
  const generation = useRef(0);

  const surface = draft.surface;
  const items = library?.templates.filter(item => item.surface === surface) ?? [];
  const active = items.find(item => item.active);
  const selected = items.find(item => item.id === draft.id);
  const dirty = isEdited(draft, selected);
  const locked = busy || !!pending || !library || loadFailed;
  const title = en ? "Prompt Management" : "提示词管理";
  const settingsUrl = withModernQuery("/settings?section=cli" + (project ? "&project=" + encodeURIComponent(project) : ""));
  const manualNotice = en ? "Save your manual edits before co-writing." : "请先保存手动修改，再与 AI 协作。";
  const discardQuestion = en ? "Discard unsaved changes?" : "放弃未保存的修改？";
  useSpaLeaveGuard(dirty ? () => window.confirm(discardQuestion) : null);

  async function loadLibrary(preserveEditor = false, notice = "") {
    const ticket = ++generation.current;
    setBusy(true);
    setLoadFailed(false);
    try {
      const updated = await fetchPromptLibrary();
      if (ticket !== generation.current) return;
      setLibrary(updated);
      setDraft(current => {
        if (!preserveEditor || !library) return selectTemplate(updated, current.surface);
        const previous = library.templates.find(item => item.id === current.id);
        const refreshed = updated.templates.find(item => item.id === current.id);
        if (!isEdited(current, previous)) return selectTemplate(updated, current.surface, refreshed?.id);
        // A template removed elsewhere can still be reviewed and saved as a new one.
        return refreshed ? current : { ...current, id: "" };
      });
      setStatus(notice);
    } catch (e) {
      if (ticket !== generation.current) return;
      setStatus(errorText(e));
      setLoadFailed(true);
    } finally {
      if (ticket === generation.current) setBusy(false);
    }
  }

  useEffect(() => {
    void loadLibrary();
    return () => { ++generation.current; };
  }, []);
  useEffect(() => { document.title = title + " · Sci-Station"; }, [title]);
  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ""; }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function mayLeave() {
    return !locked && (!dirty || window.confirm(discardQuestion));
  }

  function changeEditor(next: PromptSurface, id?: string) {
    if (!library || !mayLeave()) return false;
    setInterview(false);
    setStatus("");
    setDraft(selectTemplate(library, next, id));
    return true;
  }

  async function reloadAfterConflict() {
    setPending(undefined);
    setInterview(false);
    await loadLibrary(true, en ? "The prompt library changed. Check the refreshed templates and preview again."
      : "提示词库已更新，请核对最新模板并重新预览。");
  }

  async function openInterview() {
    if (locked) return;
    if (dirty) { setStatus(manualNotice); return; }
    setBusy(true);
    setStatus("");
    try {
      const scope = project ? "?project=" + encodeURIComponent(project) : "";
      const { modules } = await requestJSON<{ modules: WorkspaceModule[] }>("/api/research/modules" + scope);
      if (modules.some(item => item.id === "ai-lab" && item.effective)) setInterview(true);
      else setStatus(en ? "AI Chat is disabled in this scope." : "此范围未启用 AI 对话。");
    } catch (e) {
      setStatus(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function preview(input: PromptChangeInput, fromAI = false) {
    if (locked) return;
    if (fromAI && dirty) { setStatus(manualNotice); return; }
    setStatus("");
    setReviewError("");
    setBusy(true);
    try {
      const review = await previewPromptChange(input);
      setPending({ review, input, fromAI });
    } catch (e) {
      if (isConflict(e)) await reloadAfterConflict();
      else setStatus(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function decide(action: "apply" | "discard") {
    if (!pending || busy) return;
    setBusy(true);
    setReviewError("");
    try {
      const updated = await decidePromptReview({ id: pending.review.id, action });
      setLibrary(updated);
      if (action === "apply") {
        const { input, review } = pending;
        const nextId = input.action === "remove" ? undefined
          : input.action === "edit" ? input.template.id || review.changes.find(c => !c.before)?.after?.id
          : draft.id;
        setDraft(selectTemplate(updated, surface, nextId));
        setInterview(false);
        setStatus(en ? "Prompt library saved." : "提示词库已保存。");
      } else {
        setStatus(en ? "Changes cancelled." : "已取消修改。");
      }
      setPending(undefined);
    } catch (e) {
      if (isConflict(e)) await reloadAfterConflict();
      else setReviewError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function copyTemplate() {
    if (!selected || !library || !mayLeave()) return;
    const suffix = en ? " (copy)" : "（副本）";
    const copyTitle = Array.from(selected.title).slice(0, 80 - suffix.length).join("") + suffix;
    void preview({ revision: library.revision, action: "edit",
      template: { ...editorDraft(surface, selected), id: "", active: false, title: copyTitle } });
  }

  return <AppShell {...sidebar} title={title} breadcrumbParent={en ? "Settings" : "设置"} locale={locale}
    theme={appearance.theme} readingFont={appearance.readingFont} onSelectColorSuite={appearance.setColorTheme}
    onToggleTheme={() => appearance.setTheme(appearance.theme === "dark" ? "light" : "dark")}
    onToggleReadingFont={() => appearance.setReadingFont(appearance.readingFont === "serif" ? "sans" : "serif")}>
    <div className="min-h-full bg-canvas px-4 py-6 text-ink sm:px-7">
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-reading text-2xl font-semibold tracking-tight text-ink-strong">{title}</h1>
          <div className="flex flex-wrap gap-2">
            <a href={settingsUrl} className={buttonVariants({ variant: "ghost", size: "sm" })}>
              <ChevronLeft aria-hidden="true" className="size-4" />{en ? "Back to AI settings" : "返回 AI 设置"}
            </a>
            <Button size="sm" disabled={locked} onClick={() => { if (changeEditor(surface, "")) titleField.current?.focus(); }}>
              <Plus aria-hidden="true" className="size-4" />{en ? "New template" : "新建模板"}
            </Button>
          </div>
        </div>

        <div role="tablist" aria-label={en ? "Prompt uses" : "提示词用途"} className="flex w-fit max-w-full flex-wrap gap-1 rounded-md bg-subtle p-1">
          {surfaces.map((key, index) => <button key={key} id={"purpose-" + key} role="tab" aria-controls="prompt-panel"
            aria-selected={key === surface} tabIndex={key === surface ? 0 : -1} disabled={locked}
            className={cn("rounded px-3 py-1.5 text-sm", key === surface ? "bg-surface font-semibold text-ink-strong shadow-xs" : "text-ink-muted hover:bg-hover")}
            onClick={() => { if (key !== surface) changeEditor(key); }}
            onKeyDown={event => {
              const next = { ArrowRight: (index + 1) % surfaces.length, ArrowLeft: (index + surfaces.length - 1) % surfaces.length,
                Home: 0, End: surfaces.length - 1 }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              if (next !== index && changeEditor(surfaces[next])) document.getElementById("purpose-" + surfaces[next])?.focus();
            }}>{purposes[key][en ? 1 : 0]}</button>)}
        </div>

        <div role="status" aria-live="polite" className="text-sm text-ink-muted empty:hidden">{status || (!library && !loadFailed && (en ? "Loading templates…" : "正在读取模板…"))}</div>
        {loadFailed && <Button onClick={() => void loadLibrary(dirty)}>{en ? "Reload templates" : "重新加载模板"}</Button>}
        <div role="tabpanel" id="prompt-panel" aria-labelledby={"purpose-" + surface} className="space-y-4">
          <Card>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="accent">{en ? "Current default" : "当前默认"}</Badge>
              <CardTitle className="min-w-0 flex-1 break-words">{active?.title || (en ? "Built-in prompt" : "内置提示词")}</CardTitle>
              <Button size="sm" disabled={locked || !active} onClick={() => {
                if (library && mayLeave()) void preview({ revision: library.revision, action: "restore", template: { surface } });
              }}>{en ? "Restore built-in default" : "恢复内置默认"}</Button>
            </div>
            <p className="mt-3 max-h-32 overflow-auto whitespace-pre-wrap break-words text-sm text-ink-muted">
              {active ? [active.system, active.body].filter(Boolean).join("\n") : purposes[surface][en ? 3 : 2]}
            </p>
          </Card>

          <div className="grid items-start gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
            <Card className="min-w-0">
              <CardTitle>{en ? "Templates" : "模板列表"}</CardTitle>
              {items.length ? <ul className="mt-3 space-y-1">
                {items.map(item => <li key={item.id}><button type="button" aria-pressed={draft.id === item.id}
                  disabled={locked} onClick={() => { if (draft.id !== item.id) changeEditor(surface, item.id); }}
                  className={cn("w-full rounded-md p-2 text-left hover:bg-hover", draft.id === item.id && "bg-subtle")}>
                  <span className="flex flex-wrap items-center gap-2"><strong className="break-words text-sm text-ink-strong">{item.title}</strong>
                    <Badge variant={item.active ? "accent" : "neutral"}>{templateState(item, en)}</Badge></span>
                  {item.description && <span className="mt-1 block break-words text-xs text-ink-muted">{item.description}</span>}
                </button></li>)}
              </ul> : library && <CardDescription>{en ? "No custom templates for this use." : "此用途还没有自定义模板。"}</CardDescription>}
            </Card>

            <div className="min-w-0 space-y-4">
              <Card>
                <form onSubmit={event => {
                  event.preventDefault();
                  if (!library) return;
                  if (dirty) void preview({ revision: library.revision, action: "edit", template: draft });
                  else setStatus(en ? "There are no changes to save." : "暂无需要保存的修改。");
                }}>
                  <fieldset disabled={locked} className="min-w-0 space-y-4">
                    <legend className="font-semibold text-ink-strong">{en ? "Edit template" : "编辑模板"}</legend>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className={formLabel}>{en ? "Template name" : "模板名称"}
                        <input ref={titleField} className="settings-input" required maxLength={80} value={draft.title}
                          onChange={event => setDraft({ ...draft, title: event.target.value })} />
                      </label>
                      <label className={formLabel}>{en ? "Description" : "说明"}
                        <input className="settings-input" maxLength={1000} value={draft.description ?? ""}
                          onChange={event => setDraft({ ...draft, description: event.target.value })} />
                      </label>
                    </div>
                    <label className={formLabel}>{en ? "Additional role guidance" : "附加角色指引"}
                      <textarea className="settings-input" maxLength={4000} rows={2} value={draft.system ?? ""}
                        onChange={event => setDraft({ ...draft, system: event.target.value })} />
                    </label>
                    <label className={formLabel}>{en ? "Instructions" : "正文"}
                      <textarea className="settings-input" required maxLength={6500} rows={4} value={draft.body}
                        onChange={event => setDraft({ ...draft, body: event.target.value })} />
                    </label>
                    <div className="flex flex-wrap gap-x-5 gap-y-2">
                      <label className="flex items-center gap-2 text-sm">
                        <Switch aria-label={en ? "Enabled" : "启用"} checked={draft.enabled} disabled={locked} onCheckedChange={enabled => setDraft({ ...draft, enabled, active: enabled && draft.active })} />
                        {en ? "Enabled" : "启用"}
                      </label>
                      <label className="flex items-center gap-2 text-sm">
                        <Switch aria-label={en ? "Set as default for this use" : "设为当前用途默认"} checked={draft.active} disabled={locked || !draft.enabled} onCheckedChange={active => setDraft({ ...draft, active })} />
                        {en ? "Set as default for this use" : "设为当前用途默认"}
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                      <Button size="sm" disabled={!selected} onClick={copyTemplate}>{en ? "Copy as new template" : "复制为新模板"}</Button>
                      <Button size="sm" variant="ghost" className="text-danger" disabled={!selected || items.length < 2}
                        aria-describedby={selected && items.length < 2 ? "delete-hint" : undefined}
                        onClick={() => {
                          if (library && mayLeave()) void preview({ revision: library.revision, action: "remove", template: { id: draft.id, surface } });
                        }}>{en ? "Delete template" : "删除模板"}</Button>
                      <Button type="submit" size="sm" variant="primary" className="ml-auto">{en ? "Review and save" : "审核并保存"}</Button>
                    </div>
                    {selected && items.length < 2 && <p id="delete-hint" className="text-xs text-ink-muted">{en
                      ? "Keep at least one saved template per use." : "每个用途至少保留一个已保存的模板。"}</p>}
                  </fieldset>
                </form>
              </Card>
              <Card>
                <CardTitle>{en ? "Write with AI" : "与 AI 一起写提示词"}</CardTitle>
                <CardDescription>{en ? "Answer a few questions, then review the draft before making it the default." : "回答几个问题，再审核 AI 草稿并设为默认。"}</CardDescription>
                {interview && library ? <AuthorInterview en={en} project={project} selection={draft} revision={library.revision}
                  locked={locked} onConflict={() => void reloadAfterConflict()} onClose={() => setInterview(false)}
                  onReview={proposal => void preview({ revision: library.revision, action: "edit",
                    template: { ...proposal, id: draft.id, surface, enabled: true, active: true } }, true)} /> :
                  <Button size="sm" className="mt-3" disabled={locked} onClick={() => void openInterview()}>
                    {en ? "Co-write with a linked AI" : "由已链接 AI 协助组织生成"}
                  </Button>}
              </Card>
            </div>
          </div>
        </div>
      </div>
    </div>

    <Dialog open={!!pending} onOpenChange={open => { if (!open && !busy) void decide("discard"); }}>
      {pending && <DialogContent title={en ? "Review prompt changes" : "审核提示词修改"}
        closeLabel={en ? "Close dialog" : "关闭对话框"} className="w-[min(760px,calc(100vw-32px))]"
        footer={<>
          <Button disabled={busy} onClick={() => void decide("discard")}>{en ? "Cancel" : "取消"}</Button>
          <Button disabled={busy} variant={pending.input.action === "remove" ? "danger" : "primary"} onClick={() => void decide("apply")}>
            {en ? "Confirm and apply" : "确认应用"}
          </Button>
        </>}>
        <p className="mb-3 text-sm text-ink-muted">
          {purposes[pending.review.surface][en ? 1 : 0]} · {pending.fromAI ? (en ? "Save the AI draft as the default." : "确认后保存 AI 草稿并设为默认。")
            : pending.input.action === "remove" ? (en ? "Delete the selected template." : "确认后删除所选模板。")
            : pending.input.action === "restore" ? (en ? "Restore the built-in default for this use." : "恢复此用途的内置默认提示词。")
            : (en ? "Review the changes before saving." : "请核对将保存的修改。")}
        </p>
        <div className="space-y-3">{pending.review.changes.map(change => <div key={change.after?.id ?? change.before?.id} className="grid gap-3 sm:grid-cols-2">
          <ReviewVersion item={change.before} heading={en ? "Before" : "保存前"} en={en} />
          <ReviewVersion item={change.after} heading={en ? "After" : "应用后"} en={en} />
        </div>)}</div>
        {reviewError && <p role="alert" className="mt-2 text-sm text-danger">{reviewError}</p>}
      </DialogContent>}
    </Dialog>
  </AppShell>;
}

export function PromptsPage() {
  const { search } = useAppLocation();
  const project = new URLSearchParams(search).get("project") || "";
  return <PromptWorkbench key={project} project={project} />;
}
