import { requestJSON } from "../shared/http.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { SciStationNav } from "../shell/workspace-nav.js";

const {text} = SciStationI18n;
export const promptSurfaces = {
  planner: ["议程规划", "Agenda planning"],
  tool_loop: ["讨论与追问", "Discussion and follow-ups"],
  paper_summary: ["单席论文精读", "Single-seat paper reading"],
};
export const promptSurfaceLabel = surface => text(...promptSurfaces[surface]);

export function promptRequest(suffix = "", body, options) {
  return requestJSON("/api/studio/prompt-settings" + suffix, {
    ...options, method: body === undefined ? undefined : "POST", body,
  });
}

export function initializePromptSettings() {
  const summary = document.getElementById("settings-prompt-summary");
  const link = document.getElementById("open-prompt-workbench");
  if (!summary || !link) return;
  let library, loading = false, failed = false;
  function updateLink() {
    const project = new URL(location.href).searchParams.get("project");
    link.href = SciStationNav.route("/prompts", {project});
  }
  function render() {
    if (!library) {
      summary.textContent = failed
        ? text("暂时无法读取默认模板。", "Default templates are temporarily unavailable.")
        : text("管理议程规划、讨论与论文精读模板。", "Manage templates for agenda planning, discussion and paper reading.");
      return;
    }
    summary.textContent = Object.keys(promptSurfaces).map(surface => {
      const title = library.templates.find(item => item.surface === surface && item.active)?.title
        || text("内置默认", "Built-in default");
      return promptSurfaceLabel(surface) + " · " + title;
    }).join(" / ");
  }
  async function load() {
    if (loading) return;
    loading = true;
    try {
      library = await promptRequest();
    } catch {
      failed = true;
    } finally {
      loading = false;
      render();
    }
  }
  updateLink();
  render();
  window.addEventListener("popstate", updateLink);
  window.addEventListener("sci:language", render);
  window.addEventListener("roundtable:settings-page", event => {
    if (event.detail === "ai") void load();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted && !summary.closest("[hidden]")) void load();
  });
}
