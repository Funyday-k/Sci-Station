import { requestJSON } from "@/bridge/api-client";
import { fetchPaperBody, fetchPaperDetail, fetchPapers, fetchProjectNotes, type ResearchPaper } from "@/bridge/research-api";

export interface LabSeat {
  seat: string;
  version?: number;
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
  phase?: string;
  target?: string;
  question_id?: string;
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
  title?: string;
  topic: string;
  project_id?: string;
  conversation_mode?: string;
  parent_session_id?: string;
  parent_round?: number;
  request_id?: string;
  roundtable_plan?: { question: string; method: string; expected_result: string; roles: string[] };
  project?: string;
  status: string;
  seats?: LabSeat[];
  created_at?: string;
  updated_at?: string;
}

export function isGroupSession(session: LabSessionSummary): boolean {
  return session.conversation_mode ? session.conversation_mode === "roundtable" : (session.seats?.length ?? 0) > 1;
}

export interface LabSession extends LabSessionSummary {
  rounds?: LabRound[];
  pending_questions?: Array<{ id: string; note: string; target?: string; created_at: string }>;
  continuous?: {
    status?: string;
    config?: { keep_discussing?: boolean };
    finish_requested?: boolean;
    last_result?: string;
    reason?: string;
    checkpoint?: { items?: Array<{ round: number; seat: string; text: string; quote: string }> };
  };
  events?: Array<{ type: string; seat: string; round?: number; detail?: string }>;
  materials?: LabMaterial[];
}

export interface RecordedSource {
  id: string;
  title: string;
  quote: string;
  href?: string;
  label: string;
}

export const ATTACHMENT_MARKER = "\n\nSci-Station · Selected sources v1\n";
export const PROGRESS_MARKER = "\n\nSci-Station · Roundtable evidence v1\n";
const CONTEXT_MARKERS = [
  PROGRESS_MARKER,
  ATTACHMENT_MARKER,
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
  // Notes containing only sources may have been trimmed by the meeting store.
  if (CONTEXT_MARKERS.some(mark => body.startsWith(mark.trimStart()))) return "";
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
  paused: ["Paused", "已暂停"], completed: ["Completed", "已完成"], active: ["Running", "进行中"],
  idle: ["Idle", "空闲"], ready: ["Ready", "就绪"], running: ["Running", "进行中"],
  pending: ["Pending", "等待中"], done: ["Completed", "已完成"], failed: ["Failed", "失败"],
  error: ["Error", "出错"], cancelled: ["Cancelled", "已取消"], canceled: ["Cancelled", "已取消"],
  partial: ["Partially completed", "部分完成"],
  skipped: ["Skipped", "已跳过"], closed: ["Closed", "已关闭"], stopped: ["Stopped", "已停止"],
  interrupted: ["Interrupted", "已中断"], blocked: ["Blocked", "受阻"],
};

export function sessionStatusLabel(status: string, locale: "en" | "zh-CN"): string {
  return statusLabels[status]?.[locale === "en" ? 0 : 1] ?? (locale === "en" ? "Unknown status" : "未知状态");
}

type SessionResponse = Omit<LabSession, "seats"> & {
  seats?: Array<string | LabSeat>;
  members?: Array<{ id: string; model?: string; label?: string; version?: number }>;
};

