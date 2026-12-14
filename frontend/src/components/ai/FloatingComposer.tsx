import { useId, useState } from "react";
import { ArrowUp, Paperclip, Sparkles, Square, Users, X } from "lucide-react";
import { attachmentKey, type ChatAttachment } from "@/bridge/lab-api";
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
  const commands = [
    { id: "roundtable", label: en ? "Roundtable" : "圆桌讨论", Icon: Users },
    { id: "discover", label: en ? "Discover papers" : "发现论文", Icon: Sparkles },
  ] as const;
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const menuId = useId();
  const matches = !dismissed && /^\/\w*$/.test(value)
    ? commands.filter(c => (`/${c.id}`).startsWith(value.toLowerCase())) : [];
  const canSend = !running && !disabled && !!value.trim() &&
    (!!selectedModel || /^\/(roundtable|discover|圆桌)(?:\s|$)/i.test(value));

  return <div className="shrink-0 bg-surface px-3 pt-2 pb-4 sm:px-6">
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
        placeholder={en ? "Ask a question, or type / for tools…" : "输入科研问题，或键入 / 选择工具…"}
        onChange={e => { onChange(e.target.value); setHighlight(0); setDismissed(false); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.shiftKey) return;
          if (matches.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setHighlight((highlight + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
          } else if (matches.length && e.key === "Escape") {
            e.preventDefault(); setDismissed(true);
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (matches.length) onCommand(matches[highlight].id, true);
            else if (canSend) onSubmit();
          }
        }}
        className="block w-full resize-none bg-transparent px-1 text-sm leading-relaxed text-ink-strong outline-none" />
      <div className="flex flex-wrap items-center gap-1 border-t border-line pt-2">
        <select aria-label={en ? "Select model" : "选择模型"} value={selectedModel}
          onChange={e => onSelectModel(e.target.value)} disabled={!models.length || running}
          className="h-7 max-w-36 truncate rounded-md bg-subtle px-1 text-xs text-ink">
          {!models.length && <option value="">{en ? "No models" : "暂无模型"}</option>}
          {models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
        <Button size="sm" variant="ghost" disabled={running} onClick={onAttach}><Paperclip size={14}/>{en ? "Attach sources" : "引用资料"}</Button>
        {[...commands].reverse().map(({ id, label, Icon }) => <Button key={id} size="sm" variant="ghost" disabled={running}
          onClick={() => onCommand(id, false)}><Icon size={14}/>{label}</Button>)}
        <Button className="ml-auto" variant={running ? "danger" : "primary"} size="icon" disabled={!running && !canSend}
          aria-label={running ? (en ? "Stop generation" : "停止生成") : (en ? "Send message" : "发送消息")}
          onClick={running ? onCancel : onSubmit}>{running ? <Square size={15}/> : <ArrowUp size={16}/>}</Button>
      </div>
    </div>
  </div>;
}
