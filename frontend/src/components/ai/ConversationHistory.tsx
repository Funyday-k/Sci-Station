import { MessageSquare, SquarePen } from "lucide-react";
import { cleanMessageText, isGroupSession, sessionStatusLabel, type LabSessionSummary } from "@/bridge/lab-api";
import { Button } from "@/components/ui/button";
import { RoundtableIcon } from "./RoundtableIcon";

function dateBucket(date: string | undefined, en: boolean) {
  const when = Date.parse(date || "");
  if (!Number.isFinite(when)) return en ? "Earlier" : "更早";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (when >= today.getTime()) return en ? "Today" : "今天";
  today.setDate(today.getDate() - 1);
  if (when >= today.getTime()) return en ? "Yesterday" : "昨天";
  today.setDate(today.getDate() - 6);
  return when >= today.getTime() ? (en ? "Past 7 days" : "过去 7 天") : (en ? "Earlier" : "更早");
}

export function ConversationHistory({ sessions, current, discussion, onOpen, locale, onNew, busy }: {
  sessions: LabSessionSummary[];
  current?: string;
  discussion?: string;
  onOpen: (session: LabSessionSummary) => void;
  locale: "zh-CN" | "en";
  onNew: () => void;
  busy: boolean;
}) {
  const en = locale === "en";
  const parents = new Map(sessions.filter(s => !isGroupSession(s)).map(s => [s.id, s]));
  const children = new Map<string, LabSessionSummary[]>();
  const roots: LabSessionSummary[] = [];
  for (const entry of sessions) {
    const parent = entry.parent_session_id && parents.get(entry.parent_session_id);
    if (isGroupSession(entry) && parent && parent.project_id === entry.project_id && parent.project === entry.project) {
      if (!children.has(parent.id)) children.set(parent.id, []);
      children.get(parent.id)!.push(entry);
    } else roots.push(entry);
  }

  function row(session: LabSessionSummary, nested = false) {
    const group = isGroupSession(session);
    const title = session.title || cleanMessageText(session.topic, true) || session.id;
    const kind = group ? (en ? "Roundtable" : "圆桌") : (en ? "Conversation" : "对话");
    const active = session.id === (discussion || current);
    return <button key={session.id} type="button" title={title} disabled={busy} onClick={() => onOpen(session)}
      aria-label={kind + " · " + title + " · " + sessionStatusLabel(session.status, locale)}
      aria-pressed={active}
      className={"flex w-full cursor-pointer disabled:cursor-default disabled:opacity-50 items-center gap-2 rounded-lg py-2 pr-2 text-left text-[13px] hover:bg-hover " +
        (nested ? "pl-6 " : "pl-2.5 ") + (active ? "bg-subtle font-medium text-ink-strong" : "text-ink")}>
      <span aria-hidden="true" className={active ? "text-accent" : "text-ink-muted"}>
        {group ? <RoundtableIcon size={15} /> : <MessageSquare size={15} strokeWidth={1.65} />}
      </span>
      <span className="truncate">{title}</span>
    </button>;
  }

  const label = en ? "Conversations" : "历史对话";
  const add = en ? "New conversation" : "新建对话";
  return <nav aria-label={label} className="flex h-full min-h-0 flex-col">
    <div className="flex h-12 shrink-0 items-center justify-between border-b border-line pr-2 pl-4">
      <strong className="text-[13px] font-semibold">{label}</strong>
      <Button variant="ghost" size="icon" title={add} aria-label={add} disabled={busy} onClick={onNew}><SquarePen size={16} /></Button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      {!roots.length && <p className="px-2 py-3 text-xs text-ink-muted">{en ? "No conversations yet" : "暂无对话"}</p>}
      {roots.map((root, i) => {
        const date = dateBucket(root.updated_at || root.created_at, en);
        const previous = roots[i - 1];
        return <div key={root.id}>
          {(!previous || date !== dateBucket(previous.updated_at || previous.created_at, en)) &&
            <div className="px-2 pt-4 pb-1 text-xs font-medium text-ink-muted">{date}</div>}
          {row(root)}
          {children.get(root.id)?.map(child => row(child, true))}
        </div>;
      })}
    </div>
  </nav>;
}
