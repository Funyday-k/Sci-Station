import { useEffect, useState } from "react";
import { Plus, Sparkles, Trash2, Users, X } from "lucide-react";
import type { RoundtableMemberDraft } from "@/bridge/roundtable-api";
import type { ResearchProject } from "@/bridge/studio-api";
import type { ModelOption } from "@/components/ai/FloatingComposer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";

export interface RoundtableToolProposal {
  topic: string;
  preset: "seminar" | "debate" | "review" | "work";
  projectId: string;
  continuous: boolean;
  seats: RoundtableMemberDraft[];
  prefilledByAI?: boolean;
}

export const ROUNDTABLE_PRESETS = [
  { id: "seminar", zh: "学术研讨", en: "Seminar", descZh: "多视角拆解假设与证据链", descEn: "Explore hypotheses from complementary angles" },
  { id: "debate", zh: "批判辩论", en: "Debate", descZh: "正反交锋检验论证薄弱点", descEn: "Stress-test claims with structured opposition" },
  { id: "review", zh: "模拟审稿", en: "Mock Review", descZh: "对标高水平期刊审稿维度", descEn: "Rigorous peer-review critique before submission" },
  { id: "work", zh: "协作攻关", en: "Synthesis", descZh: "收敛方案并形成可执行计划", descEn: "Converge on concrete action plans" },
] as const;

export const SEAT_COLORS = [
  "var(--seat-blue)",
  "var(--seat-green)",
  "var(--seat-amber)",
  "var(--seat-rose)",
];

export function buildPrefilledRoundtableProposal({
  contextTopic,
  prefilledByAI = false,
  projectId,
  models,
  locale,
}: {
  contextTopic?: string;
  prefilledByAI?: boolean;
  projectId?: string;
  models: readonly ModelOption[];
  locale: "zh-CN" | "en";
}): RoundtableToolProposal {
  const isEn = locale === "en";
  const m0 = models[0]?.id ?? "";
  const m1 = models[1]?.id ?? m0;
  const m2 = models[2]?.id ?? m0;
  const topic = (contextTopic || "").trim();
  const preset: RoundtableToolProposal["preset"] = /审稿|review|rebuttal|critique/i.test(topic)
    ? "review"
    : /辩论|反驳|对比|debate|compare|vs/i.test(topic)
      ? "debate"
      : /方案|计划|实现|plan|design/i.test(topic)
        ? "work"
        : "seminar";

  return {
    topic,
    preset,
    projectId: projectId || "",
    continuous: false,
    prefilledByAI,
    seats: [
      { seat: "seat-1", label: isEn ? "Lead Analyst" : "主讲分析", model: m0 },
      { seat: "seat-2", label: isEn ? "Method Reviewer" : "方法评审", model: m1 },
      { seat: "seat-3", label: isEn ? "Critical Skeptic" : "反方质疑", model: m2 },
    ],
  };
}

