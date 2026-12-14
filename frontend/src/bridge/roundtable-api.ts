import { fetchConversationHistory, requestSession, runLabRound } from "@/bridge/lab-api";
import type { LabSession, LabSessionSummary } from "@/bridge/lab-api";

export interface RoundtableMemberDraft {
  seat: string;
  label: string;
  model: string;
}

export async function fetchRoundtableSessions(): Promise<LabSessionSummary[]> {
  const list = await fetchConversationHistory();
  return list.filter((session) => (session.seats?.length ?? 0) > 1);
}

export function createRoundtableSession(input: {
  topic: string;
  preset: string;
  projectId?: string;
  conversationGeneration?: number;
  members: RoundtableMemberDraft[];
  continuous?: boolean;
}): Promise<LabSession> {
  const scope = input.projectId
    ? { projectId: input.projectId, conversationGeneration: input.conversationGeneration }
    : { scope: "global" };
  return requestSession("/api/studio/sessions", {
    method: "POST",
    body: {
      ...scope,
      topic: input.topic,
      preset: input.preset === "seminar" || input.preset === "debate" ? "forum" : input.preset,
      members: input.members.map((m) => ({
        label: m.label,
        model: m.model,
      })),
      conversation_mode: "roundtable",
      start_agenda_draft: false,
      ...(input.continuous ? { continuous: { max_rounds: 8 } } : {}),
    },
  });
}

export function startRoundtable(
  session: LabSession,
  setup: { preset: string; continuous: boolean; seats: RoundtableMemberDraft[] },
  paperContext?: string
): Promise<LabSession> {
  // The server assigns member IDs and catalog labels. Give each participant its requested role.
  const roles = setup.seats.map((member, i) => `${session.seats?.[i]?.seat ?? member.seat}: ${member.label}`);
  const mode = setup.preset === "debate" ? "Stress-test the topic through opposing arguments."
    : setup.preset === "seminar" ? "Discuss the hypotheses and evidence from complementary perspectives." : "";
  const note = [mode, ...roles, paperContext].filter(Boolean).join("\n");
  return runLabRound(session.id, session.rounds?.length ?? 0, note,
    setup.continuous ? { max_rounds: 8 } : undefined);
}
