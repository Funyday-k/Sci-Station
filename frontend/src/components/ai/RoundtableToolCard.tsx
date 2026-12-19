import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, ArrowUp, BookOpen, FileText, Minus, Paperclip, Plus, X } from "lucide-react";
import { attachmentKey, type ChatAttachment } from "@/bridge/lab-api";
import type { RoundtableMemberDraft } from "@/bridge/roundtable-api";
import type { ResearchProject } from "@/bridge/studio-api";
import type { ModelOption } from "./model-picker-options";
import { RoundtableIcon } from "./RoundtableIcon";
import { ModelPicker } from "./ModelPicker";
import { fileKey, ProjectAttachmentDialog } from "@/components/ai/ProjectAttachmentDialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

export type RoundtablePlan = {
  question: string;
  method: string;
  expected_result: string;
  roles: string[];
};

export interface RoundtableToolProposal {
  topic: string;
  preset: "seminar" | "debate" | "review" | "work";
  projectId: string;
  continuous: boolean;
  seats: RoundtableMemberDraft[];
  prefilledByAI?: boolean;
  plan?: RoundtablePlan;
  attachments?: ChatAttachment[];
  files?: File[];
}

export const SEAT_COLORS = [
  "var(--seat-blue)", "var(--seat-green)", "var(--seat-amber)", "var(--seat-rose)",
];

interface CardProps {
  proposal: RoundtableToolProposal;
  models: readonly ModelOption[];
  locale: "zh-CN" | "en";
  projects?: ResearchProject[];
  initialAttachments?: ChatAttachment[];
  hasBackground?: boolean;
  launching?: boolean;
  disabled?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onDismiss: () => void;
  onLaunch: (config: RoundtableToolProposal) => void;
  onPlan?: (topic: string, modelIds: string[], suggestion: string, previous?: RoundtablePlan,
    materials?: { attachments: ChatAttachment[]; files: File[] }, signal?: AbortSignal) => Promise<RoundtablePlan>;
}

const MIN_MODELS = 2;
const MAX_MODELS = 6;

function selectCount(ids: string[], count: number, models: readonly ModelOption[]) {
  const next = ids.slice(0, count);
  while (next.length < count) {
    const model = models.find(m => !next.includes(m.id)) ?? models[next.length % models.length];
    next.push(model?.id ?? "");
  }
  return next;
}

export function buildPrefilledRoundtableProposal({ contextTopic, prefilledByAI = false, projectId, models, locale }: {
  contextTopic?: string;
  prefilledByAI?: boolean;
  projectId?: string;
  models: readonly ModelOption[];
  locale: "zh-CN" | "en";
}): RoundtableToolProposal {
  return {
    topic: (contextTopic || "").trim(), preset: "seminar", projectId: projectId || "",
    continuous: false, prefilledByAI,
    seats: selectCount([], 3, models).map((model, index) => ({
      seat: `seat-${index + 1}`, label: `${locale === "en" ? "Model" : "模型"} ${index + 1}`, model,
    })),
  };
}

function initialDraft({ proposal, initialAttachments, models, onPlan }: CardProps) {
  const ids = proposal.seats.map((seat, i) => seat.model || models[i % models.length]?.id || "");
  return {
    proposal, topic: proposal.topic, continuous: proposal.continuous, modelIds: ids, initialModelIds: ids,
    attachments: proposal.attachments ?? initialAttachments ?? [], files: proposal.files ?? [],
    plan: proposal.plan, feedback: "", error: "", choosingMaterials: false,
    editing: !proposal.plan && (!proposal.topic || !onPlan),
    request: proposal.plan || !proposal.topic || !onPlan ? undefined : { suggestion: "", delay: 0 },
  };
}

type Draft = ReturnType<typeof initialDraft>;

function planChanges(draft: Draft, models: readonly ModelOption[]) {
  const suggestion = draft.feedback.trim();
  const count = /(?:^|[，,。;；]\s*|改为|改成|只用|使用|调用|增加到|减少到|use |switch to )\s*([二两三四五六2-6])\s*(?:[个种款]?模型|models?\b)/i.exec(suggestion)?.[1];
  const number = count && (Number(count) || "零一二三四五六".indexOf(count.replace("两", "二")));
  const modelIds = number ? selectCount(draft.modelIds, number, models) : draft.modelIds;
  let continuous = draft.continuous;
  if (/(?:关闭|取消|不要(?:开启|打开)?)持续讨论|(?:disable|turn off) continuous discussion/i.test(suggestion)) continuous = false;
  else if (/(?:开启|打开)持续讨论|(?:enable|turn on) continuous discussion/i.test(suggestion)) continuous = true;
  return { modelIds, continuous, request: { suggestion, delay: 0 }, error: "" };
}