export function RoundtableToolCard({
  proposal,
  models,
  projects,
  locale,
  launching = false,
  disabled = false,
  onDismiss,
  onLaunch,
}: {
  proposal: RoundtableToolProposal;
  models: readonly ModelOption[];
  projects: readonly ResearchProject[];
  locale: "zh-CN" | "en";
  launching?: boolean;
  disabled?: boolean;
  onDismiss: () => void;
  onLaunch: (config: RoundtableToolProposal) => void;
}) {
  const isEn = locale === "en";
  const [topic, setTopic] = useState(proposal.topic);
  const [preset, setPreset] = useState<RoundtableToolProposal["preset"]>(proposal.preset);
  const [projectId, setProjectId] = useState(proposal.projectId);
  const [continuous, setContinuous] = useState(proposal.continuous);
  const [seats, setSeats] = useState<RoundtableMemberDraft[]>(() =>
    proposal.seats.map((s) => ({ ...s, model: s.model || models[0]?.id || "" }))
  );

  useEffect(() => {
    setTopic(proposal.topic);
    setPreset(proposal.preset);
    setProjectId(proposal.projectId);
    setContinuous(proposal.continuous);
    setSeats(proposal.seats);
  }, [proposal]);

  useEffect(() => {
    if (models.length) {
      setSeats((current) => current.map((seat, i) =>
        seat.model ? seat : { ...seat, model: models[i % models.length].id }
      ));
    }
  }, [models, proposal]);

  function addSeat() {
    if (seats.length >= 6) return;
    const n = seats.length + 1;
    setSeats((prev) => [
      ...prev,
      {
        seat: `seat-${n}`,
        label: isEn ? `Member ${n}` : `讨论席位 ${n}`,
        model: models[(n - 1) % Math.max(1, models.length)]?.id ?? "",
      },
    ]);
  }

  function removeSeat(index: number) {
    if (seats.length <= 2) return;
    setSeats((prev) => prev.filter((_, i) => i !== index));
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!topic.trim() || disabled || launching || !models.length) return;
    onLaunch({
      topic: topic.trim(),
      preset,
      projectId,
      continuous,
      seats: seats.map((s, i) => ({
        ...s,
        seat: `seat-${i + 1}`,
        label: s.label.trim() || (isEn ? `Member ${i + 1}` : `席位 ${i + 1}`),
        model: s.model || models[0]?.id || "",
      })),
      prefilledByAI: proposal.prefilledByAI,
    });
  }

  return (
    <section
      aria-label={isEn ? "Roundtable tool configuration" : "圆桌讨论工具配置卡片"}
      className="my-4 overflow-hidden rounded-[14px] border border-accent/35 bg-elevated shadow-sm"
    >
      <header className="flex items-center justify-between gap-2 border-b border-line bg-canvas px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] bg-accent-soft text-accent">
            <Users className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
          </span>
          <strong className="text-[13px] font-semibold text-ink-strong">
            {isEn ? "Roundtable Tool · Group Chat Setup" : "AI 工具 · 圆桌群聊配置"}
          </strong>
          {proposal.prefilledByAI && (
            <Badge variant="accent">
              <Sparkles className="h-3 w-3" strokeWidth={1.7} aria-hidden="true" />
              <span>{isEn ? "AI Pre-filled" : "AI 已预填"}</span>
            </Badge>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label={isEn ? "Dismiss roundtable card" : "收起圆桌配置卡片"}
          onClick={onDismiss}
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
        </Button>
      </header>

      <form onSubmit={handleSubmit} className="space-y-4 p-4">
        <div className="grid gap-3 sm:grid-cols-[1.6fr_1fr]">
          <label className="block space-y-1 text-[12px] font-medium text-ink-muted">
            <span>{isEn ? "Discussion topic" : "讨论议题"}</span>
            <input
              type="text"
              required
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder={
                isEn
                  ? "Enter the research question for multi-AI group discussion…"
                  : "输入要由多位 AI 共同讨论的科研议题…"
              }
              className="h-9 w-full rounded-[7px] border border-control-line bg-surface px-3 text-[13px] text-ink-strong outline-none focus:border-accent"
            />
          </label>

          <label className="block space-y-1 text-[12px] font-medium text-ink-muted">
            <span>{isEn ? "Project scope" : "关联项目"}</span>
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="h-9 w-full rounded-[7px] border border-control-line bg-surface px-2.5 text-[12.5px] text-ink-strong"
            >
              <option value="">{isEn ? "Global workspace" : "全局工作区"}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex flex-wrap gap-1.5" role="group" aria-label={isEn ? "Discussion mode" : "讨论模式"}>
            {ROUNDTABLE_PRESETS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={preset === item.id}
                onClick={() => setPreset(item.id)}
                className={cn(
                  "cursor-pointer rounded-[7px] border px-2.5 py-1 text-[12px] font-medium transition-colors",
                  preset === item.id
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-line bg-surface text-ink-muted hover:text-ink-strong"
                )}
              >
                {isEn ? item.en : item.zh}
                <span className="block text-[12px] text-ink-muted">{isEn ? item.descEn : item.descZh}</span>
              </button>
            ))}
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-ink-muted">
            <Switch
              checked={continuous}
              onCheckedChange={setContinuous}
              aria-label={isEn ? "Continuous multi-round discussion" : "持续多轮推进"}
            />
            <span>{isEn ? "Continuous · runs up to 8 rounds, or until stopped" : "持续推进 · 自动讨论最多 8 轮，可随时停止"}</span>
          </label>
        </div>

        <div className="space-y-2 border-t border-line pt-3">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-ink-muted">
              {isEn ? `AI Group Members (${seats.length})` : `即将加入群聊的 AI 成员（${seats.length} 席）`}
            </span>
            {seats.length < 6 && (
              <Button variant="ghost" size="sm" onClick={addSeat}>
                <Plus className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{isEn ? "Add AI member" : "添加成员"}</span>
              </Button>
            )}
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            {seats.map((seat, idx) => (
              <div
                key={seat.seat + idx}
                className="space-y-1.5 rounded-[9px] border border-line bg-surface p-2.5"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: SEAT_COLORS[idx % SEAT_COLORS.length] }}
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={seat.label}
                      onChange={(e) =>
                        setSeats((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, label: e.target.value } : item
                          )
                        )
                      }
                      aria-label={isEn ? `Role ${idx + 1}` : `席位 ${idx + 1} 角色`}
                      className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] font-semibold text-ink-strong focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
                    />
                  </div>
                  {seats.length > 2 && (
                    <button
                      type="button"
                      onClick={() => removeSeat(idx)}
                      aria-label={isEn ? "Remove member" : "移除成员"}
                      className="cursor-pointer border-0 bg-transparent p-0.5 text-ink-muted hover:text-danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                    </button>
                  )}
                </div>
                <select
                  value={seat.model}
                  onChange={(e) =>
                    setSeats((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, model: e.target.value } : item
                      )
                    )
                  }
                  aria-label={isEn ? `Model for ${seat.label}` : `${seat.label} 使用的模型`}
                  className="h-7 w-full rounded-[6px] border border-line bg-canvas px-2 text-[11.5px] text-ink"
                >
                  {models.length === 0 ? (
                    <option value="">{isEn ? "Configure model in Settings" : "请先配置模型"}</option>
                  ) : (
                    models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))
                  )}
                </select>
              </div>
            ))}
          </div>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
          <span className="text-[12px] text-ink-muted">
            {models.length === 0
              ? isEn
                ? "Configure at least one model in Settings → Models & Providers first."
                : "请先在「设置 → 模型与服务商」添加至少一个模型后再启动群聊。"
              : isEn
                ? "Creates a dedicated multi-AI group chat in Conversation Manager."
                : "启动后将在右侧对话管理中创建独立的多 AI 群聊会话。"}
          </span>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={disabled || launching || !topic.trim() || models.length === 0}
          >
            <Users className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
            <span>
              {launching
                ? isEn
                  ? "Creating Group Chat…"
                  : "正在拉起群聊…"
                : isEn
                  ? "Launch Group Chat"
                  : "启动圆桌群聊"}
            </span>
          </Button>
        </footer>
      </form>
    </section>
  );
}
