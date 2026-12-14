import { requestJSON } from "@/bridge/api-client";
import { fetchConversationHistory, isGroupSession, prepareChatAttachment, requestSession, runLabRound } from "@/bridge/lab-api";
import type { ChatAttachment, LabMaterial, LabSession, LabSessionSummary } from "@/bridge/lab-api";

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

async function upload(file: File) {
  const body = new FormData();
  body.append("file", file);
  const material = await requestJSON<LabMaterial>("/api/studio/materials", { body });
  if (!material.id) throw new Error("Missing uploaded material");
  return material.id;
}

export async function prepareRoundtableMaterials(
  project: string, attachments: ChatAttachment[], files: File[], background: string
) {
  const ids: string[] = [];
  const excerpts = [background];
  for (const item of attachments) {
    const { materialId, context } = await prepareChatAttachment(item, project);
    if (materialId) ids.push(materialId);
    if (context) excerpts.push(context);
  }
  const shared = excerpts.filter(Boolean).join("\n\n");
  if (shared) ids.push(await upload(new File([shared], "roundtable-context.txt", { type: "text/plain" })));
  for (const file of files) ids.push(await upload(file));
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
