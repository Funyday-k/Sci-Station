import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Pause, Play, RotateCw, SlidersHorizontal, Square, X } from "lucide-react";
import { cancelLabSession, cleanMessageText, runLabRound, sessionStatusLabel, type LabSession } from "@/bridge/lab-api";
import { controlRoundtable, questionRoundtable, startRoundtable } from "@/bridge/roundtable-api";
import { ariaShortcut, handleComposerKey, shortcutLabel, useShortcuts } from "@/bridge/shortcuts";
import type { ModelOption } from "@/components/ai/FloatingComposer";
import { ModelLogo } from "@/components/ai/ModelLogo";
import { ReasoningDisclosure } from "@/components/ai/ReasoningDisclosure";
import { RoundtableIcon } from "@/components/ai/RoundtableIcon";
import { ScientificMarkdown } from "@/components/ai/ScientificMarkdown";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";

export type RoundtableDraftMeta = {
  target: string;
  request?: { note: string; target: string; request_id: string };
};

interface PanelProps {
  current: LabSession;
  onClose: () => void;
  onUpdate: (session: LabSession) => void;
  locale: "zh-CN" | "en";
  draft: string;
  onDraft: (value: string) => void;
  metadata?: RoundtableDraftMeta;
  onMetadata?: (next: RoundtableDraftMeta) => void;
  focusTurn?: string;
  models: ModelOption[];
  starting?: boolean;
}

// Absence means the reader was following new messages at the bottom.
const readingPositions = new Map<string, number>();

function useTranscript(current: LabSession, focusTurn?: string) {
  const viewport = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<string>(undefined);
  const { id, rounds } = current;

  useLayoutEffect(() => {
    const panel = viewport.current!;
    function remember() {
      if (!panel.clientHeight) return;
      if (panel.scrollHeight - panel.scrollTop - panel.clientHeight < 48) readingPositions.delete(id);
      else readingPositions.set(id, panel.scrollTop);
    }
    panel.addEventListener("scroll", remember);
    return () => {
      remember();
      panel.removeEventListener("scroll", remember);
    };
  }, [id]);

  useEffect(() => {
    const panel = viewport.current!;
    const turn = focusTurn && document.getElementById(focusTurn);
    if (turn && panel.contains(turn) && previousFocus.current !== focusTurn) {
      previousFocus.current = focusTurn;
      turn.focus({ preventScroll: true });
      turn.scrollIntoView({ block: "center" });
      return;
    }
    if (!focusTurn) previousFocus.current = undefined;
    panel.scrollTop = readingPositions.get(id) ?? panel.scrollHeight;
  }, [id, rounds, focusTurn]);
  return viewport;
}

export function RoundtableRightPanel(props: PanelProps) {
  return <Discussion key={props.current.id} {...props} />;
}

