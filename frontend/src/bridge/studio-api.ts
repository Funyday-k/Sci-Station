import { requestJSON } from "@/bridge/api-client";
import type { ColorSuite, ReadingFont, TextSize } from "@/bridge/appearance";

export interface ToolBudget {
  max_calls: number;
  context_chars: number;
  total_results: number;
  per_result: number;
  auto_read: boolean;
}

export interface StudioSettings {
  appearance: "system" | "light" | "dark";
  color_theme: ColorSuite;
  text_size: TextSize;
  reading_font: ReadingFont;
  timeout: number;
  max_children: number;
  max_steps: number;
  tool_budget: ToolBudget;
  models?: Record<string, string>;
}

export interface ResearchProject {
  conversationGeneration?: number;
  id: string;
  name: string;
  description?: string;
  color?: string;
  colorHex?: string;
  badgeShape?: string;
  badgeLabel?: string;
  path?: string;
  revision?: number;
  updatedAt?: string;
  managedDirectory?: boolean;
  additionalFolders?: Array<{ path: string }>;
}

export interface WorkspaceModule {
  id: string;
  title: string;
  chineseTitle: string;
  description?: string;
  chineseDescription?: string;
  effective: boolean;
  configurable?: boolean;
}

export interface WorkspaceModulesResponse {
  revision: number;
  modules: WorkspaceModule[];
}

export interface WorkspaceInfo {
  folder?: string;
  root?: string;
  active?: boolean;
  name?: string;
}

export interface ModelCatalogResponse {
  magpie_error?: string;
  default_model?: string;
  models?: Array<{
    id: string;
    label?: string;
    provider?: string;
    source?: string;
    profile_id?: string;
    efforts?: string[];
  }>;
}

export function fetchStudioSettings(): Promise<StudioSettings> {
  return requestJSON<StudioSettings>("/api/studio/settings");
}

export function updateStudioSettings(
  patch: Partial<StudioSettings>
): Promise<StudioSettings> {
  return requestJSON<StudioSettings>("/api/studio/settings", {
    method: "POST",
    body: patch,
  });
}

let cachedProjects: ResearchProject[] = [];

export function getCachedProjects(): ResearchProject[] {
  return cachedProjects;
}

// Keep the workspace sidebar consistent across route changes after an acknowledged write.
export function cacheProjectChange(project: ResearchProject, archived = false): ResearchProject[] {
  const rest = cachedProjects.filter(item => item.id !== project.id);
  cachedProjects = archived ? rest : [...rest, project].sort((a, b) => a.name.localeCompare(b.name));
  return cachedProjects;
}

export function fetchProjects(): Promise<ResearchProject[]> {
  return requestJSON<ResearchProject[]>("/api/research/projects").then((data) => {
    const list = Array.isArray(data) ? data : [];
    cachedProjects = list;
    return list;
  });
}

export function fetchWorkspaceInfo(): Promise<WorkspaceInfo> {
  return requestJSON<WorkspaceInfo>("/api/workspace");
}

export function fetchWorkspaceModules(): Promise<WorkspaceModulesResponse> {
  return requestJSON<WorkspaceModulesResponse>("/api/research/modules");
}

export function updateWorkspaceModule(
  revision: number,
  moduleId: string,
  enabled: boolean
): Promise<WorkspaceModulesResponse> {
  return requestJSON<WorkspaceModulesResponse>("/api/research/modules", {
    method: "PATCH",
    body: { revision, modules: { [moduleId]: enabled } },
  });
}

export function fetchModelCatalog(signal?: AbortSignal): Promise<ModelCatalogResponse> {
  return requestJSON<ModelCatalogResponse>("/api/studio/models", { signal });
}

export interface CliClient {
  id: string;
  name: string;
  path?: string;
  state: "installed" | "not_found" | "unverified" | "ready" | "check_failed";
  version?: string;
}

export function fetchCliInventory(signal: AbortSignal) {
  return requestJSON<{ clients: CliClient[] }>("/api/studio/clients", { signal });
}

export function fetchCliHealth(signal: AbortSignal) {
  return requestJSON<{ clients: CliClient[] }>("/api/studio/cli-health", { signal });
}
