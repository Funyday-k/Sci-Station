import { requestJSON } from "@/bridge/api-client";

export interface LabSeat {
  seat: string;
  model?: string;
  label?: string;
}

export interface LabTurn {
  seat: string;
  model?: string;
  model_label?: string;
  status: string;
  text?: string;
  error?: string;
  started_at?: string;
  finished_at?: string;
  thinking?: string;
  activity?: Array<{ summary?: string; title?: string; tool?: string }>;
}

export interface LabRound {
  number: number;
  note?: string;
  created_at?: string;
  turns?: LabTurn[];
}

export interface LabMaterial {
  id: string;
  name?: string;
  excerpt?: string;
  added_round?: number;
}

export interface LabSessionSummary {
  id: string;
  topic: string;
  project_id?: string;
  project?: string;
  status: string;
  seats?: LabSeat[];
  created_at?: string;
  updated_at?: string;
}

export interface LabSession extends LabSessionSummary {
  rounds?: LabRound[];
  materials?: LabMaterial[];
}

export interface RecordedSource {
  id: string;
  title: string;
  quote: string;
  href?: string;
  label: string;
}

const CONTEXT_MARKERS = [
  "\n\n用户选用的项目技能 · ",
  "\n\n项目图谱资料（供核对）",
  "\n\n外部资源摘录（供核对）",
];

export function cleanMessageText(value: string | undefined, initial = false): string {
  const message = value || "";
  const header = initial && message.startsWith("科研工作流 · ");
  const marker = "\n\n研究问题\n";
  const first = header ? message.indexOf(marker) : -1;
  const body = first >= 0 ? message.slice(first + marker.length) : message;
  const ends = CONTEXT_MARKERS.map((mark) => body.indexOf(mark)).filter((i) => i >= 0);
  return (ends.length ? body.slice(0, Math.min(...ends)) : body).trim();
}

export function parseRecordedSources(
  materials: readonly LabMaterial[] | undefined,
  projectId: string | undefined,
  locale: "zh-CN" | "en"
): RecordedSource[] {
  if (!materials?.length) return [];
  const results: RecordedSource[] = [];
  materials.forEach((material, index) => {
    const excerpt = material.excerpt || "";
    const split = excerpt.indexOf("\n\n");
    const headerEnd = excerpt.indexOf("\n");
    if (
      (!excerpt.startsWith("Sci-Station · 论文原文摘录 v1\n") &&
        !excerpt.startsWith("Sci-Station · 项目原文摘录 v1\n")) ||
      split < 0
    ) {
      return;
    }
    try {
      const ref = JSON.parse(excerpt.slice(headerEnd + 1, split)) as {
        projectId?: string;
        title?: string;
        paperId?: string;
        page?: number;
        fingerprint?: string;
      };
      if (projectId && ref.projectId && ref.projectId !== projectId) return;
      const id = `S${index + 1}`;
      const title = ref.title || material.name || id;
      const quote = excerpt.slice(split + 2).trim();
      let href: string | undefined;
      let label = locale === "en" ? "Source" : "原文";
      if (ref.paperId && Number.isInteger(ref.page)) {
        const query = new URLSearchParams({
          paper: ref.paperId,
          page: String(ref.page),
          quote,
        });
        if (ref.projectId) query.set("project", ref.projectId);
        if (ref.fingerprint) query.set("fingerprint", ref.fingerprint);
        href = `/reader?${query.toString()}`;
        label = locale === "en" ? `PDF p. ${ref.page}` : `PDF 第 ${ref.page} 页`;
      }
      results.push({ id, title, quote, href, label });
    } catch {
      // Skip malformed excerpt metadata.
    }
  });
  return results;
}

const statusLabels: Record<string, [string, string]> = {
  idle: ["Idle", "空闲"], ready: ["Ready", "就绪"], running: ["Running", "进行中"],
  pending: ["Pending", "等待中"], done: ["Completed", "已完成"], failed: ["Failed", "失败"],
  error: ["Error", "出错"], cancelled: ["Cancelled", "已取消"], canceled: ["Cancelled", "已取消"],
  skipped: ["Skipped", "已跳过"], closed: ["Closed", "已关闭"], stopped: ["Stopped", "已停止"],
  interrupted: ["Interrupted", "已中断"], blocked: ["Blocked", "受阻"],
};

export function sessionStatusLabel(status: string, locale: "en" | "zh-CN"): string {
  return statusLabels[status]?.[locale === "en" ? 0 : 1] ?? (locale === "en" ? "Unknown status" : "未知状态");
}

type SessionResponse = Omit<LabSession, "seats"> & {
  seats?: Array<string | LabSeat>;
  members?: Array<{ id: string; model?: string; label?: string }>;
};

function normalizeSession(session: SessionResponse): LabSession {
  return {
    ...session,
    seats: (session.seats ?? []).map((seat) => {
      if (typeof seat !== "string") return seat;
      const member = session.members?.find((item) => item.id === seat);
      return { seat, model: member?.model, label: member?.label };
    }),
  };
}

export async function fetchConversationHistory(): Promise<LabSessionSummary[]> {
  const response = await requestJSON<{ sessions?: SessionResponse[] } | SessionResponse[]>("/api/studio/sessions");
  return (Array.isArray(response) ? response : response.sessions ?? []).map(normalizeSession);
}

export function requestSession(url: string, options?: Parameters<typeof requestJSON>[1]): Promise<LabSession> {
  return requestJSON<SessionResponse>(url, options).then(normalizeSession);
}

export function fetchLabSession(id: string): Promise<LabSession> {
  return requestSession(`/api/studio/sessions/${encodeURIComponent(id)}`);
}

export function createLabSession(input: {
  topic: string;
  model: string;
  projectId?: string;
}): Promise<LabSession> {
  const scope = input.projectId ? { projectId: input.projectId } : { scope: "global" };
  return requestSession("/api/studio/sessions", {
    method: "POST",
    body: {
      ...scope,
      topic: input.topic,
      members: [{ model: input.model }],
      preset: "work",
      material_ids: [],
      conversation_mode: "single",
      start_agenda_draft: false,
    },
  });
}

export function runLabRound(
  sessionId: string,
  expectedRound: number,
  note?: string,
  continuous?: { max_rounds: number }
): Promise<LabSession> {
  return requestSession(`/api/studio/sessions/${encodeURIComponent(sessionId)}/run`, {
    method: "POST",
    body: { expected_round: expectedRound, note, continuous },
  });
}

export function cancelLabSession(sessionId: string): Promise<unknown> {
  return requestJSON(`/api/studio/sessions/${encodeURIComponent(sessionId)}/cancel`, {
    method: "POST",
    body: {},
  });
}