function Discussion({ current, onClose, onUpdate, locale, draft, onDraft, metadata, onMetadata,
  models, focusTurn, starting }: PanelProps) {
  const en = locale === "en";
  const shortcuts = useShortcuts();
  const viewport = useTranscript(current, focusTurn);
  const [localMeta, setLocalMeta] = useState<RoundtableDraftMeta>({ target: "" });
  const { target, request } = metadata ?? localMeta;
  const saveMeta = onMetadata ?? setLocalMeta;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<"plan" | "finish" | null>(null);
  const latestDraft = useRef<{ draft: string; target: string }>(undefined);
  useLayoutEffect(() => {
    latestDraft.current = { draft, target };
    return () => { latestDraft.current = undefined; };
  }, [draft, target]);

  const { id, continuous, roundtable_plan: plan } = current;
  const rounds = current.rounds ?? [];
  const pending = current.pending_questions ?? [];
  const linked = !!current.parent_session_id;
  const paused = linked && continuous?.status === "paused";
  const completed = linked && continuous?.status === "completed";
  const finishing = linked && continuous?.finish_requested && !completed && !paused;
  const pauseReason = paused && continuous?.reason ? ({
    token_budget_reached: en ? "Token budget reached" : "已达到用量上限",
    token_budget_unmeasurable: en ? "Token usage unavailable" : "暂时无法计算用量",
    "已达到本次轮数上限。": en ? "Discussion limit reached. Resume to continue." : "已达到本次讨论上限，可继续讨论。",
    "连续两轮没有可核实的新进展。": en ? "No verifiable progress" : "未取得可核实的新进展",
    "持续推进已暂停。": "",
    "应用退出，持续推进已暂停。已保存的工作不会重放。": en ? "App closed. Saved work will not be repeated." : "应用已退出，已保存的讨论不会重复执行。",
  } as Record<string, string>)[continuous.reason] ?? (en ? "Review the discussion before resuming." : "请检查讨论记录后继续。") : "";
  const running = current.status === "running";
  const canControl = linked && !finishing && (continuous?.status === "active" || paused);
  const retry = linked && !rounds.length && !starting && !running && continuous?.status === "configured";
  const validRecipient = !target || current.seats?.some(seat => seat.seat === target);
  const canSend = !busy && !starting && (linked ? canControl && validRecipient : !running) && !!draft.trim();
  const title = current.title || plan?.question || cleanMessageText(current.topic, true);
  const planTitle = en ? "Roundtable plan" : "圆桌方案";
  function stage(number: number, phase?: string) {
    if (!linked) return en ? `Round ${number}` : `第 ${number} 轮`;
    if (phase === "synthesis") return en ? "Synthesis" : "综合判断";
    if (phase === "challenge") return en ? "Cross-check" : "交叉核查";
    return number === 1 ? (en ? "Initial views" : "初步观点") : (en ? "Discussion" : "深入讨论");
  }
  const status = starting ? (en ? "Starting…" : "正在启动…")
    : completed ? (en ? "Completed" : "已完成")
    : finishing ? (en ? "Summarizing…" : "正在汇总…")
    : paused ? (en ? "Paused" : "已暂停")
    : sessionStatusLabel(current.status, locale);

  const seats = (current.seats ?? []).map((seat, index) => {
    const option = models.find(m => m.id === seat.model);
    const name = option?.label || seat.model || seat.label || seat.seat;
    const role = plan?.roles?.[index] || (seat.label !== name ? seat.label : undefined);
    return { ...seat, index, name, role, option };
  });
  function recipient(key?: string) {
    if (!key) return en ? "Everyone" : "全体成员";
    const seat = seats.find(s => s.seat === key);
    if (!seat) return key;
    return seats.some(s => s !== seat && s.name === seat.name) ? `${seat.name} · ${seat.index + 1}` : seat.name;
  }

  async function act(run: () => Promise<LabSession>, success?: () => void) {
    if (busy || starting) return;
    setBusy(true);
    setError("");
    try {
      const updated = await run();
      onUpdate(updated);
      success?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function send() {
    if (!canSend) return;
    const note = draft.trim();
    const clear = () => {
      const latest = latestDraft.current;
      if (!latest) return;
      if (linked) saveMeta({ target: latest.target });
      if (latest.draft === draft && latest.target === target) onDraft("");
    };
    if (!linked) return void act(() => runLabRound(id, rounds.length, note), clear);
    // Persist the exact submission before sending. Reopening the pane after a
    // lost response must retry the original request, including its recipient.
    const input = request?.note === note && request.target === target
      ? request : { note, target, request_id: crypto.randomUUID() };
    if (input !== request) saveMeta({ target, request: input });
    void act(() => questionRoundtable(id, input), clear);
  }

  function control(action: "pause" | "resume" | "finish") {
    setDialog(null);
    void act(() => controlRoundtable(id, action, rounds.length));
  }

  const selected = seats.find(s => s.seat === target);
  return <aside aria-label={en ? "Roundtable" : "圆桌"}
    className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas text-ink"
    onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && !dialog) onClose();
    }}>
    <header className="flex items-center gap-2 border-b border-line px-4 py-2">
      <RoundtableIcon size={19} />
      <h2 title={title} className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-strong">{title}</h2>
      {plan && <Button size="icon" variant="ghost" aria-label={en ? "View roundtable plan" : "查看圆桌方案"}
        title={planTitle} onClick={() => setDialog("plan")}>
        <SlidersHorizontal size={16} />
      </Button>}
      <Button size="icon" variant="ghost" aria-label={en ? "Close panel" : "收起圆桌"} onClick={onClose}>
        <X size={16} />
      </Button>
    </header>

    <div ref={viewport} className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-3">
      <ul aria-label={en ? "Roundtable members" : "圆桌成员"} className="flex flex-wrap gap-2">
        {seats.map(seat => <li key={seat.seat} title={seat.role}
          className="flex min-w-0 items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-1 text-xs">
          <ModelLogo model={seat.model || seat.seat} label={seat.name} source={seat.option?.source} provider={seat.option?.provider} />
          <span className="truncate">{recipient(seat.seat)}</span>
          {seat.role && <span className="max-w-32 truncate text-ink-muted">{seat.role}</span>}
        </li>)}
      </ul>
      {retry && <Button size="sm" disabled={busy} onClick={() => void act(() => startRoundtable(current))}>
        <RotateCw size={14} />{en ? "Retry start" : "重新启动圆桌"}
      </Button>}

      {rounds.map(round => <section key={round.number} className="min-w-0 space-y-4">
        <h3 className="flex items-center gap-3 text-xs text-ink-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
          {stage(round.number, round.phase)}
        </h3>
        {round.note && (round.question_id || (!linked && round.number > 1)) &&
          <div className="space-y-1 rounded-lg bg-subtle p-3 text-sm">
            <div className="text-xs text-ink-muted">{en ? "Your question" : "你的追问"} · {recipient(round.target)}</div>
            <p className="whitespace-pre-wrap break-words">{round.note}</p>
          </div>}
        {round.turns?.map(turn => {
          const seat = seats.find(s => s.seat === turn.seat);
          const model = turn.model || seat?.model || turn.seat;
          const name = turn.model_label || seat?.name || model;
          const activity = (current.events || []).filter(e => e.round === round.number && e.seat === turn.seat &&
            !e.type.startsWith("question_") && !["seat_started", "seat_done"].includes(e.type)).map(e => e.detail);
          const details = [turn.thinking, ...activity, ...(turn.activity || []).map(a => a.summary || a.title || a.tool)]
            .filter((item): item is string => !!item);
          return <article key={turn.seat} id={`turn-${id}-${round.number}-${turn.seat}`} tabIndex={-1}
            className="min-w-0 space-y-2 rounded-md break-words focus:ring-2 focus:ring-accent">
            <div className="flex items-center gap-2 text-sm font-semibold text-ink-strong">
              <ModelLogo model={model} label={name} source={seat?.option?.source} provider={seat?.option?.provider} size={18} />
              <span className="truncate">{!linked && seat ? `${en ? "Seat" : "席位"} ${seat.index + 1} · ${name}` : name}</span>
              {turn.status !== "done" && <Badge variant="neutral">{sessionStatusLabel(turn.status, locale)}</Badge>}
            </div>
            <ReasoningDisclosure summary={en ? "Reasoning & tool steps" : "思考与检索过程"} details={details} />
            {turn.text && <ScientificMarkdown content={turn.text} />}
            {turn.error && <p className="text-sm text-danger">{turn.error}</p>}
          </article>;
        })}
      </section>)}
    </div>

    <div className="space-y-2 px-3 pb-3">
      <div className="flex flex-wrap items-center gap-1 border-t border-line pt-2">
        <span role="status" className="mr-auto text-xs text-ink-muted">{status}{pauseReason && " · " + pauseReason}</span>
        {canControl && <>
          <Button size="sm" variant="ghost" disabled={busy || starting} onClick={() => control(paused ? "resume" : "pause")}>
            {paused ? <Play size={14} /> : <Pause size={14} />}
            {paused ? (en ? "Resume" : "继续讨论") : (en ? "Pause" : "暂停讨论")}
          </Button>
          <Button size="sm" disabled={busy || starting || !!pending.length} onClick={() => setDialog("finish")}>
            {en ? "Finish and summarize" : "结束并汇总"}
          </Button>
        </>}
      </div>
      {!!pending.length && <div className="max-h-32 overflow-y-auto text-xs text-ink-muted">
        {pending.map(question => <div key={question.id} className="flex items-center gap-1">
          <span className="min-w-0 flex-1 truncate" title={question.note}>
            {paused ? (en ? "On resume" : "恢复后送达") : (en ? "Queued" : "待送达")} · {recipient(question.target)} · {question.note}
          </span>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act(
            () => questionRoundtable(id, { withdraw_id: question.id }), () => {
              const latest = latestDraft.current;
              if (!latest) return;
              const alreadyDrafted = request?.request_id === question.id && latest.draft.trim() === question.note;
              saveMeta({ target: latest.draft ? latest.target : question.target || "" });
              if (!alreadyDrafted) onDraft([latest.draft, question.note].filter(Boolean).join("\n"));
            })}>{en ? "Withdraw" : "撤回"}</Button>
        </div>)}
        <p>{en ? "Wait for delivery or withdraw pending questions before finishing." : "请等待问题送达或先撤回，再结束讨论。"}</p>
      </div>}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      {!completed && !finishing && <form className="space-y-2 rounded-2xl border border-line bg-elevated p-2.5"
        onSubmit={event => { event.preventDefault(); send(); }}>
        <textarea id="roundtable-follow-up" rows={2} className="block w-full resize-none rounded-md bg-transparent text-sm text-ink-strong"
          aria-label={en ? "Roundtable follow-up" : "圆桌追问"} placeholder={en ? "Ask the roundtable…" : "向圆桌提问…"}
          value={draft} onChange={event => onDraft(event.target.value)}
          onKeyDown={event => handleComposerKey(event, shortcuts, send, onDraft)} />
        <div className="flex items-center justify-end gap-2">
          {linked && <label className="mr-auto flex min-w-0 items-center gap-1.5 rounded-md bg-subtle px-2 text-xs">
            {selected && <ModelLogo model={selected.model || selected.seat} label={selected.name} size={14}
              source={selected.option?.source} provider={selected.option?.provider} />}
            <select aria-label={en ? "Send to" : "发给谁"} value={target}
              onChange={event => saveMeta({ target: event.target.value, request })}
              className="h-7 min-w-0 max-w-40 truncate rounded-md bg-subtle text-ink">
              <option value="">{recipient()}</option>
              {!validRecipient && <option value={target} disabled>{en ? "Member unavailable" : "该成员已不可用"}</option>}
              {seats.map(seat => <option key={seat.seat} value={seat.seat}>{recipient(seat.seat)}</option>)}
            </select>
          </label>}
          {!linked && running ? <Button size="sm" disabled={busy} onClick={() => void act(() => cancelLabSession(id))}>
            <Square size={13} />{en ? "Stop" : "停止"}
          </Button> : <Button type="submit" variant="primary" size="icon" disabled={!canSend}
            aria-label={en ? "Send follow-up" : "提交圆桌问题"} aria-keyshortcuts={ariaShortcut(shortcuts.send)}
            title={shortcutLabel(shortcuts.send)}><ArrowUp size={16} /></Button>}
        </div>
      </form>}
    </div>
    {dialog === "plan" && plan && <Dialog open onOpenChange={open => { if (!open) setDialog(null); }}>
      <DialogContent title={planTitle} closeLabel={en ? "Close" : "关闭"}
        footer={<Button className="ml-auto" onClick={() => setDialog(null)}>{en ? "Done" : "完成"}</Button>}>
        <dl className="space-y-4 break-words text-sm leading-relaxed">
          {[
            [en ? "Discussion question" : "讨论问题", plan.question],
            [en ? "Discussion method" : "讨论方法", plan.method],
            [en ? "Expected result" : "预期结果", plan.expected_result],
          ].map(([title, text]) => <div key={title}>
            <dt className="font-semibold text-ink-strong">{title}</dt>
            <dd className="whitespace-pre-wrap text-ink">{text}</dd>
          </div>)}
          {seats.map(seat => <div key={seat.seat}>
            <dt className="flex items-center gap-1.5 font-semibold text-ink-strong">
              <ModelLogo model={seat.model || seat.seat} label={seat.name} source={seat.option?.source} provider={seat.option?.provider} />
              {recipient(seat.seat)}
            </dt>
            {seat.role && <dd className="text-ink-muted">{seat.role}</dd>}
          </div>)}
          {!!current.materials?.length && <div>
            <dt className="font-semibold text-ink-strong">{en ? "Discussion materials" : "讨论材料"}</dt>
            {current.materials.map(item => <dd key={item.id}>{item.name === "roundtable-context.txt" ?
              (en ? "Shared context" : "共享背景") : item.name || item.id}</dd>)}
          </div>}
          <div>
            <dt className="font-semibold text-ink-strong">{en ? "Discussion mode" : "讨论方式"}</dt>
            <dd>{continuous?.config?.keep_discussing ? (en ? "Keep discussing" : "持续讨论") :
              (en ? "Summarize when ready" : "充分讨论后自动汇总")}</dd>
          </div>
        </dl>
      </DialogContent>
    </Dialog>}
    {dialog === "finish" && canControl && <Dialog open onOpenChange={open => { if (!open) setDialog(null); }}>
      <DialogContent title={en ? "Finish this roundtable?" : "结束并汇总？"} closeLabel={en ? "Close" : "关闭"}
        footer={<>
          <Button variant="ghost" onClick={() => setDialog(null)}>{en ? "Cancel" : "取消"}</Button>
          <Button variant="primary" disabled={!!pending.length || busy} onClick={() => control("finish")}>
            {en ? "Finish and summarize" : "结束并汇总"}
          </Button>
        </>}>
        <p className="text-sm">{en ? "The discussion will end and its summary will return to the original chat." :
          "讨论将结束，摘要会带回原对话。"}</p>
      </DialogContent>
    </Dialog>}
  </aside>;
}
