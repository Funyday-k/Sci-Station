import { useEffect, useState } from "react";
import { cleanMessageText, isGroupSession, sessionStatusLabel, type LabSessionSummary } from "@/bridge/lab-api";
import { RoundtableIcon } from "./RoundtableIcon";

export function ConversationHistory({ sessions, current, discussion, onOpen, locale, expandKey }: {
  sessions: LabSessionSummary[];
  current?: string;
  discussion?: string;
  onOpen: (session: LabSessionSummary) => void;
  locale: "zh-CN" | "en";
  expandKey: number;
}) {
  const [query, setQuery] = useState("");
  const en = locale === "en";
  useEffect(() => { setQuery(""); }, [expandKey]);
  const filter = query.trim().toLocaleLowerCase();
  const matching = sessions.filter(s => !filter || [s.title, cleanMessageText(s.topic, true)]
    .some(value => value?.toLocaleLowerCase().includes(filter)));
  const parents = new Set(matching.filter(s => !isGroupSession(s)).map(s => s.id));
  const children = new Map<string, LabSessionSummary[]>();
  const roots: LabSessionSummary[] = [];
  for (const entry of matching) {
    const parent = entry.parent_session_id;
    if (isGroupSession(entry) && parent && parents.has(parent)) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent)!.push(entry);
    } else roots.push(entry);
  }

  function row(session: LabSessionSummary, nested = false) {
    const group = isGroupSession(session);
    const title = session.title || cleanMessageText(session.topic, true) || session.id;
    const kind = group ? (en ? "Roundtable" : "圆桌") : (en ? "Conversation" : "对话");
    const active = session.id === current || session.id === discussion;
    return <button key={session.id} type="button" title={title} onClick={() => onOpen(session)}
      aria-label={`${kind} · ${title} · ${sessionStatusLabel(session.status, locale)}`}
      aria-pressed={active}
      className={`flex w-full cursor-pointer items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left text-[13px] hover:bg-hover ${nested ? "pl-5" : "pl-2.5"} ${active ? "bg-subtle font-medium text-ink-strong" : "text-ink"}`}>
      {group && <RoundtableIcon size={15} />}<span className="truncate">{title}</span>
    </button>;
  }

  return <nav aria-label={en ? "Conversations" : "历史对话"} className="space-y-1">
    <div className="px-2 pb-1 text-xs font-semibold text-ink-muted">{en ? "Conversations" : "历史对话"}</div>
    <input type="search" aria-label={en ? "Search conversations" : "搜索会话"}
      placeholder={en ? "Search conversations" : "搜索会话"} value={query}
      onChange={e => setQuery(e.target.value)}
      className="w-full rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink" />
    {!matching.length && <p className="px-2 py-1 text-xs text-ink-muted">
      {filter ? (en ? "No matches" : "无匹配会话") : (en ? "No conversations yet" : "暂无对话")}
    </p>}
    {roots.map(root => <div key={root.id}>
      {row(root)}
      {children.get(root.id)?.map(child => row(child, true))}
    </div>)}
  </nav>;
}
