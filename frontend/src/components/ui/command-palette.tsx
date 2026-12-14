import { useEffect } from "react";
import { Command } from "cmdk";
import { Search } from "lucide-react";
import { shortcutChord, shortcutLabel, useShortcuts } from "@/bridge/shortcuts";

export interface CommandAction {
  id: string;
  label: string;
  hint?: string;
  keywords?: string[];
  onSelect: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  actions,
  emptyText = "No matching commands.",
  placeholder = "输入命令或主题…",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: readonly CommandAction[];
  placeholder?: string;
  emptyText?: string;
}) {
  const shortcuts = useShortcuts();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      const chord = shortcutChord(event);
      if (chord !== shortcuts.search && !(open && chord === shortcuts.close)) return;
      event.preventDefault();
      if (open) event.stopPropagation();
      onOpenChange(!open);
    };
    // While open, run before cmdk's own Ctrl+J/K and Enter handlers.
    window.addEventListener("keydown", onKeyDown, open);
    return () => window.removeEventListener("keydown", onKeyDown, open);
  }, [open, onOpenChange, shortcuts]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-30 flex items-start justify-center bg-black/30 px-4 pt-20 backdrop-blur-[2px]"
      onClick={(event) => {
        if (event.target === event.currentTarget) onOpenChange(false);
      }}
    >
      <Command
        label="Command palette"
        className="w-full max-w-[520px] overflow-hidden rounded-[14px] border border-line bg-elevated text-ink shadow-lg"
      >
        <div className="flex items-center gap-2.5 border-b border-line px-4 py-3 text-ink-muted">
          <Search className="h-4 w-4 shrink-0" strokeWidth={1.65} aria-hidden="true" />
          <Command.Input
            autoFocus
            placeholder={placeholder}
            className="w-full border-0 bg-transparent text-[14px] text-ink-strong outline-none placeholder:text-ink-muted"
          />
          <kbd className="rounded border border-line bg-subtle px-1.5 py-0.5 text-[10.5px] text-ink-muted">
            {shortcutLabel(shortcuts.close)}
          </kbd>
        </div>
        <Command.List className="max-h-72 overflow-y-auto overscroll-contain p-1.5">
          <Command.Empty className="py-6 text-center text-[13px] text-ink-muted">
            {emptyText}
          </Command.Empty>
          {actions.map((action) => (
            <Command.Item
              key={action.id}
              value={[action.label, action.hint ?? "", ...(action.keywords ?? [])].join(" ")}
              onSelect={() => {
                action.onSelect();
                onOpenChange(false);
              }}
              className="flex cursor-pointer items-center justify-between rounded-[7px] px-3 py-2 text-[13px] text-ink data-[selected=true]:bg-accent-soft data-[selected=true]:text-ink-strong"
            >
              <span>{action.label}</span>
              {action.hint && (
                <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-muted">
                  {action.hint}
                </kbd>
              )}
            </Command.Item>
          ))}
        </Command.List>
      </Command>
    </div>
  );
}
