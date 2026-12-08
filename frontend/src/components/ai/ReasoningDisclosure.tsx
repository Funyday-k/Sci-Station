import { ChevronRight } from "lucide-react";

export function ReasoningDisclosure({
  summary,
  details,
  defaultOpen = false,
}: {
  summary: string;
  details: readonly string[];
  defaultOpen?: boolean;
}) {
  if (!details.length) return null;

  return (
    <details
      open={defaultOpen}
      className="group mb-3.5 overflow-hidden rounded-[10px] border border-line bg-canvas"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[12px] font-medium text-ink-muted transition-colors hover:bg-subtle hover:text-ink-strong">
        <ChevronRight
          className="h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-open:rotate-90"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span className="truncate">{summary}</span>
      </summary>
      <ul className="m-0 list-disc space-y-1 border-t border-line px-7 py-2.5 text-[12px] leading-relaxed text-ink-muted">
        {details.map((line, idx) => (
          <li key={idx}>{line}</li>
        ))}
      </ul>
    </details>
  );
}
