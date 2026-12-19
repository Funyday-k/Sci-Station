import { useId, useRef, useState } from "react";
import { Menu } from "@base-ui/react/menu";
import { ArrowUp, BookOpen, FileText, FolderKanban, Notebook, Paperclip, Plus, Sparkles, Square, X } from "lucide-react";
import { attachmentKey, fileKey, type ChatAttachment } from "@/bridge/lab-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { ariaShortcut, handleComposerKey, shortcutLabel, useShortcuts } from "@/bridge/shortcuts";
import { RoundtableIcon } from "./RoundtableIcon";
import { ModelPicker } from "./ModelPicker";
import type { ModelOption } from "./model-picker-options";
import { Button } from "@/components/ui/button";

export type { ModelOption } from "./model-picker-options";
export type ChatCommand = "roundtable" | "discover";

export function FloatingComposer({ value, onChange, onSubmit, onCancel, running, disabled, models,
  selectedModel, onSelectModel, onCommand, onAttach, attachments, onRemove, projects, scope, locale }: {
  value: string; onChange: (next: string) => void; onSubmit: () => void; onCancel: () => void;
  running: boolean; disabled: boolean; models: readonly ModelOption[]; selectedModel: string;
  onSelectModel: (id: string) => void; onCommand: (command: ChatCommand, fromSlash: boolean) => void;
  onAttach: (from: "project" | "external") => void;
  attachments: (ChatAttachment | File)[]; onRemove: (item: ChatAttachment | File) => void;
  projects?: ResearchProject[]; scope?: string;
  locale: "zh-CN" | "en";
}) {
  const en = locale === "en";
  const shortcuts = useShortcuts();
  const commands = [
    { id: "roundtable", label: en ? "Start roundtable" : "圆桌讨论", Icon: RoundtableIcon },
    { id: "discover", label: en ? "Discover papers" : "发现论文", Icon: Sparkles },
  ] as const;
  const contextMenuLabel = en ? "Add attachments" : "添加附件";
  const menuItemClass = "flex min-h-[34px] cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[13px] data-highlighted:bg-subtle";
  const addButton = useRef<HTMLButtonElement>(null);
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const menuId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const prefix = value.trimStart().toLowerCase();
  const matches = !dismissed && !running && !disabled && /^\/\S*$/.test(prefix)
    ? commands.filter(c => (`/${c.id}`).startsWith(prefix) || (c.id === "roundtable" && "/圆桌".startsWith(prefix))) : [];
  const selected = highlight < matches.length ? highlight : 0;
  const command = /^\/(roundtable|discover|圆桌)(?:\s|$)/.exec(prefix)?.[1];
  const canSend = !running && !disabled && !!value.trim() &&
    (!!selectedModel || !!command || !!matches.length);

  function invoke(id: ChatCommand) {
    input.current?.focus();
    onCommand(id, true);
  }

  function send() {
    if (!canSend) return;
    if (matches.length) invoke(matches[selected].id);
    else if (command) invoke(command === "discover" ? "discover" : "roundtable");
    else onSubmit();
  }

  return <div className="shrink-0 bg-canvas px-3 pt-2 pb-4 sm:px-6">
    <div className="mx-auto max-w-[74ch] space-y-2 rounded-[18px] border border-line bg-elevated px-3 py-2 shadow-sm focus-within:border-accent/50">
      {attachments.length > 0 && <ul aria-label={en ? "Attachments" : "已添加的附件"}
        className="flex max-h-[74px] flex-wrap gap-1.5 overflow-auto">
        {attachments.map(item => {
          const external = item instanceof File;
          const title = external ? item.name : item.title;
          const Icon = external ? Paperclip : item.kind === "paper" ? BookOpen : item.kind === "note" ? Notebook : FileText;
          const owner = !external && item.projectId !== scope &&
            (projects?.find(p => p.id === item.projectId)?.name || item.projectId);
          const label = owner ? `${owner} · ${title}` : title;
          return <li key={external ? fileKey(item) : attachmentKey(item)}
            className="flex min-h-[27px] max-w-full items-center gap-1 rounded-md bg-subtle pr-0.5 pl-2 text-xs">
            <Icon size={13} aria-hidden="true" className="shrink-0 text-ink-muted" />
            <span className="truncate" title={label}>{label}</span>
            <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0" disabled={running || disabled}
              aria-label={`${en ? "Remove" : "移除"} ${title}`} title={label} onClick={event => {
                const row = event.currentTarget.parentElement;
                const next = row?.nextElementSibling ?? row?.previousElementSibling;
                onRemove(item);
                (next?.querySelector("button") ?? addButton.current)?.focus();
              }}><X size={13} aria-hidden="true" /></Button>
          </li>;
        })}
      </ul>}
      {!!matches.length && <div role="listbox" id={menuId} aria-label={en ? "Chat commands" : "聊天命令"} className="border-b border-line pb-1">
        {matches.map(({ id, label, Icon }, i) => <button type="button" role="option" id={`${menuId}-${i}`} key={id}
          aria-selected={selected === i} onMouseEnter={() => setHighlight(i)} onClick={() => invoke(id)}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs aria-selected:bg-subtle">
          <Icon size={14}/><strong>/{id === "roundtable" && prefix.startsWith("/圆") ? "圆桌" : id}</strong>{label}
        </button>)}
      </div>}
      <textarea ref={input} rows={2} value={value} disabled={running} aria-label={en ? "Ask AI" : "向 AI 提问"}
        aria-controls={matches.length ? menuId : undefined}
        aria-activedescendant={matches.length ? `${menuId}-${selected}` : undefined}
        placeholder={en ? "Ask a research question, or type / for skills and roundtables…" : "输入科研问题，或键入 / 调用技能与圆桌…"}
        onChange={e => { onChange(e.target.value); setHighlight(0); setDismissed(false); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (matches.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setHighlight((selected + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
          } else if (matches.length && e.key === "Escape") {
            e.preventDefault(); setDismissed(true);
          } else {
            handleComposerKey(e, shortcuts, send, onChange);
          }
        }}
        className="block w-full resize-none bg-transparent px-1 text-sm leading-relaxed text-ink-strong outline-none" />
      <div className="flex flex-wrap items-center gap-1 border-t border-line pt-2">
        <Menu.Root modal={false} disabled={running || disabled}>
          <Menu.Trigger ref={addButton} render={<Button size="icon" variant="ghost" />} aria-label={contextMenuLabel}>
            <Plus size={16} aria-hidden="true" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner side="top" align="start" sideOffset={6} className="z-20">
              <Menu.Popup aria-label={contextMenuLabel}
                className="min-w-48 rounded-md border border-line bg-elevated p-1 text-ink shadow-md">
                <Menu.Item className={menuItemClass} onClick={() => onAttach("external")}>
                  <Paperclip size={15} aria-hidden="true" />
                  {en ? "Upload external files" : "上传外部文件"}
                </Menu.Item>
                <Menu.Item className={menuItemClass} onClick={() => onAttach("project")}>
                  <FolderKanban size={15} aria-hidden="true" />
                  {en ? "Choose from a project" : "从项目中选择"}
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        <ModelPicker models={models} selectedId={selectedModel} onSelect={onSelectModel} en={en}
          label={en ? "Select model" : "选择模型"} disabled={running || disabled}
          placeholder={models.length
            ? (en ? "Model unavailable · choose another" : "原模型不可用，请重新选择")
            : (en ? "No models" : "暂无模型")} />
        <Button className="ml-auto" variant={running ? "danger" : "primary"} size="icon" disabled={!running && !canSend}
          aria-label={running ? (en ? "Stop generation" : "停止生成") : (en ? "Send message" : "发送消息")}
          aria-keyshortcuts={running ? undefined : ariaShortcut(shortcuts.send)}
          title={running ? undefined : shortcutLabel(shortcuts.send)}
          onClick={running ? onCancel : send}>{running ? <Square size={15}/> : <ArrowUp size={16}/>}</Button>
      </div>
    </div>
  </div>;
}
