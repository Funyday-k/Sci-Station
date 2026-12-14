import { useEffect, useState } from "react";
import { Check, Loader2, Users } from "lucide-react";
import type { RoundtableMemberDraft } from "@/bridge/roundtable-api";
import { SEAT_COLORS } from "@/components/ai/RoundtableToolCard";
import { cn } from "@/lib/cn";

export function RoundtableJoinOverlay({
  open,
  topic,
  seats,
  modelLabels,
  locale,
}: {
  open: boolean;
  topic: string;
  seats: readonly RoundtableMemberDraft[];
  modelLabels: Record<string, string>;
  locale: "zh-CN" | "en";
}) {
  const isEn = locale === "en";
  const [joinedCount, setJoinedCount] = useState(0);

  useEffect(() => {
    if (!open) {
      setJoinedCount(0);
      return;
    }
    setJoinedCount(0);
    const timers: number[] = [];
    seats.forEach((_, idx) => {
      const t = window.setTimeout(() => {
        setJoinedCount(idx + 1);
      }, 240 + idx * 320);
      timers.push(t);
    });
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [open, seats]);

  if (!open) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-0 z-50 grid place-items-center bg-scrim p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-[460px] rounded-[16px] border border-line bg-elevated p-6 shadow-lg">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] bg-accent-soft text-accent">
            <Users className="h-5 w-5" strokeWidth={1.7} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="m-0 text-[16px] font-semibold text-ink-strong">
              {isEn ? "Assembling AI Group Chat…" : "正在组建多 AI 圆桌群聊…"}
            </h2>
            <p className="mt-0.5 mb-0 truncate text-[12.5px] text-ink-muted">{topic}</p>
          </div>
        </div>

        <div className="mt-5 space-y-2.5">
          {seats.map((seat, idx) => {
            const joined = idx < joinedCount;
            const entering = idx === joinedCount;
            return (
              <div
                key={seat.seat + idx}
                className={cn(
                  "flex items-center justify-between gap-3 rounded-[10px] border px-3.5 py-2.5 transition-[opacity,transform,border-color,background-color] duration-300",
                  joined
                    ? "translate-y-0 border-accent/30 bg-surface opacity-100"
                    : entering
                      ? "translate-y-0 border-line bg-canvas opacity-100"
                      : "translate-y-1.5 border-line/60 bg-canvas opacity-100"
                )}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-[11.5px] font-bold text-canvas shadow-xs transition-transform duration-300"
                    style={{
                      backgroundColor: SEAT_COLORS[idx % SEAT_COLORS.length],
                      transform: joined ? "scale(1)" : "scale(0.88)",
                    }}
                  >
                    {Array.from(seat.label)[0] || idx + 1}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-semibold text-ink-strong">
                      {seat.label}
                    </div>
                    <div className="truncate font-mono text-[11px] text-ink-muted">
                      {modelLabels[seat.model] || seat.model || (isEn ? "Default model" : "默认模型")}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5 text-[12px]">
                  {joined ? (
                    <span className="inline-flex items-center gap-1 font-medium text-success">
                      <Check className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                      <span>{isEn ? "Joined" : "已进入群聊"}</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-ink-muted">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>{isEn ? "Joining…" : "正在加入…"}</span>
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
