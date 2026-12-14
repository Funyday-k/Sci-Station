import { useState } from "react";
import { ArrowUp, MessageSquare, Users, X } from "lucide-react";
import { cancelLabSession, cleanMessageText, isGroupSession, runLabRound, sessionStatusLabel,
  type LabSession, type LabSessionSummary } from "@/bridge/lab-api";
import { ReasoningDisclosure } from "@/components/ai/ReasoningDisclosure";
import { ScientificMarkdown } from "@/components/ai/ScientificMarkdown";
import { SEAT_COLORS } from "@/components/ai/RoundtableToolCard";
import { Badge } from "@/components/ui/badge";
import { ariaShortcut, handleComposerKey, shortcutLabel, useShortcuts } from "@/bridge/shortcuts";
import { Button } from "@/components/ui/button";

export type PanelTab = "current" | "history";
type Locale = "en" | "zh-CN";

function Discussion({ session, locale, starting, onUpdate }: {
  session: LabSession; locale: Locale; starting: boolean; onUpdate: (session: LabSession) => void;
}) {
  const en = locale === "en";
  const shortcuts = useShortcuts();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = session.status === "running";
  const rounds = session.rounds || [];
  const seats = session.seats || [];

  async function act(stop: boolean) {
    if (busy || starting || (!stop && (!draft.trim() || running))) return;
    setError(""); setBusy(true);
    try {
      const updated = stop ? await cancelLabSession(session.id) :
        await runLabRound(session.id, rounds.length, draft.trim());
      onUpdate(updated);
      if (!stop) setDraft("");
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }
  return <>
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
      <div className="space-y-1">
        <h2 className="break-words font-reading text-lg font-semibold text-ink-strong">{session.topic}</h2>
        <Badge variant="neutral">{sessionStatusLabel(session.status, locale)}</Badge>
      </div>
      {!rounds.length && <p className="text-sm text-ink-muted">{starting ? (en ? "Starting round 1…" : "正在启动第 1 轮…") :
        (en ? "Send a message to start round 1." : "发送消息以开始第 1 轮。")}</p>}
      {rounds.map(round => <section key={round.number} className="space-y-3 border-t border-line pt-3">
        <h3 className="text-sm font-semibold">{en ? `Round ${round.number}` : `第 ${round.number} 轮`}</h3>
        {round.number > 1 && round.note && <p className="rounded-lg bg-subtle p-2 text-sm">{round.note}</p>}
        {round.turns?.map((turn, i) => {
          const seat = seats.findIndex(s => s.seat === turn.seat);
          const index = seat < 0 ? i : seat;
          const model = turn.model_label || turn.model || seats[seat]?.label || seats[seat]?.model || turn.seat;
          const activity = (session.events || []).filter(e => e.round === round.number && e.seat === turn.seat &&
            !["seat_started", "seat_done"].includes(e.type)).map(e => e.detail).filter(Boolean);
          const details = [turn.thinking, ...activity, ...(turn.activity || []).map(a => a.summary || a.title || a.tool)].filter((v): v is string => !!v);
          return <article key={`${turn.seat}-${i}`} className="min-w-0 space-y-2 break-words">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-elevated px-2 py-0.5 text-xs font-semibold text-ink-strong">
                <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: SEAT_COLORS[index % SEAT_COLORS.length] }} />
                {en ? "Seat" : "席位"} {index + 1} · {model}</span>
              {turn.status !== "done" && <Badge variant="neutral">{sessionStatusLabel(turn.status, locale)}</Badge>}
            </div>
            <ReasoningDisclosure summary={en ? "Reasoning & tool steps" : "思考与检索过程"} details={details} />
            {turn.text && <ScientificMarkdown content={turn.text} />}
            {turn.error && <p className="text-sm text-danger">{turn.error}</p>}
          </article>;
        })}
      </section>)}
    </div>
    <form className="m-3 space-y-2 rounded-2xl border border-line bg-elevated p-2.5" onSubmit={e => { e.preventDefault(); void act(false); }}>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      <textarea className="block w-full resize-none bg-transparent text-sm text-ink-strong outline-none" rows={2}
        aria-label={en ? "Roundtable follow-up" : "圆桌追问"} placeholder={en ? "Guide the next round…" : "引导下一轮讨论…"}
        disabled={busy} value={draft} onChange={e => setDraft(e.target.value)}
        onKeyDown={e => handleComposerKey(e, shortcuts, () => void act(false), setDraft)} />
      <div className="flex justify-end">
        {running ? <Button size="sm" disabled={busy} onClick={() => void act(true)}>{en ? "Stop" : "停止"}</Button> :
          <Button type="submit" variant="primary" size="sm" aria-keyshortcuts={ariaShortcut(shortcuts.send)}
            title={shortcutLabel(shortcuts.send)} disabled={!draft.trim() || busy || starting}>
            <ArrowUp size={14}/>{en ? "Send" : "发送"}</Button>}
      </div>
    </form>
  </>;
}

