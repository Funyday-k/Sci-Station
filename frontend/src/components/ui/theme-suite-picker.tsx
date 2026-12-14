import { COLOR_SUITES, type ColorSuite } from "@/bridge/appearance";
import { cn } from "@/lib/cn";

export function ThemeSuitePicker({ value, onChange, locale = "zh-CN" }: {
  value?: ColorSuite;
  onChange: (suite: ColorSuite) => void;
  locale?: "zh-CN" | "en";
}) {
  const isEn = locale === "en";
  return <div className="space-y-4">
    {[true, false].map(neutral => {
      const title = neutral ? (isEn ? "Neutral" : "中性主题") : (isEn ? "Paper Suites" : "纸感套系");
      return <fieldset key={title} className="min-w-0">
        <legend className="mb-2 text-sm font-medium">{title}</legend>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(105px,100%),1fr))] gap-2">
          {COLOR_SUITES.filter(s => (s.id === "codex-gray" || s.id === "clean") === neutral).map(suite =>
            <button key={suite.id} type="button" aria-pressed={value === suite.id} onClick={() => onChange(suite.id)}
              className={cn("cursor-pointer rounded-md border p-2 text-left text-xs font-medium",
                value === suite.id ? "border-accent ring-1 ring-accent" : "border-line hover:border-control-line")}>
              <span aria-hidden="true" className="mb-2 flex h-10 overflow-hidden rounded border border-line"
                style={{ backgroundColor: suite.surfacePreview }}>
                <span className="w-1/3 border-r border-black/10 p-1" style={{ backgroundColor: suite.canvasPreview }}>
                  <span className="block h-1 w-2/3 rounded" style={{ backgroundColor: suite.accentPreview }} />
                </span>
                <span className="flex-1 space-y-1 p-1.5">
                  <span className="block h-1 w-1/2 rounded" style={{ backgroundColor: suite.accentPreview }} />
                  <span className="block h-1 rounded bg-black/15" />
                  <span className="block h-1 w-3/4 rounded bg-black/15" />
                </span>
              </span>
              {isEn ? suite.enLabel : suite.zhLabel}
            </button>
          )}
        </div>
      </fieldset>;
    })}
  </div>;
}
