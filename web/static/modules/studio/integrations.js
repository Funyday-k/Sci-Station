// Lazy view asset loaders and external widget mount wrappers for Roundtable studio (#79).

import { retryableImport } from "../shared/assets.js";
import { loadMarkdown } from "../shared/scientific-markdown.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { loadStudioStyle } from "./styles.js";
import { storageGet, storageSet } from "./state.js";

const loadRoom = retryableImport(suffix => import("./room-widgets.js" + suffix));
const loadSetup = retryableImport(suffix => import("./studio-setup.js" + suffix));
const loadPlugins = retryableImport(suffix => import("../shared/plugin-market.js" + suffix));

export function createIntegrationsController(deps) {
  const { $, state, api, showError, assetFor } = deps;
  let setup;
  let room;
  let pluginsUI;

  let catalogRequest = 0;
  async function loadModels() {
    const request = ++catalogRequest;
    state.catalogStatus = "loading";
    try {
      const catalog = await api("/models");
      if (request === catalogRequest) {
        state.catalogStatus = catalog.models?.some(model => typeof model?.id === "string" && model.id) ? "ready" : "empty";
      }
      return catalog;
    } catch (error) {
      if (request === catalogRequest) state.catalogStatus = "failed";
      throw error;
    } finally {
      if (request === catalogRequest && room) deps.updateControls();
    }
  }

  function refreshRoomModels() {
    const id = state.selected;
    loadModels().catch(error => {
      if (state.selected === id && state.catalogStatus === "failed") showError(error, refreshRoomModels);
    });
  }

  async function prepareRoom() {
    if (room) return;
    const [{ mountRoomWidgets }] = await Promise.all([
      loadRoom(),
      loadStudioStyle("studio-room.css"),
      loadMarkdown(),
    ]);
    room ??= mountRoomWidgets(deps);
  }

  async function prepareSetup() {
    if (setup) return;
    const [{ RoundtableSetup }] = await Promise.all([
      loadSetup(),
      loadStudioStyle("studio-setup.css"),
    ]);
    setup ??= RoundtableSetup.mount({
      loadModels,
      api,
      assetFor,
      storageGet,
      storageSet,
      materials: deps.getCreateMaterials(),
      subagentsEnabled: () => (state.settings?.max_children ?? 1) >= 1,
      onRosterChange() {
        const topicMention = deps.getTopicMention();
        topicMention.setContext();
        topicMention.updateStatus();
      },
    });
  }

  async function openPluginTools() {
    if (pluginsUI || !state.session) return;
    const id = state.selected;
    try {
      const [{ RoundtablePlugins }] = await Promise.all([
        loadPlugins(),
        loadStudioStyle("plugin-market.css"),
      ]);
      if (state.selected !== id || !state.session || pluginsUI) return;
      pluginsUI = RoundtablePlugins.mount({ api });
      pluginsUI.updateSession(state.session);
      await pluginsUI.openTools();
    } catch (error) {
      if (state.selected === id) {
        showError(error, () => {
          if (state.selected === id) return openPluginTools();
        });
      }
    }
  }

  function syncBoardPresence() {
    room?.boardPresence.sync(state.session, state.view === "table" && !document.hidden);
  }

  function bindIntegrationListeners() {
    $("plugin-tools-open").addEventListener("click", openPluginTools);
    window.addEventListener("roundtable:models-changed", () => {
      if (state.session) refreshRoomModels();
    });
    document.addEventListener("visibilitychange", syncBoardPresence);
    window.addEventListener("pagehide", () => room?.boardPresence.stop());
    window.addEventListener("pageshow", event => {
      syncBoardPresence();
      if (event.persisted) window.dispatchEvent(new Event("roundtable:models-changed"));
    });
    window.addEventListener("sci:language", () => {
      if (state.draftOpen) {
        const global = $("create-project").options[0];
        if (global) global.text = SciStationI18n.text("不关联项目", "No project");
      }
      deps.layout.renderHeading();
    });
  }

  return {
    prepareRoom,
    refreshRoomModels,
    prepareSetup,
    openPluginTools,
    syncBoardPresence,
    bindIntegrationListeners,
    getSetup: () => setup,
    getRoom: () => room,
    getPluginsUI: () => pluginsUI,
  };
}
