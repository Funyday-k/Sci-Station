import { requestJSON } from "./api-client";

export interface Plugin {
  id: string;
  source_id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  sha256: string;
  capabilities: string[];
}

export interface PluginCatalog {
  sources: { id: string; name: string; builtin: boolean; url: string }[];
  installed: (Plugin & { enabled: boolean; source_name: string })[];
  available: Plugin[];
}

export type PluginChange = { plugin: Plugin } & (
  | { action: "enable" | "disable" | "uninstall" }
  | { action: "install"; grants: string[] }
);

const pluginRoute = "/api/studio/plugins";

export function loadPlugins(signal: AbortSignal) {
  return requestJSON<PluginCatalog>(pluginRoute, { signal });
}

export function changePlugin(change: PluginChange) {
  const { id, version, source_id, sha256 } = change.plugin;
  return requestJSON<PluginCatalog>(pluginRoute, {
    body: {
      action: change.action, id, version, source_id, sha256,
      ...(change.action === "install" && { grants: change.grants }),
    },
  });
}

// The public resource endpoint is project-scoped. Desktop-only MCP tool
// sessions and their credential grants stay inside the Lab.
export interface ProjectMcp {
  endpoint: string;
  mcpEnabled: boolean;
  revision: number;
}

const contextRoute = "/api/research/lab/context";

export function loadProjectMcp(projectId: string, signal: AbortSignal) {
  return requestJSON<ProjectMcp>(contextRoute + "?project=" + encodeURIComponent(projectId), { signal });
}

export function saveProjectMcp(projectId: string, { revision, endpoint, mcpEnabled }: ProjectMcp) {
  return requestJSON<ProjectMcp>(contextRoute, {
    method: "PATCH",
    body: { projectId, revision, operation: "mcp", confirmed: true, endpoint, value: mcpEnabled },
  });
}