export function RoundtableRightPanel({ tab, setTab, current, sessions, locale, starting, onClose, onOpen, onUpdate }: {
  tab: PanelTab; setTab: (tab: PanelTab) => void; current: LabSession | null;
  sessions: LabSessionSummary[]; locale: Locale; starting: boolean; onClose: () => void;
  onOpen: (session: LabSessionSummary) => void; onUpdate: (session: LabSession) => void;
}) {
  const en = locale === "en";
  const [query, setQuery] = useState("");
  const filtered = sessions.filter(s => `${s.title || ""} ${cleanMessageText(s.topic, true)} ${s.id}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <aside aria-label={en ? "Conversations & discussions" : "会话与讨论"}
    className="absolute inset-y-0 right-0 z-20 flex w-[min(360px,100%)] flex-col border-l border-line bg-canvas shadow-lg xl:static xl:z-auto xl:shrink-0 xl:shadow-none"
    onKeyDown={e => { if (e.key === "Escape") onClose(); }}>
    <div className="flex items-center gap-1 border-b border-line p-2">
      {(["current", "history"] as const).map(key => <Button key={key} size="sm" variant={key === tab ? "secondary" : "ghost"}
        aria-pressed={key === tab} onClick={() => setTab(key)}>{key === "current" ? (en ? "Current roundtable" : "当前圆桌") :
          (en ? "History" : "历史会话")}</Button>)}
      <Button className="ml-auto" size="icon" variant="ghost" aria-label={en ? "Close panel" : "关闭侧栏"} onClick={onClose}><X size={16}/></Button>
    </div>
    <div hidden={tab !== "current"} className={tab === "current" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
      {current ? <Discussion key={current.id} session={current} locale={locale} starting={starting} onUpdate={onUpdate}/> :
        <p className="p-4 text-sm text-ink-muted">{en ? "No roundtable selected." : "当前没有圆桌讨论。"}</p>}
    </div>
    {tab === "history" && <div className="min-h-0 overflow-auto p-3">
        <input type="search" aria-label={en ? "Search conversations" : "搜索会话"} placeholder={en ? "Search conversations…" : "搜索会话…"}
          className="mb-2 w-full rounded-md border border-line bg-surface p-2 text-sm" value={query} onChange={e => setQuery(e.target.value)} />
        {filtered.map(s => {
          const group = isGroupSession(s);
          const Icon = group ? Users : MessageSquare;
          return <button key={s.id} type="button" onClick={() => onOpen(s)}
            className="flex w-full items-start gap-2 rounded-md px-2 py-2 text-left hover:bg-hover">
            <Icon size={15} className="mt-0.5 shrink-0 text-ink-muted" />
            <span className="min-w-0"><strong className="block truncate text-sm">{s.title || cleanMessageText(s.topic, true) || s.id}</strong>
              <small className="text-ink-muted">{group ? (en ? "Roundtable" : "圆桌讨论") : (en ? "Chat" : "单人对话")} · {sessionStatusLabel(s.status, locale)}</small></span>
          </button>;
        })}
        {!filtered.length && <p className="p-2 text-sm text-ink-muted">{en ? "No matching conversations." : "没有匹配的会话。"}</p>}
      </div>}
  </aside>;
}
