import { useLayoutEffect, useRef, useState } from "react";
import { PaperTag } from "./PaperTag";

export function countFittingTags(width: number, widths: number[], gap: number, badge: (n: number) => number) {
  let used = 0;
  // Very narrow first columns can have less room than the chip padding
  // plus the counter. In that case keep just the count and the full tooltip.
  let count = widths.length > 1 && width < gap + badge(widths.length) + 24 ? 0 : Math.min(1, widths.length);
  for (let i = 0; i < widths.length; i++) {
    used += widths[i] + (i === 0 ? 0 : gap);
    if (used > width) break;
    const hidden = widths.length - i - 1;
    if (!hidden || used + gap + badge(hidden) <= width) count = i + 1;
  }
  return count;
}

export function FittedTags({ tags, title }: { tags: string[]; title: string }) {
  const holder = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(1);
  useLayoutEffect(() => {
    const row = holder.current, line = probe.current;
    if (!row || !line || tags.length < 2) return;
    // The hidden line uses the same font, borders and padding as the chips.
    // Measure it independently so hiding a tag never changes the next result.
    const measure = () => {
      const widths = Array.from(line.children, item => item.getBoundingClientRect().width);
      const available = row.getBoundingClientRect().width;
      const spacing = parseFloat(getComputedStyle(line).columnGap) || 0;
      if (!available) return;
      setLimit(countFittingTags(available, widths.slice(0, tags.length), spacing,
        n => widths[tags.length - 1 + String(n).length]));
    };
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(row);
    watcher.observe(line);
    return () => watcher.disconnect();
  }, [tags]);
  const shown = tags.length === 1 ? 1 : limit;
  return <div ref={holder} className="relative flex min-w-0 items-center gap-1 overflow-hidden" title={title} aria-label={title}>
    {tags.slice(0, shown).map((name, i) => <PaperTag name={name} key={i} className={i ? "shrink-0" : undefined} />)}
    {tags.length > shown && <small className="shrink-0">+{tags.length - shown}</small>}
    {tags.length > 1 && <div ref={probe} aria-hidden="true" className="invisible absolute flex w-max items-center gap-1 whitespace-nowrap">
      {tags.map((name, i) => <span key={i} data-label={name}
        className="paper-tag-chip shrink-0 rounded-md border px-1.5 py-px font-medium before:content-[attr(data-label)]" />)}
      {Array.from({ length: String(tags.length).length }, (_, i) =>
        <small key={i} data-label={"+" + "0".repeat(i + 1)} className="before:content-[attr(data-label)]" />)}
    </div>}
  </div>;
}
