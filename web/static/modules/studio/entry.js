// Native ES module composition root for Roundtable studio (#45, #79).

import { RoundtableAppearance as appearance } from "../shared/appearance.js";
import { RoundtableIcons } from "../shared/ui-icons.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { SciStationNav } from "../shell/workspace-nav.js";
import { registerMeetingContext } from "../shell/context-rail.js";
import { lastSession, rememberSession } from "../ai-session.js";
import { mountComposerCommands } from "./composer.js";
import { bindComposerEnterSubmit } from "./composer-input.js";
import { mountContinuous } from "./continuous.js";
import { setIcon } from "./dom.js";
import { createFilesReviewController } from "./files-review.js";
import { createHistoryController, scopedRoundtables } from "./history.js";
import { createIdentityService } from "./identity.js";
import { paintInputLimit } from "./input-limit.js";
import { createIntegrationsController } from "./integrations.js";
import { mountMaterials } from "./materials.js";
import { createModeTransferController } from "./mode-transfer.js";
import { mountProjects, sessionProjectKey } from "./projects.js";
import { createRecovery } from "./recovery.js";
import { createRoomLayoutController } from "./room-layout.js";
import { activeItem, createRoundsController } from "./rounds.js";
import { createScienceMeeting } from "./science-meeting.js";
import { mountMention } from "./seat-mention.js";
import { createSessionFlowController } from "./session-flow.js";
import {
  createNoticeController,
  createStudioApi,
  createStudioState,
  scrollToMessage as scrollMessageIntoView,
} from "./state.js";

const $ = (id) => document.getElementById(id);
const { sourceMark: assetFor } = RoundtableIcons;
const state = createStudioState();
const api = createStudioApi();
const sessionPath = (suffix) => `/sessions/${encodeURIComponent(state.selected)}${suffix || ""}`;

setIcon($("dismiss-notice"), "close");
bindComposerEnterSubmit();

const recovery = createRecovery();
const scienceMeeting = createScienceMeeting();
const identity = createIdentityService({ state, assetFor });

let bootFn = () => {};
const { showError, clearError, retryError } = createNoticeController({
  $,
  getRetryFallback: () => bootFn,
});

const scrollToMessage = (target, block = "start") => scrollMessageIntoView($, target, block);

let layout;
let rounds;
let files;
let history;
let flow;
let modeTransfer;
let integrations;
let projects;
let topicMention;
let createMaterials;
let seatMention;
let runMaterials;
let continuousUI;
let createCommands;
let runCommands;

layout = createRoomLayoutController({
  $,
  state,
  identity,
  getProjects: () => projects,
  getSetup: () => integrations.getSetup(),
  getRoom: () => integrations.getRoom(),
  getRunCommands: () => runCommands,
  getSeatMention: () => seatMention,
  getRunMaterials: () => runMaterials,
  closeChanges: (restoreFocus) => files.closeChanges(restoreFocus),
  closeHistoryMenu: (restoreFocus) => history.closeHistoryMenu(restoreFocus),
  openChanges: (change, opener) => files.openChanges(change, opener),
  allChanges: () => rounds.allChanges(),
  isRestoringRoute: () => flow.isRestoringRoute(),
  syncBoardPresence: () => integrations.syncBoardPresence(),
  schedulePoll: () => flow.schedulePoll(),
});
registerMeetingContext(layout.meetingContext);

rounds = createRoundsController({
  $,
  state,
  api,
  identity,
  paintTextLimit: paintInputLimit,
  getSetup: () => integrations.getSetup(),
  getRoom: () => integrations.getRoom(),
  getContinuousUI: () => continuousUI,
  getRunMaterials: () => runMaterials,
  getCreateCommands: () => createCommands,
  getRunCommands: () => runCommands,
  getSeatMention: () => seatMention,
  closeChanges: (restoreFocus) => files.closeChanges(restoreFocus),
  openChanges: (change, opener) => files.openChanges(change, opener),
  renderChanges: () => files.renderChanges(),
  showRoomDrawer: (active) => layout.showRoomDrawer(active),
  openRoomTab: (tab, opts) => layout.openRoomTab(tab, opts),
  scrollAnchor: () => flow.scrollAnchor(),
  scrollToMessage,
});

files = createFilesReviewController({
  $,
  state,
  api,
  sessionPath,
  showError,
  clearError,
  identity,
  allChanges: () => rounds.allChanges(),
  switchView: (view) => layout.switchView(view),
  chatPosition: () => layout.chatPosition(),
  restoreChatPosition: (pos) => layout.restoreChatPosition(pos),
  updateControls: () => rounds.updateControls(),
});

history = createHistoryController({
  $,
  state,
  api,
  identity,
  recovery,
  getProjects: () => projects,
  getRoom: () => integrations.getRoom(),
  getPluginsUI: () => integrations.getPluginsUI(),
  openSession: (id, opts) => flow.openSession(id, opts),
  renderHeading: () => layout.renderHeading(),
  closeChanges: (restoreFocus) => files.closeChanges(restoreFocus),
});

