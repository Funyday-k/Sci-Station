import { BookOpen, ExternalLink } from "lucide-react";
import type { RecordedSource } from "@/bridge/lab-api";

export function CitationPanel({
  sources,
  locale,
}: {
  sources: readonly RecordedSource[];
  locale: "zh-CN" | "en";
}) {
  if (!sources.length) return null;
  const isEn = locale === "en";

  return (
    <section
      aria-label={isEn ? "Grounded sources" : "已锚定原文摘录"}
      className="mt-4 space-y-2.5 border-t border-line pt-4"
    >
      <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ink-muted">
        <BookOpen className="h-3.5 w-3.5 text-accent" strokeWidth={1.65} aria-hidden="true" />
        <span>
          {isEn
            ? `Grounded Sources (${sources.length})`
            : `已锚定原文摘录（${sources.length} 处）`}
        </span>
      </div>
      <div className="grid gap-2.5 sm:grid-cols-2">
        {sources.map((src) => (
          <div
            key={src.id}
            className="rounded-[10px] border border-line border-l-[3px] border-l-accent bg-elevated p-3 shadow-xs"
          >
            <div className="mb-1 flex items-center justify-between gap-2 text-[11.5px]">
              <strong className="truncate font-semibold text-ink-strong">
                [{src.id}] {src.title}
              </strong>
              {src.href && (
                <a
                  href={src.href}
                  className="inline-flex shrink-0 items-center gap-1 font-medium text-accent no-underline hover:underline"
                >
                  <span>{src.label}</span>
                  <ExternalLink className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                </a>
              )}
            </div>
            <p className="m-0 line-clamp-3 font-reading text-[12.5px] leading-relaxed text-ink-muted">
              {src.quote}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}