function normalizeSession(session: SessionResponse): LabSession {
  return {
    ...session,
    seats: (session.seats ?? []).map((seat) => {
      if (typeof seat !== "string") return seat;
      const member = session.members?.find((item) => item.id === seat);
      return { seat, model: member?.model, label: member?.label, version: member?.version };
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
  conversationGeneration?: number;
}): Promise<LabSession> {
  const scope = input.projectId
    ? { projectId: input.projectId, conversationGeneration: input.conversationGeneration }
    : { scope: "global" };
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

export function changeChatModel(id: string, seat: LabSeat, model: string) {
  return requestSession("/api/studio/sessions/" + encodeURIComponent(id) + "/members", {
    body: { seat_id: seat.seat, model, effort: "auto", expected_version: seat.version || 0 },
  });
}

export function runLabRound(
  sessionId: string,
  expectedRound: number,
  note?: string,
  continuous?: { max_rounds: number },
  materialIds?: string[],
  expectedModel?: string
): Promise<LabSession> {
  return requestSession(`/api/studio/sessions/${encodeURIComponent(sessionId)}/run`, {
    method: "POST",
    body: { expected_round: expectedRound, note, continuous, material_ids: materialIds, expected_model: expectedModel },
  });
}

export function cancelLabSession(sessionId: string): Promise<LabSession> {
  return requestSession(`/api/studio/sessions/${encodeURIComponent(sessionId)}/cancel`, {
    method: "POST",
    body: {},
  });
}

export interface ChatAttachment {
  projectId: string;
  kind: "paper" | "note" | "file";
  id: string;
  title: string;
}

export function attachmentKey(item: ChatAttachment): string {
  return JSON.stringify([item.projectId, item.kind, item.id]);
}

export async function listChatAttachments(projectId: string, kind: ChatAttachment["kind"]): Promise<ChatAttachment[]> {
  if (kind === "paper") {
    const papers = await fetchPapers(projectId);
    return papers.map(p => ({ projectId, kind, id: p.id, title: p.title || p.id }));
  }
  if (kind === "note") {
    const notes = await fetchProjectNotes(projectId);
    return notes.map(n => ({ projectId, kind, id: n.id, title: n.title }));
  }
  const paths = await requestJSON<string[] | null>(`/api/research/projects/${encodeURIComponent(projectId)}/files`);
  return (paths ?? []).map(path => ({ projectId, kind, id: path, title: path }));
}

export async function prepareChatAttachment(item: ChatAttachment, chatProject: string) {
  const project = encodeURIComponent(item.projectId);
  if (item.kind === "file") {
    const file = await requestJSON<{ text: string }>(
      `/api/research/projects/${project}/files?path=${encodeURIComponent(item.id)}`
    );
    return { context: `${item.title} [${item.projectId}]\n${file.text.slice(0, 4000)}`, materialId: "" };
  }
  let kind: string = item.kind;
  if (item.kind === "paper") {
    const paper = await fetchPaperDetail(item.id);
    if (!item.projectId) {
      // The project citation API cannot issue a global material ID. Only attach
      // the explicitly selected paper, never infer a project from its memberships.
      const body = paper.markdown_source?.available ? await fetchPaperBody(item.id) : null;
      const text = body?.markdown || body?.text || body?.content;
      return { context: [paper.title || item.title, paper.doi, paper.abstract, text?.slice(0, 4000)].filter(Boolean).join("\n"), materialId: "" };
    }
    if (!paper.project_ids?.includes(item.projectId)) throw new Error("Paper is no longer in the selected project");
    if (paper.markdown_source?.available) kind = "paper-markdown";
    else if (!paper.has_pdf) {
      return { context: [`${paper.title || item.title} [${item.projectId}]`, paper.doi, paper.abstract].filter(Boolean).join("\n"), materialId: "" };
    }
  }
  const location = { kind, id: item.id, page: kind === "paper" ? 1 : undefined };
  const preview = await requestJSON<{ text: string; hash: string; offset?: number }>(
    "/api/research/lab/sources/preview", { body: { projectId: item.projectId, location } }
  );
  const quote = Array.from(preview.text).slice(0, 1000).join("");
  // Citation material IDs are bound to their owning project. A source explicitly
  // selected in another project is shared as a labelled quotation in the message.
  if (item.projectId !== chatProject) {
    return { context: `${item.title} [${item.projectId}]\n${quote}`, materialId: "" };
  }
  const [material] = await requestJSON<LabMaterial[]>("/api/research/lab/sources/prepare", {
    body: { projectId: item.projectId, citations: [{ ...location, offset: preview.offset, hash: preview.hash, quote }] },
  });
  if (!material?.id) throw new Error("Missing prepared material");
  return { context: "", materialId: material.id };
}

export interface DiscoveryCandidate {
  title: string;
  authors?: string[];
  abstract?: string;
  arxiv?: string;
  doi?: string;
  url?: string;
  year?: number;
  paper_id?: string;
}

export interface DiscoveryResult {
  id?: string;
  query?: string;
  categories?: string[];
  defaults?: { categories?: string[] };
  items?: DiscoveryCandidate[];
}

export function discoverPapers(projectId: string, search?: { query: string; categories: string[] }, signal?: AbortSignal) {
  const scope = projectId ? `?project=${encodeURIComponent(projectId)}` : "";
  return requestJSON<DiscoveryResult>(`/api/research/tools/discover${scope}`, {
    signal, body: search && { ...search, source: "arxiv", cross_list: true, trigger: "lab" },
  });
}

export async function importDiscoveryPaper(paper: DiscoveryCandidate, projectId: string) {
  const { title, authors, abstract, arxiv, doi, url, year } = paper;
  return requestJSON<ResearchPaper>("/api/research/papers", {
    body: { title, authors, abstract, arxiv, doi, url, year, project_ids: projectId ? [projectId] : [],
      skip_metadata_lookup: true, fetch_pdf: !!arxiv, allow_link_only: true },
  });
}
