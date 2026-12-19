import { useEffect, useMemo, useState } from "react";
import { cleanMessageText, fetchConversationHistory, isGroupSession, type LabSessionSummary } from "@/bridge/lab-api";
import { fetchPapers, type ResearchPaper } from "@/bridge/research-api";
import { navigate } from "@/bridge/router";
import type { ResearchProject } from "@/bridge/studio-api";
import type { CommandAction } from "@/components/ui/command-palette";

export interface ChatSearch {
  sessions: readonly LabSessionSummary[];
  busy?: boolean;
  open: (session: LabSessionSummary) => void;
}

function openSession(session: LabSessionSummary) {
  const params = new URLSearchParams({ session: session.id });
  if (session.project_id) params.set("project", session.project_id);
  else params.set("scope", "global");
  // Lab resolves linked roundtables against their actual parent and validates scope.
  navigate((session.project && !session.project_id ? "/studio?" : "/lab?") + params);
}

export function useWorkspaceSearch(open: boolean, en: boolean, projects: readonly ResearchProject[], chat?: ChatSearch) {
  const [history, setHistory] = useState<LabSessionSummary[]>([]);
  const [papers, setPapers] = useState<ResearchPaper[]>([]);
  const inChat = !!chat;
  useEffect(() => {
    if (!open) return;
    let current = true;
    if (!inChat) void fetchConversationHistory().then(rows => {
      if (current) setHistory(rows);
    }).catch(() => {});
    void fetchPapers().then(rows => {
      if (current && Array.isArray(rows)) setPapers(rows);
    }).catch(() => {});
    return () => {
      current = false;
      setHistory([]);
      setPapers([]);
    };
  }, [open, inChat]);

  return useMemo<CommandAction[]>(() => {
    if (!open) return [];
    const sessions = chat?.sessions ?? history;
    const names = new Map(projects.map(p => [p.id, p.name]));
    const actions: CommandAction[] = sessions.filter(s => !!s.id).map(session => {
      const topic = cleanMessageText(session.topic, true);
      const title = session.title || topic || session.id;
      const group = isGroupSession(session);
      const kind = group ? (en ? "Roundtable" : "圆桌") : (en ? "Chat" : "对话");
      const scope = session.project_id ? names.get(session.project_id) || (en ? "Project" : "项目")
        : session.project ? (en ? "Archive" : "归档") : (en ? "Global" : "全局");
      return {
        id: "conversation-" + session.id,
        label: kind + " · " + title,
        hint: scope,
        disabled: chat?.busy,
        keywords: ["历史对话", "会话", "conversation", "history", topic],
        onSelect: () => chat ? chat.open(session) : openSession(session),
      };
    });
    for (const paper of papers) {
      actions.push({
        id: "paper-" + paper.id,
        label: paper.title || paper.id,
        hint: en ? "Paper" : "文献",
        keywords: ["论文", "paper", paper.doi || "", paper.arxiv_id || "", ...(paper.authors || []), ...(paper.tags || [])],
        onSelect: () => {
          const project = new URLSearchParams(window.location.search).get("project");
          const scope = project && paper.project_ids?.includes(project) ? "&project=" + encodeURIComponent(project) : "";
          navigate("/reader?paper=" + encodeURIComponent(paper.id) + scope);
        },
      });
    }
    return actions;
  }, [open, en, projects, chat, history, papers]);
}
