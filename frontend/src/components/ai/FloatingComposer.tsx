import { useId, useState } from "react";
import { Menu } from "@base-ui/react/menu";
import { ArrowUp, Paperclip, Plus, Sparkles, Square, Users, X } from "lucide-react";
import { attachmentKey, type ChatAttachment } from "@/bridge/lab-api";
import { ariaShortcut, handleComposerKey, shortcutLabel, useShortcuts } from "@/bridge/shortcuts";
import { Button } from "@/components/ui/button";

export interface ModelOption { id: string; label: string }
export type ChatCommand = "roundtable" | "discover";

export function FloatingComposer({ value, onChange, onSubmit, onCancel, running, disabled, models,
  selectedModel, onSelectModel, onCommand, onAttach, attachments, onRemove, locale }: {
  value: string; onChange: (next: string) => void; onSubmit: () => void; onCancel: () => void;
  running: boolean; disabled: boolean; models: readonly ModelOption[]; selectedModel: string;
  onSelectModel: (id: string) => void; onCommand: (command: ChatCommand, fromSlash: boolean) => void;
  onAttach: () => void; attachments: ChatAttachment[]; onRemove: (item: ChatAttachment) => void;
  locale: "zh-CN" | "en";
}) {
  const en = locale === "en";
  const shortcuts = useShortcuts();
  const commands = [
    { id: "roundtable", label: en ? "Start roundtable" : "圆桌讨论", Icon: Users },
    { id: "discover", label: en ? "Discover papers" : "发现论文", Icon: Sparkles },
  ] as const;
  const contextMenuLabel = en ? "Add context or tools" : "添加资料或调用指令";
  const menuItemClass = "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs data-highlighted:bg-subtle";
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const menuId = useId();
  const matches = !dismissed && /^\/\w*$/.test(value)
    ? commands.filter(c => (`/${c.id}`).startsWith(value.toLowerCase())) : [];
  const canSend = !running && !disabled && !!value.trim() &&
    (!!selectedModel || /^\/(roundtable|discover|圆桌)(?:\s|$)/i.test(value));

  return <div className="shrink-0 bg-canvas px-3 pt-2 pb-4 sm:px-6">
    <div className="mx-auto max-w-[74ch] space-y-2 rounded-[18px] border border-line bg-elevated px-3 py-2 shadow-sm focus-within:border-accent/50">
      {attachments.length > 0 && <ul className="flex max-h-20 flex-wrap gap-1.5 overflow-auto">
        {attachments.map(item => <li key={attachmentKey(item)} className="flex max-w-full items-center gap-1 rounded-md bg-subtle px-2 text-xs">
          <span className="truncate">{item.title}</span>
          <button type="button" disabled={running} onClick={() => onRemove(item)} aria-label={`${en ? "Remove" : "移除"} ${item.title}`}>
            <X size={14} /></button></li>)}
      </ul>}
      {!!matches.length && <div role="listbox" id={menuId} aria-label={en ? "Chat commands" : "聊天命令"} className="border-b border-line pb-1">
        {matches.map(({ id, label, Icon }, i) => <button type="button" role="option" id={`${menuId}-${i}`} key={id}
          aria-selected={highlight === i} onMouseEnter={() => setHighlight(i)} onClick={() => onCommand(id, true)}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs aria-selected:bg-subtle">
          <Icon size={14}/><strong>/{id}</strong>{label}
        </button>)}
      </div>}
      <textarea rows={2} value={value} disabled={running} aria-label={en ? "Ask AI" : "向 AI 提问"}
        aria-controls={matches.length ? menuId : undefined}
        aria-activedescendant={matches.length ? `${menuId}-${highlight}` : undefined}
        placeholder={en ? "Ask a research question, or type / for skills and roundtables…" : "输入科研问题，或键入 / 调用技能与圆桌…"}
        onChange={e => { onChange(e.target.value); setHighlight(0); setDismissed(false); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (matches.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setHighlight((highlight + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
          } else if (matches.length && e.key === "Escape") {
            e.preventDefault(); setDismissed(true);
          } else {
            handleComposerKey(e, shortcuts, () => {
              if (matches.length) onCommand(matches[highlight].id, true);
              else if (canSend) onSubmit();
            }, onChange);
          }
        }}
        className="block w-full resize-none bg-transparent px-1 text-sm leading-relaxed text-ink-strong outline-none" />
      <div className="flex flex-wrap items-center gap-1 border-t border-line pt-2">
        <Menu.Root modal={false} disabled={running}>
          <Menu.Trigger render={<Button size="icon" variant="ghost" />} aria-label={contextMenuLabel}>
            <Plus size={16} aria-hidden="true" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner side="top" align="start" sideOffset={6} className="z-20">
              <Menu.Popup aria-label={contextMenuLabel}
                className="min-w-48 rounded-md border border-line bg-elevated p-1 text-ink shadow-md">
                <Menu.Item className={menuItemClass} onClick={onAttach}>
                  <Paperclip size={14} aria-hidden="true" />
                  {en ? "Attach project papers & docs" : "引用项目文献与文档"}
                </Menu.Item>
                <Menu.Separator className="my-1 h-px bg-line" />
                <Menu.Group>
                  <Menu.GroupLabel className="px-2 py-1 text-xs font-medium text-ink-muted">
                    {en ? "Slash commands" : "快捷指令"}
                  </Menu.GroupLabel>
                  {[...commands].reverse().map(({ id, label, Icon }) => (
                    <Menu.Item key={id} className={menuItemClass} onClick={() => onCommand(id, true)}>
                      <Icon size={14} aria-hidden="true" />
                      <code className="font-mono font-medium">/{id}</code> {label}
                    </Menu.Item>
                  ))}
                </Menu.Group>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        <select aria-label={en ? "Select model" : "选择模型"} value={selectedModel}
          onChange={e => onSelectModel(e.target.value)} disabled={!models.length || running}
          className="h-7 max-w-36 truncate rounded-md bg-subtle px-1 text-xs text-ink">
          {!models.length && <option value="">{en ? "No models" : "暂无模型"}</option>}
          {models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
        <Button className="ml-auto" variant={running ? "danger" : "primary"} size="icon" disabled={!running && !canSend}
          aria-label={running ? (en ? "Stop generation" : "停止生成") : (en ? "Send message" : "发送消息")}
          aria-keyshortcuts={running ? undefined : ariaShortcut(shortcuts.send)}
          title={running ? undefined : shortcutLabel(shortcuts.send)}
          onClick={running ? onCancel : onSubmit}>{running ? <Square size={15}/> : <ArrowUp size={16}/>}</Button>
      </div>
    </div>
  </div>;
}
