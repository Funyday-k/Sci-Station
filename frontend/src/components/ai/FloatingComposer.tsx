import { useRef } from "react";
import { ArrowUp, Square, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

export interface ModelOption {
  id: string;
  label: string;
}

export function FloatingComposer({
  value,
  onChange,
  onSubmit,
  onCancel,
  running,
  disabled,
  models,
  selectedModel,
  onSelectModel,
  autoRetrieve,
  onToggleAutoRetrieve,
  onInvokeRoundtable,
  placeholder,
  locale,
}: {
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  running: boolean;
  disabled: boolean;
  models: readonly ModelOption[];
  selectedModel: string;
  onSelectModel: (id: string) => void;
  autoRetrieve: boolean;
  onToggleAutoRetrieve: (next: boolean) => void;
  onInvokeRoundtable?: () => void;
  placeholder?: string;
  locale: "zh-CN" | "en";
}) {
  const isEn = locale === "en";
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const canSend = !running && !disabled && value.trim().length > 0 && Boolean(selectedModel);

  return (
    <div className="shrink-0 bg-gradient-to-t from-surface via-surface/95 to-transparent px-6 pt-2 pb-5">
      <div className="mx-auto max-w-[74ch] rounded-[18px] border border-line bg-elevated px-4 pt-3 pb-2.5 shadow-md transition-shadow focus-within:border-accent/40 focus-within:ring-2 focus-within:ring-accent/15">
        <textarea
          ref={textareaRef}
          rows={2}
          value={value}
          disabled={running}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (canSend) onSubmit();
            }
          }}
          aria-label={isEn ? "Ask AI" : "向 AI 提问"}
          placeholder={
            placeholder ||
            (isEn
              ? "Ask a research question, discuss a paper, or press Enter to send…"
              : "输入科研问题、论文追问或实验分析，按 Enter 发送（Shift+Enter 换行）…")
          }
          className="max-h-36 min-h-[46px] w-full resize-none border-0 bg-transparent text-[14px] leading-relaxed text-ink-strong outline-none placeholder:text-ink-muted disabled:opacity-60"
        />

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-muted">
              <span className="sr-only">{isEn ? "Model" : "模型"}</span>
              <select
                value={selectedModel}
                onChange={(event) => onSelectModel(event.target.value)}
                disabled={models.length === 0 || running}
                aria-label={isEn ? "Select model" : "选择模型"}
                className="h-7 max-w-[220px] truncate rounded-full border border-line bg-subtle px-2.5 text-[12px] font-medium text-ink-strong outline-none hover:bg-hover disabled:opacity-50"
              >
                {models.length === 0 ? (
                  <option value="">{isEn ? "No models configured" : "未配置可用模型"}</option>
                ) : (
                  models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))
                )}
              </select>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-line bg-subtle px-2.5 py-1 text-[12px] text-ink">
              <Switch
                checked={autoRetrieve}
                onCheckedChange={onToggleAutoRetrieve}
                disabled={running}
                aria-label={isEn ? "Auto-retrieve sources" : "自动检索原文"}
              />
              <span>{isEn ? "Auto-retrieve" : "自动检索原文"}</span>
            </label>

            {onInvokeRoundtable && (
              <button
                type="button"
                disabled={running}
                onClick={onInvokeRoundtable}
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-subtle px-2.5 text-[12px] font-medium text-ink transition-colors hover:border-accent/40 hover:bg-hover hover:text-ink-strong disabled:opacity-50"
              >
                <Users className="h-3.5 w-3.5 text-accent" strokeWidth={1.65} aria-hidden="true" />
                <span>{isEn ? "Roundtable Tool" : "圆桌讨论"}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {running ? (
              <Button
                variant="danger"
                size="sm"
                onClick={onCancel}
                aria-label={isEn ? "Stop generation" : "停止生成"}
              >
                <Square className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span>{isEn ? "Stop" : "停止"}</span>
              </Button>
            ) : (
              <Button
                variant="primary"
                size="icon"
                disabled={!canSend}
                onClick={onSubmit}
                aria-label={isEn ? "Send message" : "发送消息"}
              >
                <ArrowUp className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
