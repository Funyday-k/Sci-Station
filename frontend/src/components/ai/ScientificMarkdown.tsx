import { useEffect, useRef } from "react";
import DOMPurify from "dompurify";
import katex from "katex";
import "katex/dist/katex.min.css";
import { marked } from "marked";
import { cn } from "@/lib/cn";

marked.setOptions({
  gfm: true,
  breaks: false,
});

function renderMathPlaceholders(source: string): { text: string; blocks: Map<string, string> } {
  const blocks = new Map<string, string>();
  let index = 0;

  const store = (expr: string, displayMode: boolean) => {
    const token = `@@SCIMATH${index++}@@`;
    const rendered = katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      strict: "ignore",
    });
    blocks.set(token, displayMode ? `<div class="sci-math-block">${rendered}</div>` : rendered);
    return token;
  };

  // Preserve fenced code blocks from math replacement.
  const codeSpans = new Map<string, string>();
  let codeIdx = 0;
  let masked = source.replace(/```[\s\S]*?```|`[^`\n]+`/g, (match) => {
    const key = `@@SCICODE${codeIdx++}@@`;
    codeSpans.set(key, match);
    return key;
  });

  masked = masked.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr: string) => store(expr, true));
  masked = masked.replace(
    /(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$/g,
    (_, expr: string) => store(expr, false)
  );

  for (const [key, val] of codeSpans) {
    masked = masked.replace(key, () => val);
  }

  return { text: masked, blocks };
}

export function renderScientificFragment(markdown: string): DocumentFragment {
  const { text, blocks } = renderMathPlaceholders(markdown);
  let html = marked.parse(text, { async: false });
  for (const [token, mathHtml] of blocks) {
    html = html.replace(token, () => mathHtml);
  }
  return (
    DOMPurify.sanitize(html, {
      RETURN_DOM_FRAGMENT: true,
      ADD_TAGS: ["math", "semantics", "mrow", "mi", "mo", "mn", "msup", "msub", "mfrac", "msqrt", "annotation"],
      ADD_ATTR: ["aria-hidden", "encoding", "xmlns"],
    }) ?? document.createDocumentFragment()
  );
}

export function ScientificMarkdown({
  content,
  className,
}: {
  content: string;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const fragment = renderScientificFragment(content);
    host.replaceChildren(fragment);
  }, [content]);

  return (
    <div
      ref={hostRef}
      className={cn(
        "editorial-prose break-words",
        "[&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:font-reading [&_h1]:text-[22px] [&_h1]:font-semibold [&_h1]:text-ink-strong",
        "[&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:font-reading [&_h2]:text-[19px] [&_h2]:font-semibold [&_h2]:text-ink-strong",
        "[&_h3]:mt-4 [&_h3]:mb-1.5 [&_h3]:font-reading [&_h3]:text-[16.5px] [&_h3]:font-semibold [&_h3]:text-ink-strong",
        "[&_p]:mt-0 [&_p]:mb-3",
        "[&_ul]:mt-0 [&_ul]:mb-3 [&_ul]:list-disc [&_ul]:pl-5",
        "[&_ol]:mt-0 [&_ol]:mb-3 [&_ol]:list-decimal [&_ol]:pl-5",
        "[&_li]:mb-1",
        "[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-accent/50 [&_blockquote]:pl-3.5 [&_blockquote]:text-ink-muted",
        "[&_a]:text-accent [&_a]:underline [&_a]:underline-offset-2",
        "[&_:not(pre)>code]:rounded-[5px] [&_:not(pre)>code]:bg-subtle [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[0.86em] [&_:not(pre)>code]:text-ink-strong",
        "[&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-[10px] [&_pre]:border [&_pre]:border-line [&_pre]:bg-canvas [&_pre]:p-3.5 [&_pre]:font-mono [&_pre]:text-[12.5px] [&_pre]:leading-relaxed [&_pre]:text-ink-strong",
        "[&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_table]:font-sans [&_table]:text-[13px] [&_table]:tabular-nums",
        "[&_th]:border-b [&_th]:border-line [&_th]:bg-subtle [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-semibold [&_th]:text-ink-strong",
        "[&_td]:border-b [&_td]:border-line [&_td]:px-3 [&_td]:py-2",
        "[&_.sci-math-block]:my-3 [&_.sci-math-block]:overflow-x-auto [&_.sci-math-block]:py-1",
        className
      )}
    />
  );
}
