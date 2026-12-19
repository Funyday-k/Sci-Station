import { useCallback, useEffect, useRef } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Command } from "cmdk";
import { Search } from "lucide-react";
import { ariaShortcut, shortcutChord, shortcutLabel, useShortcuts } from "@/bridge/shortcuts";

export interface CommandAction {
  id: string;
  label: string;
  hint?: string;
  disabled?: boolean;
  keywords?: string[];
  onSelect: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  actions,
  label = "Command palette",
  emptyText = "No matching commands.",
  placeholder = "输入命令或主题…",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: readonly CommandAction[];
  label?: string;
  placeholder?: string;
  emptyText?: string;
}) {
  const shortcuts = useShortcuts();
  // The palette has no single trigger. A shortcut may open it from an editor.
  const returnFocus = useRef<HTMLElement | null>(null);
  const focusInput = useCallback((input: HTMLInputElement | null) => {
    if (!input || input === document.activeElement) return;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.focus({ preventScroll: true });
  }, []);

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

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-30 bg-black/30 backdrop-blur-[2px]" />
        <Dialog.Popup
          aria-label={label}
          initialFocus={false}
          finalFocus={returnFocus}
          className="fixed top-20 left-1/2 z-30 w-[min(520px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-[14px] border border-line bg-elevated text-ink shadow-lg"
        >
          <Command label={label}>
            <div className="flex items-center gap-2.5 border-b border-line px-4 py-3 text-ink-muted">
              <Search className="h-4 w-4 shrink-0" strokeWidth={1.65} aria-hidden="true" />
              <Command.Input
                ref={focusInput}
                placeholder={placeholder}
                className="w-full rounded-sm border-0 bg-transparent text-[14px] text-ink-strong placeholder:text-ink-muted"
              />
              <Dialog.Close
                aria-keyshortcuts={ariaShortcut(shortcuts.close)}
                className="shrink-0 rounded border border-line bg-subtle px-1.5 py-0.5 text-[10.5px] text-ink-muted hover:bg-hover"
                onKeyDown={event => { if (event.key === "Enter") event.stopPropagation(); }}
              >
                <kbd>{shortcutLabel(shortcuts.close)}</kbd>
              </Dialog.Close>
            </div>
            <Command.List label={label} className="max-h-72 overflow-y-auto overscroll-contain p-1.5">
              <Command.Empty className="py-6 text-center text-[13px] text-ink-muted">
                {emptyText}
              </Command.Empty>
              {actions.map((action) => (
                <Command.Item
                  key={action.id}
                  value={action.id}
                  disabled={action.disabled}
                  keywords={[action.label, action.hint ?? "", ...(action.keywords ?? [])]}
                  onSelect={() => {
                    action.onSelect();
                    onOpenChange(false);
                  }}
                  className="flex cursor-pointer items-center justify-between rounded-[7px] px-3 py-2 text-[13px] text-ink aria-disabled:cursor-default aria-disabled:opacity-50 data-[selected=true]:bg-accent-soft data-[selected=true]:text-ink-strong"
                >
                  <span className="min-w-0 truncate">{action.label}</span>
                  {action.hint && (
                    <kbd className="ml-2 max-w-[35%] shrink-0 truncate rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-muted">
                      {action.hint}
                    </kbd>
                  )}
                </Command.Item>
              ))}
            </Command.List>
          </Command>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