modeTransfer = createModeTransferController({
  $,
  state,
  api,
  showError,
  getProjects: () => projects,
  getCreateMaterials: () => createMaterials,
  getRunMaterials: () => runMaterials,
  getSetup: () => integrations.getSetup(),
});

integrations = createIntegrationsController({
  $,
  state,
  api,
  sessionPath,
  showError,
  identity,
  assetFor,
  layout,
  scrollToMessage,
  getCreateMaterials: () => createMaterials,
  getRunMaterials: () => runMaterials,
  getTopicMention: () => topicMention,
  openChanges: (change, opener) => files.openChanges(change, opener),
  stopPoll: () => flow.stopPoll(),
  schedulePoll: () => flow.schedulePoll(),
  updateControls: () => rounds.updateControls(),
  fileControls: () => files.fileControls(),
  updateSession: (session, opts) => flow.updateSession(session, opts),
});

flow = createSessionFlowController({
  $,
  state,
  api,
  sessionPath,
  showError,
  clearError,
  identity,
  appearance,
  paintTextLimit: paintInputLimit,
  recovery,
  scienceMeeting,
  layout,
  rounds,
  files,
  history,
  activeItem,
  scrollToMessage,
  getProjects: () => projects,
  getSetup: () => integrations.getSetup(),
  getRoom: () => integrations.getRoom(),
  getPluginsUI: () => integrations.getPluginsUI(),
  getTopicMention: () => topicMention,
  getSeatMention: () => seatMention,
  getRunMaterials: () => runMaterials,
  getContinuousUI: () => continuousUI,
  getCreateCommands: () => createCommands,
  prepareRoom: () => integrations.prepareRoom(),
  prepareSetup: () => integrations.prepareSetup(),
  syncBoardPresence: () => integrations.syncBoardPresence(),
  openRoomTab: (tab, opts) => layout.openRoomTab(tab, opts),
  getCreateMaterials: () => createMaterials,
  retainDraft: () => modeTransfer.retainDraft(),
  rememberSelection(id, session, missingId) {
    const scope = state.activeProject;
    if (!scope || scope.startsWith("legacy:") || !state.workspace || state.projectListStatus !== "ready") return;
    const mode = session?.conversation_mode || state.sessions.find((item) => item.id === id)?.conversation_mode;
    if (id && mode !== "roundtable") return;
    const projectId = scope === "@global" ? "" : scope;
    const generation = projectGeneration(projectId);
    if (missingId && lastSession(state.workspace, projectId, generation, "roundtable") !== missingId) return;
    rememberSession(state.workspace, projectId, generation, "roundtable", id);
  },
  clearModeFollowup: (id) => modeTransfer.clearModeFollowup(id),
  restoreModeFollowup: (room) => modeTransfer.restoreModeFollowup(room),
});

topicMention = mountMention({
  textarea: $("new-topic"),
  members: () => integrations.getSetup()?.mentionMembers() || [],
  status: $("new-topic-mention-status"),
  list: $("new-topic-mention-list"),
  describeTarget: (label) => label + " 将担任首席并起草议程",
  multipleTargetsError: "只能指定一位首席，请保留一个 @目标。",
});
createMaterials = mountMaterials({
  root: $("create-materials"),
  pasteTarget: $("new-topic"),
  onChange: () => integrations.getSetup()?.materialsChanged(),
  onError: (message) => showError(new Error(message)),
});
seatMention = mountMention({
  textarea: $("run-note"),
  members: () => identity.sessionMembers(),
  getSeatName: identity.seatName,
  status: $("run-mention-status"),
  list: $("run-mention-list"),
  describeTarget: (label) => ($("run-continuous-enabled").checked ? "本段仅 " + label + " 回应" : "仅 " + label + " 回应"),
});
runMaterials = mountMaterials({
  root: $("run-materials"),
  pasteTarget: $("run-note"),
  onChange: () => rounds.paintRunSubmit(),
  onError: (message) => showError(new Error(message)),
});
continuousUI = mountContinuous("run", {
  seatName: identity.seatName,
  jump: (...args) => integrations.getRoom()?.reportUI.jump(...args),
  onToggle() {
    rounds.updateControls();
    seatMention.updateStatus();
  },
});

function mountStudioCommands(prefix, root, materials, mention, mentionsAvailable, otherCommands) {
  return mountComposerCommands({
    prefix,
    root,
    materials,
    mention,
    mentionsAvailable,
    otherCommands,
    $,
  });
}

createCommands = mountStudioCommands(
  "create",
  $("create-composer"),
  createMaterials,
  topicMention,
  () => integrations.getSetup().mentionMembers().length,
  () => [{
    label: SciStationI18n.text("插件", "Plugins"),
    group: SciStationI18n.text("扩展", "Tools"),
    icon: "plugins",
    run: () => SciStationNav.command("plugins"),
  }],
);
runCommands = mountStudioCommands(
  "run",
  $("run-form"),
  runMaterials,
  seatMention,
  () => identity.sessionMembers().length,
);

