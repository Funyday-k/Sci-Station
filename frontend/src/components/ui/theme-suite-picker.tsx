import { COLOR_SUITES, type ColorSuite } from "@/bridge/appearance";
import { cn } from "@/lib/cn";

export function ThemeSuitePicker({
  value,
  onChange,
  locale = "zh-CN",
}: {
  value: ColorSuite;
  onChange: (suite: ColorSuite) => void;
  locale?: "zh-CN" | "en";
}) {
  return (
    <div
      className="grid grid-cols-2 gap-2.5 sm:grid-cols-5"
      role="group"
      aria-label={locale === "en" ? "Color theme suites" : "全套纸感色彩主题"}
    >
      {COLOR_SUITES.map((suite) => {
        const selected = suite.id === value;
        return (
          <button
            key={suite.id}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(suite.id)}
            className={cn(
              "cursor-pointer rounded-[8px] border p-2 text-left transition-[transform,border-color,box-shadow] duration-150",
              selected
                ? "border-accent bg-surface ring-2 ring-accent/20"
                : "border-line bg-surface hover:border-button-line hover:-translate-y-[1px]"
            )}
          >
            <span className="mb-1.5 flex h-7 overflow-hidden rounded-[5px] border border-line">
              <span className="w-1/3" style={{ backgroundColor: suite.canvasPreview }} />
              <span
                className="flex flex-1 items-end justify-end p-1"
                style={{ backgroundColor: suite.surfacePreview }}
              >
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: suite.accentPreview }}
                />
              </span>
            </span>
            <span className="block text-[12px] font-semibold text-ink-strong">
              {locale === "en" ? suite.enLabel : suite.zhLabel}
            </span>
            <span className="block text-[10.5px] text-ink-muted">{suite.subLabel}</span>
          </button>
        );
      })}
    </div>
  );
}
