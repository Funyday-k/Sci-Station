import { useEffect, useState } from "react";
import {
  defaultShortcuts, saveShortcuts, shortcutChord, shortcutIds, shortcutLabel, shortcutProblem,
  useShortcuts, type Shortcut, type Shortcuts,
} from "@/bridge/shortcuts";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";

export function ShortcutsPanel({ isEn }: { isEn: boolean }) {
  const bindings = useShortcuts();
  const [recording, setRecording] = useState<Shortcut | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const labels = isEn ? {
    search: "Search workspace", sidebar: "Toggle sidebar", settings: "Open settings",
    close: "Close command palette", send: "Send message", newline: "New line in composer",
  } : {
    search: "搜索工作区", sidebar: "切换侧栏", settings: "打开设置",
    close: "关闭命令面板", send: "发送消息", newline: "在输入框中换行",
  };
  const groups: [string, Shortcut[]][] = [
    [isEn ? "Workspace" : "工作区", ["search", "sidebar", "settings", "close"]],
    [isEn ? "Chat & roundtable" : "AI 对话与圆桌", ["send", "newline"]],
  ];

  function finish() {
    setRecording(null);
    setError("");
  }

  function save(next: Shortcuts) {
    finish();
    if (saveShortcuts(next)) setStatus(isEn ? "Shortcuts updated." : "快捷键已更新。");
    else setError(isEn ? "Could not save shortcuts on this device." : "无法在此设备保存快捷键。");
  }

  function assign(id: Shortcut, chord: string) {
    const issue = shortcutProblem(bindings, id, chord);
    if (issue === "reserved") setError(isEn ? "Reserved by a system or menu command." : "此组合键已被系统或菜单占用。");
    else if (issue === "invalid") setError(isEn ? "Use ⌘ or Ctrl with a letter, number, comma or Enter." : "请使用 ⌘ 或 Ctrl 搭配字母、数字、逗号或 Enter。");
    else if (issue) setError(isEn ? `Already assigned to “${labels[issue]}”.` : `此快捷键已用于“${labels[issue]}”。`);
    else save({ ...bindings, [id]: chord });
  }

  useEffect(() => {
    if (!recording) return;
    const record = (event: KeyboardEvent) => {
      if (event.key === "Tab") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat || event.isComposing || event.keyCode === 229 ||
          ["Meta", "Control", "Shift", "Alt"].includes(event.key)) return;
      if (event.key === "Escape") finish();
      else assign(recording, shortcutChord(event));
    };
    const nativeCommand = (event: Event) => {
      // Native accelerators may consume the keystroke before it reaches the WebView.
      event.preventDefault();
      if ((event as CustomEvent).detail === "settings") assign(recording, defaultShortcuts.settings);
      else setError(isEn ? "Reserved by a menu command." : "此组合键已被菜单占用。");
    };
    window.addEventListener("keydown", record, true);
    window.addEventListener("scistation:command", nativeCommand, true);
    window.addEventListener("blur", finish);
    return () => {
      window.removeEventListener("keydown", record, true);
      window.removeEventListener("scistation:command", nativeCommand, true);
      window.removeEventListener("blur", finish);
    };
  });

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <CardDescription className="mt-0" role="status">
        {recording ? (isEn ? "Press a shortcut. Esc cancels." : "按下快捷键，按 Esc 取消。") :
          status || (isEn ? "Select a shortcut to change it." : "点击快捷键即可修改。")}
      </CardDescription>
      <Button size="sm" disabled={!shortcutIds.some(id => bindings[id] !== defaultShortcuts[id])}
        onClick={() => save(defaultShortcuts)}>{isEn ? "Reset all" : "全部重置"}</Button>
    </div>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <Card className="py-2">
      <table className="w-full text-left" aria-label={isEn ? "Keyboard shortcuts" : "快捷键"}>
        <thead className="sr-only">
          <tr><th>{isEn ? "Action" : "操作"}</th><th>{isEn ? "Shortcut" : "快捷键"}</th></tr>
        </thead>
        {groups.map(([title, actions]) => <tbody key={title}>
          <tr><th scope="rowgroup" colSpan={2} className="pt-3 pb-2"><CardTitle>{title}</CardTitle></th></tr>
          {actions.map(id => <tr key={id} className="border-t border-line">
            <th scope="row" className="py-2 text-[13px] font-normal text-ink">{labels[id]}</th>
            <td className="py-2"><div className="flex flex-wrap items-center justify-end gap-2">
              <Button size="sm" className="min-w-20 aria-pressed:border-accent aria-pressed:text-accent"
                aria-label={isEn ? `Edit shortcut for ${labels[id]}` : `修改“${labels[id]}”快捷键`}
                aria-pressed={recording === id}
                onClick={event => {
                  event.currentTarget.focus();
                  setStatus(""); setError("");
                  setRecording(recording === id ? null : id);
                }}
                onBlur={() => { if (recording === id) finish(); }}>
                <kbd>{recording === id ? (isEn ? "Press shortcut…" : "按下快捷键…") : shortcutLabel(bindings[id])}</kbd>
              </Button>
              <Button size="sm" variant="ghost" disabled={bindings[id] === defaultShortcuts[id]}
                aria-label={isEn ? `Reset ${labels[id]}` : `重置“${labels[id]}”`}
                onClick={() => assign(id, defaultShortcuts[id])}>{isEn ? "Reset" : "重置"}</Button>
            </div></td>
          </tr>)}
        </tbody>)}
      </table>
    </Card>
  </div>;
}
