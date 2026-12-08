import { requestJSON } from "@/bridge/api-client";
import type { LabSession, LabSessionSummary } from "@/bridge/lab-api";

export interface RoundtableMemberDraft {
  seat: string;
  label: string;
  model: string;
}

export async function fetchRoundtableSessions(): Promise<LabSessionSummary[]> {
  const list = await requestJSON<LabSessionSummary[]>("/api/studio/sessions");
  if (!Array.isArray(list)) return [];
  return list.filter((session) => (session.seats?.length ?? 0) > 1);
}

export function createRoundtableSession(input: {
  topic: string;
  preset: string;
  projectId?: string;
  members: RoundtableMemberDraft[];
  continuous?: boolean;
}): Promise<LabSession> {
  const scope = input.projectId ? { projectId: input.projectId } : { scope: "global" };
  return requestJSON<LabSession>("/api/studio/sessions", {
    method: "POST",
    body: {
      ...scope,
      topic: input.topic,
      preset: input.preset,
      members: input.members.map((m) => ({
        seat: m.seat,
        label: m.label,
        model: m.model,
      })),
      conversation_mode: "roundtable",
      start_agenda_draft: false,
      ...(input.continuous ? { continuous: { enabled: true, max_rounds: 8 } } : {}),
    },
  });
}
