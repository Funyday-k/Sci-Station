import { requestJSON } from "@/bridge/api-client";
import { checkAttachmentScopes, fetchConversationHistory, isGroupSession, MAX_ATTACHMENTS, MAX_MATERIAL_BYTES,
  prepareChatAttachment, requestSession, runLabRound, uploadLabMaterial } from "@/bridge/lab-api";
import type { ChatAttachment, LabSession, LabSessionSummary } from "@/bridge/lab-api";

export interface RoundtableMemberDraft {
  seat: string;
  label: string;
  model: string;
}

type Plan = NonNullable<LabSession["roundtable_plan"]>;
type Context = { projectId?: string; conversationGeneration?: number };

export async function fetchRoundtableSessions(): Promise<LabSessionSummary[]> {
  return (await fetchConversationHistory()).filter(isGroupSession);
}

function scope({ projectId, conversationGeneration }: Context) {
  return projectId ? { projectId, conversationGeneration } : { scope: "global" };
}

export function planRoundtable(input: Context & {
  topic: string; models: string[]; suggestion: string; previous?: Plan; language: "zh-CN" | "en"; background?: string;
}, signal?: AbortSignal) {
  return requestJSON<Plan>("/api/studio/roundtable-plan", { body: { ...input, ...scope(input) }, signal });
}

export async function prepareRoundtableMaterials(
  project: string, attachments: ChatAttachment[], files: File[], background: string, signal: AbortSignal, locale: "en" | "zh-CN"
) {
  const en = locale === "en";
  if (attachments.length + files.length + Number(!!background.trim()) > MAX_ATTACHMENTS) {
    throw new Error(en ? "Choose up to 12 materials including shared background." : "每次最多添加 12 项材料，含共享背景。");
  }
  if (files.some(file => !file.size || file.size > MAX_MATERIAL_BYTES)) {
    throw new Error(en ? "Select nonempty files up to 12 MiB." : "请选择非空且不超过 12 MiB 的文件。");
  }
  if (attachments.length || files.length || background.trim()) {
    await checkAttachmentScopes(project, "", attachments, signal);
  }
  const ids: string[] = [];
  async function attach(file: File) {
    const material = await uploadLabMaterial(file, signal);
    signal.throwIfAborted();
    if (material.read_status && material.read_status !== "text" && material.mime !== "image/png" && material.mime !== "image/jpeg") {
      throw new Error(file.name + (en ? " — no readable content." : " — 未提取到可读内容。"));
    }
    ids.push(material.id);
  }
  // A single merged file has one excerpt budget. Each selected source needs
  // its own material ID so even the last one reaches the model.
  if (background.trim()) await attach(new File([background], "roundtable-background.txt", { type: "text/plain" }));
  for (const item of attachments) {
    const { materialId, context } = await prepareChatAttachment(item, project, signal);
    signal.throwIfAborted();
    if (materialId) ids.push(materialId);
    if (context) await attach(new File([context], `roundtable-context-${ids.length + 1}.txt`, { type: "text/plain" }));
  }
  for (const file of files) await attach(file);
  return ids;
}

export function createRoundtableSession(input: Context & {
  parent: LabSession;
  requestId: string;
  plan: Plan;
  members: RoundtableMemberDraft[];
  continuous: boolean;
  materialIds: string[];
}): Promise<LabSession> {
  return requestSession("/api/studio/sessions", {
    body: {
      ...scope(input),
      topic: input.plan.question,
      parent_session_id: input.parent.id,
      parent_round: input.parent.rounds?.length || 0,
      request_id: input.requestId,
      roundtable_plan: input.plan,
      preset: "review",
      members: input.members.map(({ model }) => ({ model })),
      conversation_mode: "roundtable",
      start_agenda_draft: false,
      material_ids: input.materialIds,
      continuous: {
        goal: input.plan.question, criteria: input.plan.expected_result, keep_discussing: input.continuous,
      },
    },
  });
}

export function startRoundtable(session: LabSession) {
  return runLabRound(session.id, 0);
}

export function questionRoundtable(id: string, input: { note: string; target: string; request_id: string } | { withdraw_id: string }) {
  return requestSession(`/api/studio/sessions/${encodeURIComponent(id)}/questions`, { body: input });
}

export function controlRoundtable(id: string, action: "pause" | "resume" | "finish", expectedRound: number) {
  return requestSession(`/api/studio/sessions/${encodeURIComponent(id)}/control`, {
    body: { action, expected_round: expectedRound },
  });
}
