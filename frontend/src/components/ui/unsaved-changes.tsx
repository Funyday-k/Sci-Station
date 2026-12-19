import { useCallback, useEffect, useState } from "react";
import { useSpaLeaveGuard } from "@/bridge/router";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";

// Keep the router's original action (including Back/Forward history traversal).
// Only retry once React has removed both guards after a save or discard.
export function useUnsavedChanges(dirty: boolean, saving: boolean, retainsDraft?: (route: string) => boolean) {
  const [pending, setPending] = useState<(() => void) | null>(null);
  const guarded = dirty || saving;
  const requestLeave = useCallback((retry: () => void, nextRoute?: string) => {
    if (nextRoute && retainsDraft?.(nextRoute)) return true;
    setPending(previous => previous ?? retry);
    return false;
  }, [retainsDraft]);
  useSpaLeaveGuard(guarded ? requestLeave : null, true);

  useEffect(() => {
    if (!guarded) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [guarded]);

  useEffect(() => {
    if (pending && !guarded) {
      setPending(null);
      pending();
    }
  }, [guarded, pending]);

  return { confirmLeave: Boolean(pending) && guarded, cancelLeave: () => setPending(null) };
}

export function DiscardChangesDialog({
  isEn, open, description, onCancel, onDiscard, action = "leave", saving = false,
}: {
  isEn: boolean;
  open: boolean;
  saving?: boolean;
  description: string;
  onCancel: () => void;
  onDiscard: () => void;
  action?: "leave" | "close" | "switch";
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onCancel(); }}>
      <DialogContent
        title={saving
          ? (isEn ? "Saving settings" : "正在保存设置")
          : (isEn ? "Discard unsaved changes?" : "放弃未保存的修改？")}
        closeLabel={isEn ? "Close" : "关闭"}
        footer={
          <>
            <Button variant="secondary" onClick={onCancel}>
              {saving ? (isEn ? "Stay here" : "留在此页") : (isEn ? "Keep editing" : "继续编辑")}
            </Button>
            {!saving && (
              <Button variant="danger" onClick={onDiscard}>
                {action === "leave" && (isEn ? "Discard and leave" : "放弃修改并离开")}
                {action === "close" && (isEn ? "Discard and close" : "放弃修改并关闭")}
                {action === "switch" && (isEn ? "Discard and switch" : "放弃修改并切换")}
              </Button>
            )}
          </>
        }
      >
        {saving
          ? (isEn ? "Waiting for the save to finish before leaving." : "正在等待保存完成。若没有其他未保存的修改，将自动离开。")
          : description}
      </DialogContent>
    </Dialog>
  );
}
