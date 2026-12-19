import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { ChevronDown } from "lucide-react";
import { workspaceModelFavorites, type ModelFavorites } from "@/bridge/model-favorites";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { modelPickerGroups, type ModelOption } from "./model-picker-options";
import { BrandMark } from "./ModelLogo";
import { ModelPickerMenu } from "./ModelPickerMenu";

export function ModelPicker({ models, selectedId, onSelect, label, placeholder, disabled, invalid,
  en, className, favorites = workspaceModelFavorites }: {
  models: readonly ModelOption[];
  selectedId: string;
  onSelect: (id: string) => void;
  label: string;
  placeholder: string;
  disabled?: boolean;
  invalid?: boolean;
  en: boolean;
  className?: string;
  favorites?: ModelFavorites;
}) {
  const groups = useMemo(() => modelPickerGroups(models, en), [models, en]);
  const selected = groups.flatMap(group => group.items).find(model => model.id === selectedId);
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const description = useId();
  const unavailable = disabled || !groups.length;
  useEffect(() => { if (unavailable) setOpen(false); }, [unavailable]);

  // The popup has independently actionable stars. Keep those controls out of
  // listbox options and move focus into a dialog on open.
  return <Popover.Root open={open && !unavailable} onOpenChange={setOpen}>
    <Popover.Trigger render={<Button variant="ghost" size="sm" />} role="combobox" aria-haspopup="dialog"
      disabled={unavailable} aria-label={label} aria-invalid={invalid || undefined}
      aria-describedby={selected ? description : undefined}
      title={selected ? [selected.vendor, selected.name, selected.route].filter(Boolean).join(" · ") : placeholder}
      onKeyDown={event => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setOpen(true);
        }
      }}
      className={cn("min-w-0 max-w-[min(100%,284px)] justify-start bg-subtle px-2 text-ink-strong", className)}>
      <BrandMark mark={selected?.mark} />
      <span id={description} className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 truncate">{selected?.name || placeholder}</span>
        {selected?.route && <span dir="rtl" className="max-w-36 min-w-0 truncate border-l border-line pl-1.5 text-left text-[length:var(--text-xs)] text-ink-muted">
          <bdi dir="auto">{selected.route}</bdi>
        </span>}
      </span>
      <ChevronDown className="ml-auto shrink-0 text-ink-muted" aria-hidden="true" size={13} />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner side="top" align="start" sideOffset={6} collisionPadding={8}
        className="z-40 w-[min(524px,var(--available-width))]">
        <Popover.Popup initialFocus={input} aria-label={label}
          className="flex max-h-[min(360px,var(--available-height))] min-w-0 flex-col overflow-hidden rounded-[12px] border border-line bg-elevated text-ink shadow-lg">
          <ModelPickerMenu groups={groups} selectedId={selectedId} en={en} input={input} favorites={favorites}
            onSelect={id => { setOpen(false); if (id !== selectedId) onSelect(id); }} />
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
