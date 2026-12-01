// Native ES module composition root for Roundtable studio (#45, #79).

import { mountComposerCommands } from "./composer.js";
import { bindComposerEnterSubmit } from "./composer-input.js";
import { mountContinuous } from "./continuous.js";
import { setIcon } from "./dom.js";
import { createFilesReviewController } from "./files-review.js";
import { createHistoryController } from "./history.js";
import { createIdentityService, installGlobalIdentity } from "./identity.js";
import { paintInputLimit } from "./input-limit.js";
import { createIntegrationsController } from "./integrations.js";
import { mountMaterials } from "./materials.js";
import { createModeTransferController } from "./mode-transfer.js";
import { mountProjects } from "./projects.js";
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
const { sourceMark: assetFor } = window.RoundtableIcons;
const state = createStudioState();
const api = createStudioApi();
const sessionPath = (suffix) => `/sessions/${encodeURIComponent(state.selected)}${suffix || ""}`;
const appearance = window.RoundtableAppearance;

setIcon($("dismiss-notice"), "close");
bindComposerEnterSubmit();

const recovery = createRecovery();
const scienceMeeting = createScienceMeeting();
const identity = createIdentityService({ state, assetFor });
installGlobalIdentity(identity);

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
  getBoard: () => integrations.getBoard(),
  getBoardPresence: () => integrations.getBoardPresence(),
  getMeetingActions: () => integrations.getMeetingActions(),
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
layout.installGlobals();

rounds = createRoundsController({
  $,
  state,
  api,
  identity,
  paintTextLimit: paintInputLimit,
  getSetup: () => integrations.getSetup(),
  getReportUI: () => integrations.getReportUI(),
  getSeatEditor: () => integrations.getSeatEditor(),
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
  getReportUI: () => integrations.getReportUI(),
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
  getSetup: () => integrations.getSetup(),
  getCreateMaterials: () => createMaterials,
  getRunMaterials: () => runMaterials,
  canLeaveFile: () => files.canLeaveFile(),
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
  getReportUI: () => integrations.getReportUI(),
  getBoard: () => integrations.getBoard(),
  getPluginsUI: () => integrations.getPluginsUI(),
  getMeetingActions: () => integrations.getMeetingActions(),
  getTopicMention: () => topicMention,
  getSeatMention: () => seatMention,
  getRunMaterials: () => runMaterials,
  getContinuousUI: () => continuousUI,
  getCreateCommands: () => createCommands,
  prepareRoom: () => integrations.prepareRoom(),
  prepareSetup: () => integrations.prepareSetup(),
  syncBoardPresence: () => integrations.syncBoardPresence(),
  openRoomTab: (tab, opts) => layout.openRoomTab(tab, opts),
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
    openMeetingSettings: (input) => integrations.getMeetingActions().openSettings(input),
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
    label: window.SciStationI18n?.text("插件", "Plugins") ?? "插件",
    group: window.SciStationI18n?.text("扩展", "Tools") ?? "扩展",
    icon: "plugins",
    run: () => window.SciStationNav.command("plugins"),
  }],
);
runCommands = mountStudioCommands(
  "run",
  $("run-form"),
  runMaterials,
  seatMention,
  () => identity.sessionMembers().length,
  () => [{
    label: window.SciStationI18n?.text("讨论模式", "Discussion mode") ?? "讨论模式",
    group: window.SciStationI18n?.text("讨论", "Discussion") ?? "讨论",
    icon: "sliders",
    run: () => integrations.getMeetingActions().openSettings($("run-preset")),
  }],
);

projects = mountProjects({
  api,
  history: $("history"),
  loadResearch: scienceMeeting.loadProjects,
  newSession: (project) => flow.openDraft(project),
  projectsChanged: () => flow.paintDraftProject(),
  rerender: () => {
    state.historyKey = "";
    history.renderHistory();
  },
});

layout.bindLayoutListeners();
rounds.bindRoundControlListeners();
files.bindFileListeners();
history.bindHistoryListeners();
flow.bindSessionFlowListeners();
modeTransfer.bindModeTransferListeners();
integrations.bindIntegrationListeners();

async function boot() {
  clearError();
  const entry = new URL(location.href);
  const linked = entry.searchParams.get("session");
  try {
    if (linked) await integrations.prepareRoom();
    else await integrations.prepareSetup();
  } catch (error) {
    showError(error);
    return;
  }
  state.projectListStatus = "loading";
  flow.paintDraftProject();
  const results = await Promise.allSettled([api("/settings"), history.loadHistory(), projects.load()]);
  state.projectListStatus = results.slice(1).every((result) => result.status === "fulfilled") ? "ready" : "failed";
  if (results[0].status === "fulfilled") {
    state.settings = results[0].value;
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
  if (linked) await flow.openSession(linked, { preserveHash: true });
  else if (!state.selected) flow.openDraft();
  if (research) {
    try {
      await scienceMeeting.receive(
        research,
        linked,
        linked ? runMaterials : createMaterials,
        () => state.activeProject,
        $(linked ? "run-note" : "new-topic"),
      );
      await window.ScienceLabHandoff?.receive(
        research,
        linked,
        state.session,
        $(linked ? "run-note" : "new-topic"),
        linked ? null : integrations.getSetup().applyLabPreset,
        linked ? runMaterials : createMaterials,
      );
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
  const failure = results.find((result) => result.status === "rejected");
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
