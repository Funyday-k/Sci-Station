import * as React from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/cn";

export const Dialog = BaseDialog.Root;
export const DialogTrigger = BaseDialog.Trigger;
export const DialogClose = BaseDialog.Close;

export function DialogContent({
  title,
  closeLabel = "Close",
  children,
  footer,
  className,
}: {
  title: string;
  closeLabel?: string;
  children: React.ReactNode;
  footer: React.ReactNode;
  className?: string;
}) {
  return (
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className="fixed inset-0 z-30 bg-black/30 backdrop-blur-[2px]" />
      <BaseDialog.Popup
        className={cn(
          "fixed top-1/2 left-1/2 z-30 w-[min(460px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2",
          "overflow-hidden rounded-[14px] border border-line bg-elevated text-ink shadow-lg",
          className
        )}
      >
        <header className="flex items-center justify-between border-b border-line px-5 py-4">
          <BaseDialog.Title className="m-0 text-[16px] font-semibold text-ink-strong">
            {title}
          </BaseDialog.Title>
          <BaseDialog.Close
            aria-label={closeLabel}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] text-ink-muted hover:bg-hover hover:text-ink-strong"
          >
            <X className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
          </BaseDialog.Close>
        </header>
        <div className="max-h-[65vh] overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
        <footer className="flex items-center justify-between gap-2 border-t border-line bg-canvas px-5 py-3">
          {footer}
        </footer>
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  );
}
