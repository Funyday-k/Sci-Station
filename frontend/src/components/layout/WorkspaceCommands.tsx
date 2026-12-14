import { useEffect, useRef, useState } from "react";
import { requestJSON } from "@/bridge/api-client";
import { requestWorkspaceChange } from "@/bridge/router";
import { fetchWorkspaceInfo } from "@/bridge/studio-api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";

const actions = {
  openWorkspace: "open", createWorkspace: "setup", renameWorkspace: "rename",
  revealWorkspace: "reveal", forgetWorkspace: "forget",
} as const;
type WorkspaceDialogAction = "setup" | "rename" | "forget";
type LocalizedName = { title: string; chineseTitle: string };
type WorkspaceTemplate = LocalizedName & { id: string; available: boolean; modules?: LocalizedName[] };

function message(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}

export function WorkspaceCommands() {
  const [dialog, setDialog] = useState<WorkspaceDialogAction | null>(null);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const en = document.documentElement.lang.startsWith("en");

  useEffect(() => {
    function handle(event: Event) {
      const id = (event as CustomEvent).detail;
      if (event.defaultPrevented || typeof id !== "string" || !Object.hasOwn(actions, id)) return;
      event.preventDefault();
      if (pending.current || dialog || error) return;
      const action = actions[id as keyof typeof actions];
      function run() {
        if (action === "open" || action === "reveal") {
          pending.current = true;
          void requestJSON("/api/workspace/" + action, { body: {} })
            .catch(err => setError(message(err)))
            .finally(() => { pending.current = false; });
        } else {
          setDialog(action);
        }
      }
      if (action === "reveal" || action === "forget") run();
      else requestWorkspaceChange(run);
    }
    window.addEventListener("scistation:command", handle);
    return () => window.removeEventListener("scistation:command", handle);
  }, [dialog, error]);

  if (dialog) return <WorkspaceDialog action={dialog} en={en} close={() => setDialog(null)} />;
  if (!error) return null;
  const close = en ? "Close" : "关闭";
  return <Dialog open onOpenChange={open => { if (!open) setError(""); }}>
    <DialogContent title={en ? "Workspace unavailable" : "无法访问工作区"} closeLabel={close}
      footer={<Button onClick={() => setError("")}>{close}</Button>}>
      <p role="alert" className="m-0 text-sm">{error}</p>
    </DialogContent>
  </Dialog>;
}

const fieldClass = "mt-1.5 h-9 w-full rounded-md border border-control-line bg-surface px-3 text-[13px] text-ink-strong";

function WorkspaceDialog({ action, en, close }: { action: WorkspaceDialogAction; en: boolean; close: () => void }) {
  const setup = action === "setup";
  const forget = action === "forget";
  const [name, setName] = useState(setup ? "ResearchWorkspace" : "");
  const [templates, setTemplates] = useState<WorkspaceTemplate[]>([]);
  const [template, setTemplate] = useState("");
  const [useEmptyFolder, setUseEmptyFolder] = useState(false);
  const [sample, setSample] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [loading, setLoading] = useState(!forget);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = templates.find(item => item.id === template && item.available);
  const text = (item: LocalizedName) => en ? item.title : item.chineseTitle;

  useEffect(() => {
    if (forget) return;
    let active = true;
    async function load() {
      if (setup) {
        const list = await requestJSON<WorkspaceTemplate[]>("/api/workspace/templates");
        if (!active) return;
        const preferred = list.find(t => t.id === "literature-review" && t.available) ?? list.find(t => t.available);
        if (!preferred) throw new Error(en ? "No available workspace templates." : "没有可用的工作区模板。");
        setTemplates(list);
        setTemplate(preferred.id);
      } else {
        const info = await fetchWorkspaceInfo();
        if (!active) return;
        setName(info.folder ?? "");
      }
      setLoading(false);
    }
    void load().catch(err => { if (active) setError(message(err)); });
    return () => { active = false; };
  }, [en, forget, setup]);

  const named = useEmptyFolder || !!name.trim();
  const valid = !loading && !busy && (forget || (named && (!setup || (!!selected && acknowledged))));
  async function submit() {
    if (!valid) return;
    setBusy(true);
    setError("");
    try {
      const body = setup ? { name: name.trim(), template, useEmptyFolder, sample, acknowledged }
        : forget ? {} : { name: name.trim() };
      const result = await requestJSON<{ opened?: boolean }>("/api/workspace/" + action, { body });
      if (!setup || result.opened) close();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  const title = setup ? (en ? "Create workspace" : "创建工作区")
    : forget ? (en ? "Forget recent workspace?" : "清除最近工作区记录？") : (en ? "Rename workspace" : "重命名工作区");
  const confirm = setup ? (useEmptyFolder ? (en ? "Select empty folder and create…" : "选择空文件夹并创建…")
    : (en ? "Choose location and create…" : "选择位置并创建…"))
    : forget ? (en ? "Forget" : "清除记录") : (en ? "Rename" : "重命名");
  const nameLabel = !setup ? (en ? "New folder name" : "新的文件夹名称")
    : useEmptyFolder ? (en ? "Workspace display name (optional)" : "工作区显示名称（可选）") : (en ? "Workspace name" : "工作区名称");

  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent title={title} closeLabel={en ? "Close" : "关闭"} footer={<>
      <Button disabled={busy} onClick={close}>{en ? "Cancel" : "取消"}</Button>
      <Button type="submit" form="workspace-action" variant={forget ? "danger" : "primary"} disabled={!valid}>
        {busy ? (en ? "Working…" : "处理中…") : confirm}
      </Button>
    </>}>
      <form id="workspace-action" onSubmit={event => { event.preventDefault(); void submit(); }} className="space-y-4 text-[13px]">
        {forget && <p className="m-0">{en ? "The current workspace will stay open. All files will be kept." : "当前工作区会继续打开，所有文件都会保留。"}</p>}
        {loading && !error && <span role="status">{en ? "Loading…" : "正在读取…"}</span>}
        {!loading && !forget && <fieldset className="space-y-4" disabled={busy}>
          <label className="block">{nameLabel}
            <input className={fieldClass} autoFocus required={!useEmptyFolder} maxLength={100}
              value={name} onFocus={event => event.target.select()} onChange={event => setName(event.target.value)} />
          </label>
          {!setup && <p className="m-0 text-ink-muted">
            {en ? "The workspace folder will be renamed in its current location and reopened." : "将在原位置重命名工作区文件夹并重新打开。"}
          </p>}
          {setup && <>
            <label className="block">{en ? "Template" : "配置模板"}
              <select className={fieldClass} value={template} onChange={event => setTemplate(event.target.value)}>
                {templates.map(t => <option key={t.id} disabled={!t.available} value={t.id}>{text(t)}</option>)}
              </select>
            </label>
            <p className="text-xs text-ink-muted">{selected?.modules?.map(text).join(en ? ", " : "、")}</p>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={useEmptyFolder} onChange={event => setUseEmptyFolder(event.target.checked)} />
              {en ? "Use an existing empty folder" : "使用已有空文件夹"}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={sample} onChange={event => setSample(event.target.checked)} />
              {en ? "Include a sample project and practice notes" : "加入示例项目与练习笔记"}
            </label>
            <label className="flex items-center gap-2 border-t border-line pt-3">
              <input type="checkbox" required checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} />
              {en ? "I understand that creation does not save model credentials or run AI." : "我了解创建工作区不会保存模型凭据或运行 AI。"}
            </label>
          </>}
        </fieldset>}
        {error && <p role="alert" className="m-0 text-danger">{error}</p>}
      </form>
    </DialogContent>
  </Dialog>;
}