export function RoundtableToolCard(props: CardProps) {
  const { proposal, models, projects = [], locale, disabled, launching, onLaunch, onDismiss, onPlan } = props;
  const en = locale === "en";
  const [draft, setDraft] = useState(() => initialDraft(props));
  // A new proposal starts a new draft. A refreshed catalog must preserve all prior edits.
  if (draft.proposal !== proposal) setDraft(initialDraft(props));
  const { plan, modelIds, topic, attachments, files, continuous, feedback, request, error, editing } = draft;
  const invalid = modelIds.some(id => !id || !models.some(model => model.id === id));
  const locked = disabled || launching;
  const planning = !!request && !!onPlan && !invalid && !locked;
  const planner = useRef(onPlan);
  const launched = useRef(false);
  const revision = useRef<HTMLTextAreaElement>(null);
  const canGenerate = !!topic.trim() && !invalid && !locked && !planning;
  const canStart = canGenerate && (!onPlan || (!!plan && !error && !request));
  const dirty = Boolean(topic.trim() || feedback.trim() || plan || attachments.length || files.length ||
    continuous !== proposal.continuous || modelIds.length !== draft.initialModelIds.length ||
    modelIds.some((id, i) => id !== draft.initialModelIds[i]));
  const { onDirtyChange } = props;
  useLayoutEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);

  useEffect(() => { planner.current = onPlan; }, [onPlan]);
  useEffect(() => { if (!launching) launched.current = false; }, [launching, proposal]);
  useEffect(() => {
    if (models.length && (modelIds.includes("") || draft.initialModelIds.includes(""))) {
      // The catalog may arrive after the native shortcut opens an empty card.
      // Filling its default seats is not an edit, even after a catalog refresh.
      const fill = (ids: string[]) => {
        const filled = ids.map((id, i) => id || models[i % models.length].id);
        return filled.some((id, i) => id !== ids[i]) ? filled : ids;
      };
      setDraft(current => {
        const modelIds = fill(current.modelIds);
        const initialModelIds = fill(current.initialModelIds);
        if (modelIds === current.modelIds && initialModelIds === current.initialModelIds) return current;
        return { ...current, modelIds, initialModelIds };
      });
    }
  }, [models, modelIds, draft.initialModelIds]);

  useEffect(() => {
    if (!planning || !request) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function generate(suggestion: string) {
      try {
        const next = await planner.current!(topic.trim(), modelIds, suggestion, plan, { attachments, files }, signal);
        if (signal.aborted) return;
        if (!next?.question?.trim() || !next.method?.trim() || !next.expected_result?.trim() ||
          next.roles?.length !== modelIds.length || !next.roles.every(role => role?.trim())) {
          throw new Error(en ? "The organizer returned an incomplete plan." : "组织人返回的方案不完整。");
        }
        setDraft(current => ({ ...current, plan: next, request: undefined, error: "",
          feedback: suggestion ? "" : current.feedback }));
      } catch (err) {
        if (signal.aborted) return;
        setDraft(current => ({ ...current, request: undefined, editing: !current.plan,
          error: err instanceof Error ? err.message : String(err) }));
      }
    }
    // Coalesce rapid +/- edits and avoid duplicate work on development-mode remounts.
    const timer = window.setTimeout(() => void generate(request.suggestion), request.delay);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [planning, request, topic, modelIds, plan, attachments, files, en]);

  function changeSelection(changes: Partial<Pick<Draft, "modelIds" | "attachments" | "files">>) {
    setDraft(current => ({
      ...current, ...changes, choosingMaterials: false, error: "",
      request: onPlan && !current.editing ? { suggestion: current.request?.suggestion ?? "", delay: 220 } : undefined,
    }));
  }

  function revise() {
    if (!onPlan || !plan || !feedback.trim() || !canGenerate) return;
    setDraft({ ...draft, ...planChanges(draft, models) });
    revision.current?.focus();
  }

  function generate() {
    if (!canGenerate || !onPlan) return;
    setDraft({ ...draft, error: "", editing: false, request: { suggestion: "", delay: 0 } });
  }

  function start(e: FormEvent) {
    e.preventDefault();
    if (!canStart || launched.current) return;
    launched.current = true;
    onLaunch({
      ...proposal, topic: (plan?.question || topic).trim(), plan, continuous, attachments, files,
      seats: modelIds.map((model, i) => ({
        seat: `seat-${i + 1}`, model,
        label: plan?.roles[i]?.trim() || proposal.seats[i]?.label || `${en ? "Model" : "模型"} ${i + 1}`,
      })),
    });
  }

  return <section aria-label={en ? "Roundtable tool configuration" : "圆桌讨论工具配置卡片"}
    className="my-4 min-w-0 rounded-[14px] border border-line bg-elevated p-4 text-[13px] text-ink shadow-sm">
    <header className="mb-3 flex items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 font-semibold text-ink-strong">
        <RoundtableIcon size={18} />
        {en ? "Roundtable plan" : "圆桌方案"}
      </h2>
      <Button variant="ghost" size="icon" disabled={launching} onClick={onDismiss}
        title={en ? "Cancel plan" : "取消方案"}
        aria-label={en ? "Dismiss roundtable card" : "收起圆桌配置卡片"}><X size={15} aria-hidden="true" /></Button>
    </header>
    {editing && <div className="mb-3 flex flex-wrap items-center gap-2">
      <input autoFocus aria-label={en ? "Discussion topic" : "讨论议题"} value={topic} disabled={locked}
        className="h-9 min-w-0 flex-[1_1_180px] rounded-md border border-control-line bg-surface px-2.5"
        placeholder={en ? "What should the models discuss?" : "这次想讨论什么问题？"}
        onChange={e => setDraft({ ...draft, topic: e.target.value, error: "" })}
        onKeyDown={e => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
            e.preventDefault();
            if (!e.repeat) generate();
          }
        }} />
      {onPlan && !error && <Button disabled={!canGenerate} onClick={generate}>{en ? "Generate plan" : "生成方案"}</Button>}
    </div>}
    <div aria-live="polite" className="space-y-2 break-words leading-relaxed">
      {plan && <dl className="space-y-2">
        {([
          [en ? "Discussion question" : "讨论问题", plan.question],
          [en ? "Discussion method" : "讨论方法", plan.method],
          [en ? "Expected result" : "预期结果", plan.expected_result],
        ] as const).map(([title, text]) => <div key={title}>
          <dt className="font-semibold text-ink-strong">{title}</dt>
          <dd className="whitespace-pre-wrap">{text}</dd>
        </div>)}
      </dl>}
      {!plan && !editing && <p>{topic}</p>}
      {planning && <p role="status" className="text-ink-muted">{en ? "Preparing the plan…" : "正在拟定方案…"}</p>}
      {error && <div className="flex flex-wrap items-center gap-2">
        <span role="alert" className="min-w-0 break-words text-danger">{error}</span>
        <Button size="sm" disabled={!canGenerate} onClick={plan && feedback.trim() ? revise : generate}>
          {en ? "Retry" : "重试"}
        </Button>
      </div>}
    </div>
    <form onSubmit={start} className="mt-3 space-y-3 border-t border-line pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {en ? "Models" : "参与模型"}
          <div role="group" aria-label={en ? "Model count" : "模型数量"}
            className="flex items-center gap-1 rounded-md border border-line">
            <Button variant="ghost" size="icon" className="size-7" aria-label={en ? "Remove model" : "减少模型"}
              disabled={locked || modelIds.length <= MIN_MODELS}
              onClick={() => changeSelection({ modelIds: modelIds.slice(0, -1) })}>
              <Minus size={14} aria-hidden="true" />
            </Button>
            <span aria-live="polite" className="tabular-nums">{modelIds.length}</span>
            <Button variant="ghost" size="icon" className="size-7" aria-label={en ? "Add model" : "增加模型"}
              disabled={locked || modelIds.length >= MAX_MODELS}
              onClick={() => changeSelection({ modelIds: selectCount(modelIds, modelIds.length + 1, models) })}>
              <Plus size={14} aria-hidden="true" />
            </Button>
          </div>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2"
          title={en ? "When off, AI decides when to summarize. Discussions may pause for budget limits or lack of progress." : "关闭时由 AI 判断何时汇总。达到预算或长时间没有进展时会暂停。"}>
          {en ? "Continuous discussion" : "持续讨论"}
          <Switch checked={continuous} disabled={locked} aria-label={en ? "Continuous discussion" : "持续讨论"}
            onCheckedChange={checked => setDraft({ ...draft, continuous: checked })} />
        </label>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,145px),1fr))] gap-2">
        {modelIds.map((id, i) => <ModelPicker key={i} models={models} selectedId={id} en={en}
          disabled={locked} invalid={!models.some(model => model.id === id)}
          label={`${en ? "Model" : "模型"} ${i + 1}`}
          placeholder={en ? "Select a model" : "选择模型"}
          className="h-8 w-full max-w-full border border-line bg-surface"
          onSelect={model => changeSelection({ modelIds: modelIds.map((old, n) => n === i ? model : old) })}
        />)}
      </div>
      {invalid && <p role="alert" className="text-xs text-danger">
        {!models.length ? (en ? "Configure a model in Settings first." : "请先在设置中配置模型。")
          : (en ? "Some models are unavailable. Select a replacement for each." : "部分模型已失效，请逐一重新选择。")}
      </p>}
      {continuous && <p className="text-xs text-ink-muted">{en
        ? "The models will explore open questions until you end the discussion."
        : "将继续探索未解问题，直到你手动结束讨论。"}</p>}
      {(attachments.length > 0 || files.length > 0) && <ul aria-label={en ? "Discussion materials" : "已选讨论材料"}
        className="flex flex-wrap gap-1.5">
        {[
          ...attachments.map(item => ({ key: attachmentKey(item), title: item.title, Icon: item.kind === "paper" ? BookOpen : FileText,
            remove: () => changeSelection({ attachments: attachments.filter(a => a !== item) }) })),
          ...files.map(file => ({ key: fileKey(file), title: file.name, Icon: FileText,
            remove: () => changeSelection({ files: files.filter(f => f !== file) }) })),
        ].map(({ key, title, Icon, remove }) => <li key={key}
          className="flex max-w-full items-center gap-1 rounded-md bg-subtle pl-2 text-xs">
          <Icon size={14} className="shrink-0" aria-hidden="true" />
          <span className="truncate" title={title}>{title}</span>
          <Button variant="ghost" size="icon" className="size-7 shrink-0" disabled={locked}
            aria-label={`${en ? "Remove" : "移除"} ${title}`} onClick={remove}><X size={14} aria-hidden="true" /></Button>
        </li>)}
      </ul>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" className="px-1" disabled={locked}
          onClick={() => setDraft({ ...draft, choosingMaterials: true })}>
          <Paperclip size={16} aria-hidden="true" />{en ? "Add discussion materials" : "添加讨论材料"}
        </Button>
        <Button type="submit" variant="primary" disabled={!canStart}>
          {launching ? (en ? "Starting…" : "正在开始…") : (en ? "Confirm and start" : "确认并开始")}
          <ArrowRight size={15} aria-hidden="true" />
        </Button>
      </div>
    </form>
    {onPlan && <div className="mt-3 flex items-end gap-2 rounded-lg border border-control-line bg-surface px-2 py-1.5 focus-within:border-accent">
      <textarea ref={revision} aria-label={en ? "Suggest changes" : "提出修改建议"} rows={1} maxLength={300}
        className="max-h-28 min-w-0 flex-1 resize-y bg-transparent px-1 py-1 leading-relaxed"
        placeholder={en ? "Suggest changes, e.g. check for sampling bias first" : "提出修改建议，例如“先排查采样偏差”"}
        disabled={!plan || locked} readOnly={!!request?.suggestion}
        value={feedback} onChange={e => setDraft({ ...draft, feedback: e.target.value })}
        onKeyDown={e => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
            e.preventDefault();
            if (!e.repeat) revise();
          }
        }} />
      <Button variant="primary" size="icon" className="size-7 rounded-full"
        aria-label={en ? "Submit changes" : "提交修改建议"} disabled={!canGenerate || !plan || !feedback.trim()}
        onClick={revise}><ArrowUp size={16} aria-hidden="true" /></Button>
    </div>}
    {draft.choosingMaterials && <ProjectAttachmentDialog projects={projects} scope={proposal.projectId} locale={locale}
      selected={attachments} localFiles={files} reservedCount={Number(!!props.hasBackground)}
      onClose={() => setDraft({ ...draft, choosingMaterials: false })}
      onApply={(items, local) => {
        if (items === attachments && files === local) setDraft({ ...draft, choosingMaterials: false });
        else changeSelection({ attachments: items, files: local });
      }} />}
  </section>;
}