projects = mountProjects({
  api,
  loadResearch: scienceMeeting.loadProjects,
  projectsChanged: () => flow.paintDraftProject(),
  rerender: () => {
    state.historyKey = "";
    history.renderHistory();
  },
});

function translateStudioActions() {
  for (const id of ["create-submit", "run-commands", "create-commands", "cancel-run", "meeting-actions-toggle"]) {
    const button = $(id);
    button.title = button.getAttribute("aria-label") || "";
  }
  state.historyKey = "";
  history.renderHistory();
  if (state.session) {
    layout.paintChatLayout();
    state.roundsKey = "";
    rounds.renderSeats();
    rounds.renderRounds();
    rounds.updateControls();
  }
}
window.addEventListener("sci:language", translateStudioActions);
translateStudioActions();
layout.bindLayoutListeners();
rounds.bindRoundControlListeners();
files.bindFileListeners();
history.bindHistoryListeners();
flow.bindSessionFlowListeners();
modeTransfer.bindModeTransferListeners();
integrations.bindIntegrationListeners();

function projectGeneration(id) {
  return projects.available().find((item) => item.id === id)?.conversationGeneration || 0;
}

async function boot() {
  $("studio-session-sidebar").inert = true;
  $("new-session").disabled = true;
  try {
    await restoreEntry();
  } finally {
    $("studio-session-sidebar").inert = false;
    $("new-session").disabled = false;
    flow.setRestoringRoute(false);
  }
}

async function restoreEntry() {
  clearError();
  const entry = new URL(location.href);
  const explicit = entry.searchParams.get("session");
  flow.setRestoringRoute(true);
  const project = entry.searchParams.get("project") || "";
  state.activeProject = state.session ? sessionProjectKey(state.session) : project || "@global";
  state.workspace = "";
  state.projectListStatus = "loading";
  const [settings, sessions, catalog, workspace] = await Promise.allSettled([
    api("/settings"), history.loadHistory(), projects.load(), modeTransfer.modeWorkspace(),
  ]);
  state.workspace = workspace.status === "fulfilled" ? workspace.value : "";
  state.projectListStatus = [sessions, catalog].every((result) => result.status === "fulfilled") ? "ready" : "failed";
  if (settings.status === "fulfilled") {
    state.settings = settings.value;
    flow.syncAppearanceFromSettings();
    $("connection-status").classList.remove("offline");
    $("connection-status").textContent = "本机服务";
  } else {
    $("connection-status").classList.add("offline");
    $("connection-status").textContent = "连接中断";
  }
  let research = null;
  try {
    research = scienceMeeting.requestedProject(entry.searchParams.get("project"));
  } catch {
    // Keep the requested project visible as unavailable if the catalog changed.
  }
  const fromReader = entry.searchParams.get("fromReader") === "1";
  const fresh = entry.searchParams.get("new") === "1" || entry.searchParams.get("fromLab") === "1" || fromReader;
  const remembered = !explicit && !fresh && state.workspace && lastSession(state.workspace, project, projectGeneration(project), "roundtable");
  const linked = explicit || scopedRoundtables(state.sessions, state.activeProject).find((item) => item.id === remembered)?.id;
  try {
    if (linked && state.session?.id !== linked) await flow.openSession(linked, { preserveHash: true, rememberedScope: explicit ? null : state.activeProject });
    else if (!linked && !state.selected) await flow.openDraft();
  } catch (error) {
    showError(error);
    return;
  }
  if (research && fromReader) {
    try {
      await scienceMeeting.receive(
        research,
        linked,
        linked ? runMaterials : createMaterials,
        () => state.activeProject,
        $(linked ? "run-note" : "new-topic"),
      );
      const url = new URL(location.href);
      url.searchParams.delete("fromReader");
      SciStationNav.commitURL(url, "replace");
    } catch (error) {
      showError(error);
    }
  }
  try {
    await modeTransfer.showLabModeImport(entry);
  } catch (error) {
    showError(error);
  }
  if (entry.searchParams.get("view") === "files") layout.switchView("files");
  flow.setRestoringRoute(false);
  if ((!explicit && linked && state.session) || entry.searchParams.has("new")) flow.syncUrl(state.selected, true, state.session?.project_id);
  const failure = [settings, sessions, catalog, workspace].find((result) => result.status === "rejected");
  if (failure) showError(failure.reason);
}
bootFn = boot;

window.addEventListener("sci:projects-changed", () => projects.load().catch(showError));
window.addEventListener("sci:project-conversations-reset", ({ detail }) => {
  if (state.activeProject !== detail.id && state.session?.project_id !== detail.id) return;
  state.rebinding = true;
  flow.stopPoll();
  integrations.getSetup()?.retire();
  runMaterials.set([]);
  $("run-note").value = "";
});
$("draft-retry-projects").addEventListener("click", boot);
$("retry-connect").addEventListener("click", retryError);
boot();
