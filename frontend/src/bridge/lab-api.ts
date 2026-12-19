import { requestJSON } from "@/bridge/api-client";
import { citekeyMode } from "@/bridge/paper-citations";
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
  material_ids?: string[];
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
  mime?: string;
  read_status?: string;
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

function isRecordedSource(excerpt: string) {
  return excerpt.startsWith("Sci-Station · 论文原文摘录 v1\n") ||
    excerpt.startsWith("Sci-Station · 项目原文摘录 v1\n");
}

// Project excerpts already have links in CitationPanel. Only identify files
// on the message they accompanied, without rendering their contents or paths.
export function roundFileNames(round: LabRound | undefined, materials?: LabMaterial[]): string[] {
  if (!round || !materials?.length) return [];
  const ids = round.material_ids && new Set(round.material_ids);
  return materials.flatMap(item => {
    if (!(ids ? ids.has(item.id) : item.added_round === round.number) ||
        isRecordedSource(item.excerpt || "")) return [];
    const name = item.name?.split(/[\\/]/).at(-1)?.trim();
    return name ? [name] : [];
  });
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
    if (!isRecordedSource(excerpt) || split < 0) {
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

export function fetchLabSession(id: string, signal?: AbortSignal): Promise<LabSession> {
  return requestSession(`/api/studio/sessions/${encodeURIComponent(id)}`, { signal });
}

export function createLabSession(input: {
  topic: string;
  model: string;
  projectId?: string;
  conversationGeneration?: number;
}, signal?: AbortSignal): Promise<LabSession> {
  const scope = input.projectId
    ? { projectId: input.projectId, conversationGeneration: input.conversationGeneration }
    : { scope: "global" };
  return requestSession("/api/studio/sessions", {
    method: "POST",
    signal,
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
  expectedModel?: string,
  requestId?: string
): Promise<LabSession> {
  return requestSession(`/api/studio/sessions/${encodeURIComponent(sessionId)}/run`, {
    method: "POST",
    body: { expected_round: expectedRound, note, continuous, material_ids: materialIds, expected_model: expectedModel, request_id: requestId },
  });
}

export function cancelLabSession(sessionId: string, round?: number, requestId?: string): Promise<LabSession> {
  return requestSession(`/api/studio/sessions/${encodeURIComponent(sessionId)}/cancel`, {
    method: "POST",
    body: { expected_round: round, request_id: requestId },
    keepalive: !!requestId,
  });
}

export interface ChatAttachment {
  projectId: string;
  kind: "paper" | "note" | "file" | "material";
  id: string;
  title: string;
  meta?: string;
}

// Keep the draft within the meeting engine's upload and per-request limits.
export const MAX_MATERIAL_BYTES = 12 * 1024 * 1024;
export const MAX_ATTACHMENTS = 12;

// File metadata can collide across directories. Keep distinct user selections
// separate without reading any file bytes before Send.
const fileKeys = new WeakMap<File, string>();
export function fileKey(file: File) {
  const key = fileKeys.get(file) ?? crypto.randomUUID();
  fileKeys.set(file, key);
  return key;
}

export async function uploadLabMaterial(file: File, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const body = new FormData();
  body.append("file", file);
  const material = await requestJSON<LabMaterial>("/api/studio/materials", { body, signal });
  if (!material?.id) throw new Error("Missing uploaded material");
  return material;
}

// Use the desktop's existing scope check even for metadata-only papers.
// Those come from the shared library and do not require a source preview.
export async function checkAttachmentScopes(projectId: string, sessionId: string, items: ChatAttachment[], signal: AbortSignal) {
  const projects = new Set([projectId, ...items.map(item => item.projectId)]);
  for (const id of projects) {
    if (!id && !sessionId) continue;
    signal.throwIfAborted();
    await requestJSON("/api/studio/materials/transfer-check", {
      body: { projectId: id, sessionId: id === projectId ? sessionId : "", materialIds: [] }, signal,
    });
  }
}

export function attachmentKey(item: ChatAttachment): string {
  return JSON.stringify([item.projectId, item.kind, item.id]);
}

function safeId(id: string) {
  return !!id && id !== "." && id !== ".." && !/[\\/\0\r\n]/.test(id);
}

function projectPath(path: string) {
  return !/^[A-Za-z]:/.test(path) && path.split("/").every(part => safeId(part) && !part.startsWith("."));
}

export async function listChatAttachments(projectId: string, kind: ChatAttachment["kind"], signal?: AbortSignal): Promise<ChatAttachment[]> {
  if ((!projectId && kind !== "paper") || (projectId && !safeId(projectId))) throw new Error("Invalid project");
  if (kind === "paper") {
    const papers = await fetchPapers(projectId, signal);
    return papers.filter(p => safeId(p.id) && (!projectId || !p.project_ids || p.project_ids.includes(projectId)))
      .map(p => ({ projectId, kind, id: p.id, title: p.title || p.id,
        meta: [p.venue, p.year, p.markdown_source?.available ? "Markdown" : p.has_pdf ? "PDF" : p.doi].filter(Boolean).join(" · ") || undefined }));
  }
  if (kind === "note") {
    const notes = await fetchProjectNotes(projectId, signal);
    return notes.filter(n => safeId(n.id) && (!n.projectId || n.projectId === projectId))
      .map(n => ({ projectId, kind, id: n.id, title: n.title || n.id, meta: n.updatedAt?.slice(0, 10) }));
  }
  const base = `/api/research/projects/${encodeURIComponent(projectId)}`;
  if (kind === "material") {
    type Document = { id: string; name: string; projectId: string; mediaType: string; size: number };
    const docs = await requestJSON<Document[] | null>(base + "/materials", { signal });
    // WorkflowSource only accepts project uploads with bounded UTF-8 text.
    return (docs ?? []).filter(m => safeId(m.id) && m.projectId === projectId &&
      m.mediaType?.startsWith("text/plain") && m.size <= 4 * 1024 * 1024)
      .map(m => ({ projectId, kind, id: m.id, title: m.name, meta: Math.ceil(m.size / 1024) + " KiB" }));
  }
  const paths = await requestJSON<string[] | null>(base + "/files", { signal });
  return (paths ?? []).filter(projectPath).map(path => ({ projectId, kind, id: path, title: path }));
}

export async function prepareChatAttachment(item: ChatAttachment, chatProject: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if ((!item.projectId && item.kind !== "paper") || (item.projectId && !safeId(item.projectId)) ||
      !(item.kind === "file" ? projectPath(item.id) : safeId(item.id))) throw new Error("Invalid source");
  const project = encodeURIComponent(item.projectId);
  if (item.kind === "file") {
    const file = await requestJSON<{ path?: string; text: string }>(
      `/api/research/projects/${project}/files?path=${encodeURIComponent(item.id)}`, { signal }
    );
    if ((file.path && file.path !== item.id) || !file.text?.trim()) throw new Error("Project document unavailable");
    return { context: `${item.title} [${item.projectId}]\n${Array.from(file.text).slice(0, 4000).join("")}`, materialId: "" };
  }
  let kind: string = item.kind;
  if (item.kind === "paper") {
    const paper = await fetchPaperDetail(item.id, signal);
    signal?.throwIfAborted();
    if (paper.id !== item.id) throw new Error("Paper ID mismatch");
    if (!item.projectId) {
      // The project citation API cannot issue a global material ID. Only attach
      // the explicitly selected paper, never infer a project from its memberships.
      const body = paper.markdown_source?.available ? await fetchPaperBody(item.id, signal) : null;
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
  const preview = await requestJSON<{ id?: string; kind?: string; text: string; hash: string; offset?: number }>(
    "/api/research/lab/sources/preview", { body: { projectId: item.projectId, location }, signal }
  );
  signal?.throwIfAborted();
  if (!preview.hash || !preview.text?.trim() || (preview.id && preview.id !== item.id) ||
      (preview.kind && preview.kind !== kind)) throw new Error("Source unavailable");
  const quote = Array.from(preview.text).slice(0, 1000).join("");
  // Citation material IDs are bound to their owning project. A source explicitly
  // selected in another project is shared as a labelled quotation in the message.
  if (item.projectId !== chatProject) {
    return { context: `${item.title} [${item.projectId}]\n${quote}`, materialId: "" };
  }
  const [material] = await requestJSON<LabMaterial[]>("/api/research/lab/sources/prepare", {
    body: { projectId: item.projectId, citations: [{ ...location, offset: preview.offset, hash: preview.hash, quote }] }, signal,
  });
  if (!material?.id) throw new Error("Missing prepared material");
  return { context: "", materialId: material.id };
}

export interface DiscoveryCandidate {
  published_date?: string;
  source_updated_date?: string;
  item_type?: string;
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
  const { title, authors, abstract, arxiv, doi, url, year, published_date, source_updated_date, item_type } = paper;
  return requestJSON<ResearchPaper & { citekey_fallback?: boolean }>("/api/research/papers", {
    body: { title, authors, abstract, arxiv, doi, url, year, project_ids: projectId ? [projectId] : [],
      published_date, source_updated_date, item_type, citekey_mode: citekeyMode(),
      skip_metadata_lookup: true, fetch_pdf: !!arxiv, allow_link_only: true },
  });
}
