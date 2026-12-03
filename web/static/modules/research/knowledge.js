import {RoundtableIcons} from "../shared/ui-icons.js";
import {text as t} from "./workspace-state.js";
import {close, dialog, el, fragment, heading, toast} from "./workspace-ui.js";
import {canonicalKnowledgePayload, createKnowledgeClient, serializeKnowledgeRecord} from "./knowledge-client.js";
import {
  badge, categoryOf, claimBody, control, disclosure, emptyRow, exactText, field, healthBadge, historyRows,
  isClaim, originBadge, recordId, recordTitle, recoveryBadge, recoveryDetails, relationEndpoints,
  relationName, section, sourceRows, statusBadge
} from "./knowledge-content.js";
import {knowledgeEditor} from "./knowledge-editor.js";
import {reviewSources} from "./knowledge-labels.js";

const categoryLabels = () => [
  ["claims", t("声明", "Claims")],
  ["relations", t("关系", "Relations")],
  ["archived", t("归档", "Archived")]
];

const firstUnhealthy = entry => entry.health?.find(health => health !== "fresh");
const selectFocus = id => "record-" + id;

export function createKnowledgeUI({onSelect = () => {}, onChange = () => {}} = {}) {
  let host, project = "", papers = [], category = "claims", scope = 0, modal;
  const client = createKnowledgeClient({onChange: state => {
    if (!host) return;
    if (state.error?.status === 403 || (state.error?.status === 409 &&
      state.error.message.includes("Remembered workspace was replaced"))) closeModal();
    render();
    updateModal();
  }});

  const evidenceOptions = () => ({project, previewSource: client.previewSource});
  const listRecords = () => client.state.records.filter(entry => categoryOf(entry) === category)
    .sort((a, b) => b.record.fields.updated_at.localeCompare(a.record.fields.updated_at) ||
      recordTitle(a, client.state.records).localeCompare(recordTitle(b, client.state.records)));

  function focus(key) {
    if (!key || !host) return;
    [...host.querySelectorAll("[data-knowledge-focus]")].find(control => control.dataset.knowledgeFocus === key)?.focus();
  }

  function showRecord(id, {report = true, takeFocus = false} = {}) {
    const entry = client.state.records.find(item => recordId(item) === id);
    if (entry) category = categoryOf(entry);
    if (id !== client.state.selectedId) void client.select(id);
    else render();
    if (report) onSelect(id);
    if (takeFocus) focus(selectFocus(id));
  }

  function chooseCategory(next) {
    if (category === next) return;
    category = next;
    const first = listRecords()[0];
    showRecord(recordId(first) || "", {report: true});
    focus("category-" + next);
  }

  function recordList() {
    const {busy, loading, selectedId} = client.state;
    const labels = categoryLabels();
    const activeTab = "knowledge-tab-" + category;
    const tabs = el("div", {class: "knowledge-tabs", role: "tablist", "aria-label": t("记录类别", "Record category")},
      labels.map(([key, label], index) => {
        const tab = control(label, () => chooseCategory(key), {
          kind: "button ghost", focus: "category-" + key, disabled: Boolean(busy)
        });
        tab.id = "knowledge-tab-" + key;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-controls", "knowledge-record-list");
        tab.setAttribute("aria-selected", String(category === key));
        tab.tabIndex = category === key ? 0 : -1;
        tab.addEventListener("keydown", event => {
          const arrow = {ArrowLeft: -1, ArrowRight: 1}[event.key];
          const next = event.key === "Home" ? 0 : event.key === "End" ? labels.length - 1 :
            arrow ? (index + arrow + labels.length) % labels.length : -1;
          if (next < 0) return;
          event.preventDefault();
          chooseCategory(labels[next][0]);
        });
        return tab;
      }));
    const records = listRecords();
    const rows = records.map(entry => {
      const id = recordId(entry);
      const unhealthy = firstUnhealthy(entry);
      const row = control("", () => showRecord(id, {takeFocus: true}), {
        kind: "button ghost knowledge-record", focus: selectFocus(id), disabled: Boolean(busy)
      });
      if (selectedId === id) row.setAttribute("aria-current", "true");
      row.append(el("span", {class: "knowledge-record-title"}, recordTitle(entry, client.state.records)),
        el("span", {class: "knowledge-inline"}, statusBadge(entry.status),
          unhealthy && healthBadge(unhealthy), !isClaim(entry) && badge(relationName(entry.record.fields.type))));
      return el("li", {}, row);
    });
    return el("section", {class: "card card--secondary"},
      tabs, el("div", {id: "knowledge-record-list", role: "tabpanel", "aria-labelledby": activeTab, "aria-busy": String(loading)},
        rows.length ? el("ul", {class: "knowledge-list"}, rows)
          : emptyRow(loading ? t("正在读取记录…", "Loading records…") : t("暂无记录。", "No records."))));
  }

  function recoverySummary() {
    const {busy, recoveries} = client.state;
    if (!recoveries.length) return null;
    const unresolved = recoveries.filter(item => item.status === "unresolved").length;
    return el("aside", {class: "card card--compact knowledge-between"},
      el("p", {class: unresolved ? "knowledge-warning" : "knowledge-muted"}, unresolved
        ? t("有中断的写入需要核对", "Interrupted writes need attention") + " · " + unresolved
        : t("已完成的写入恢复记录", "Resolved recovery records") + " · " + recoveries.length),
      control(t("查看恢复记录", "Review recovery"), openRecoveryList, {
        kind: "button secondary small", focus: "recovery", disabled: Boolean(busy)
      }));
  }

  function relationships(entry) {
    const current = recordId(entry);
    const {records} = client.state;
    const matches = records.filter(candidate => candidate.status !== "archived" && !isClaim(candidate) &&
      ["source", "target"].some(key => candidate.record.fields[key].id.toLowerCase() === current));
    if (!matches.length) return null;
    return section(t("关系", "Relations"), el("ul", {class: "knowledge-related"}, matches.map(relation => {
      const fields = relation.record.fields;
      const other = fields.source.id.toLowerCase() === current ? fields.target.id : fields.source.id;
      const name = records.find(item => recordId(item) === other.toLowerCase())?.record.fields.title || other;
      const label = fields.type === "supports" && fields.target.id.toLowerCase() === current
        ? t("受支持于", "Supported by") : relationName(fields.type);
      return el("li", {class: "knowledge-inline"},
        control(label, () => showRecord(recordId(relation), {takeFocus: true}), {
          kind: "action-link", disabled: Boolean(client.state.busy)
        }), el("span", {}, name), statusBadge(relation.status));
    })));
  }

  function detailActions(entry) {
    const disabled = Boolean(client.state.busy);
    if (entry.status === "archived") return control(t("恢复", "Restore"), () => moveRecord(entry, false),
      {focus: "restore", disabled});
    const archive = control(t("归档", "Archive"), () => moveRecord(entry, true), {kind: "button ghost", disabled});
    const menu = el("details", {class: "knowledge-more"},
      el("summary", {class: "button ghost", "aria-label": t("更多操作", "More actions"), title: t("更多操作", "More actions")},
        RoundtableIcons.iconNode("more")), el("div", {class: "menu"}, archive));
    return [
      control(t("编辑", "Edit"), () => openEditor(isClaim(entry), entry), {focus: "edit", disabled}),
      entry.status !== "accepted" && control(t("预览审核", "Preview review"), () => requestPreview(), {focus: "preview", disabled}),
      menu
    ];
  }

  function detail() {
    const {entry, busy, detailLoading, history, reviewParents, records} = client.state;
    if (!entry) {
      if (detailLoading) return emptyRow(t("正在读取详情…", "Loading details…"));
      if (!reviewParents.length) return emptyRow(t("选择一条记录以查看详情。", "Select a record to view its details."));
    }
    const repair = reviewParents.filter(candidate => !entry?.record.fields.revision_id &&
      candidate.record.fields.revision_id);
    const repairPanel = repair.length ? section(t("从审核历史恢复", "Recover from review history"),
      el("p", {}, t("选择已核验的历史版本，并确认新的审核。", "Select a verified historical revision and confirm a new review.")),
      repair.map(candidate => control(candidate.record.fields.revision_id,
        () => requestPreview(candidate.record.fields.revision_id), {kind: "action-link", disabled: Boolean(busy)}))) : null;
    if (!entry) return el("article", {class: "card card--secondary"}, repairPanel);
    const claim = isClaim(entry);
    return el("article", {class: "card card--secondary", "aria-labelledby": "knowledge-detail-title"},
      el("header", {class: "knowledge-card-head"},
        el("div", {class: "knowledge-inline"}, originBadge(entry.record, claim), statusBadge(entry.status)),
        el("h2", {id: "knowledge-detail-title"}, recordTitle(entry, records)),
        el("div", {class: "knowledge-inline"}, detailActions(entry))),
      claim ? [
        claimBody(entry.record),
        section(t("本地来源", "Local sources"), sourceRows(entry.record, entry.health, evidenceOptions())),
        relationships(entry)
      ] : section(t("关系端点", "Relation endpoints"), relationEndpoints(entry.record, records, id => {
        if (!client.state.busy) showRecord(id, {takeFocus: true});
      })),
      repairPanel,
      section(t("审核历史 · 只读", "Review history · read-only"),
        detailLoading ? el("p", {class: "knowledge-muted"}, t("正在读取审核历史…", "Loading review history…"))
          : historyRows(history, records, evidenceOptions())));
  }

  function render() {
    if (!host) return;
    const {busy, error, loading} = client.state;
    const focused = host.contains(document.activeElement) ? document.activeElement.dataset.knowledgeFocus : null;
    const disabled = Boolean(busy || loading || error?.status === 403);
    host.replaceChildren(fragment(
      heading(t("知识库", "Knowledge"), "", [
        control(t("刷新记录", "Refresh records"), refresh, {
          kind: "btn-icon", glyph: "refresh", iconOnly: true, focus: "refresh", disabled: Boolean(busy || loading)
        }),
        control(t("新建关系", "New relation"), () => openEditor(false), {focus: "new-relation", disabled}),
        control(t("起草声明", "Draft Claim"), () => openEditor(true), {
          kind: "button primary", glyph: "plus", focus: "new-claim", disabled
        })
      ]),
      recoverySummary(),
      error && !modal ? el("p", {class: "knowledge-alert", role: "alert"}, error.message) : null,
      el("div", {class: "knowledge-layout"}, recordList(), detail())));
    focus(focused);
  }

  function updateModal() {
    if (!modal) return;
    const {busy, error} = client.state;
    modal.status.textContent = error && error !== modal.initialError ? error.message : "";
    modal.controls.disabled = Boolean(busy);
    modal.primary.disabled = Boolean(busy || modal.canSubmit?.() === false);
    modal.leading.forEach(button => {
      button.disabled = Boolean(busy || (modal.bindLeading && modal.canSubmit?.() === false));
    });
    modal.sync?.(client.state);
  }

  function closeModal({dismiss = true} = {}) {
    if (!modal) return;
    const closed = modal;
    modal = null;
    close();
    if (dismiss && closed.preview && client.state.preview === closed.preview) client.dismissPreview();
    focus(closed.returnFocus);
  }

  function openForm(title, content, {submit, confirm, leading = [], cancel = () => closeModal(),
    cancelLabel = t("关闭", "Close"), confirmKind = "primary", canSubmit, preview, returnFocus, bindLeading = true, sync} = {}) {
    const status = el("p", {class: "knowledge-alert knowledge-dialog-alert", role: "status"});
    const controls = el("fieldset", {class: "knowledge-stack knowledge-form-controls"}, content);
    const primary = confirm ? el("button", {type: "submit", class: "button " + confirmKind}, confirm) : el("span", {hidden: true});
    const trigger = returnFocus || document.activeElement?.dataset.knowledgeFocus || modal?.returnFocus;
    const dismiss = control(cancelLabel, cancel, {kind: "button secondary"});
    const form = el("form", {class: "dialog-shell knowledge-dialog"},
      el("div", {class: "dialog-body knowledge-dialog-body"}, controls, status),
      el("footer", {class: "dialog-footer"},
        leading.length ? el("div", {class: "dialog-footer-leading"}, leading) : null,
        el("div", {class: "dialog-footer-trailing"}, dismiss, primary)));
    const active = {status, controls, primary, leading, bindLeading, canSubmit, preview, sync, returnFocus: trigger,
      initialError: client.state.error};
    modal = active;
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (active !== modal || client.state.busy || canSubmit?.() === false || !submit) return;
      void submit(active);
    });
    dialog(title, form, {
      wide: true,
      canDismiss: () => active !== modal || !client.state.busy,
      cleanup: () => {
        if (active !== modal) return;
        modal = null;
        if (preview && client.state.preview === preview) client.dismissPreview();
        render();
        focus(active.returnFocus);
      }
    });
    updateModal();
    return active;
  }

  async function refresh() {
    const generation = scope;
    await client.refresh();
    if (scope !== generation || client.state.selectedId || client.state.error) return;
    const first = listRecords()[0];
    if (first) showRecord(recordId(first), {report: false});
    focus("refresh");
  }

  function openEditor(claim, existing = null, seed = null) {
    if (!host || client.state.busy || client.state.error?.status === 403) return false;
    const editor = knowledgeEditor({base: existing, seed, claim, records: client.state.records, papers, ...evidenceOptions()});
    const conflict = el("div", {class: "knowledge-stack"});
    let base = existing;
    let pendingDraft = null;
    const currentFields = () => base?.record.fields || seed?.fields || {};
    const common = existing ? {} : {schema_version: 1, id: crypto.randomUUID()};
    const warn = existing?.status === "accepted"
      ? el("p", {class: "knowledge-alert"}, t("保存编辑后，此记录需要重新审核。", "Saving an edit requires another review.")) : null;
    const title = claim ? existing ? t("编辑声明", "Edit claim") : t("起草声明", "Draft claim")
      : existing ? t("编辑关系", "Edit relation") : t("新建关系草稿", "Draft relation");
    const open = openForm(title, [warn, editor.content, conflict], {
      confirm: t("保存草稿", "Save draft"), cancelLabel: t("取消", "Cancel"),
      submit: async active => {
        const document = editor.collect(currentFields());
        const {fields} = document;
        const stamp = new Date().toISOString();
        document.fields = {...fields, ...common, provenance: fields.provenance || {origin: "manual"},
          created_at: fields.created_at || stamp, updated_at: stamp};
        // Reuse exactly the same bytes and operation on an uncertain response.
        const comparable = serializeKnowledgeRecord({...document, fields: {...document.fields,
          created_at: fields.created_at || "", updated_at: ""}});
        const next = serializeKnowledgeRecord(document);
        if (pendingDraft?.key !== comparable.raw) pendingDraft = {key: comparable.raw, value: next};
        const result = await client.saveDraft({...pendingDraft.value, expected_byte_sha256: base?.byte_sha256});
        if (active !== modal) return;
        if (result) {
          closeModal();
          category = categoryOf(result);
          showRecord(recordId(result), {takeFocus: true});
          toast(t("草稿已保存。", "Draft saved."));
          onChange();
        } else if (base && client.state.error?.status === 409) showConflict(active);
      }
    });
    function showConflict(active) {
      const rebase = control(t("比较当前保存的记录", "Compare the current saved record"), async () => {
        rebase.disabled = true;
        const current = await client.read(recordId(base));
        rebase.disabled = false;
        if (!current || active !== modal) return;
        const useBase = control(t("以当前版本为编辑基准", "Use current revision as editing base"), () => {
          base = current;
          editor.rebase?.(current.record.fields);
          pendingDraft = null;
          conflict.replaceChildren(el("p", {class: "knowledge-muted"}, t(
            "编辑内容已保留。请核对两份内容，再保存合并后的草稿。",
            "Your edits are preserved. Compare both versions before saving the merged draft.")), comparison);
        });
        const comparison = disclosure(t("当前文件内容", "Current file contents"), exactText(current.raw));
        comparison.open = true;
        conflict.replaceChildren(el("p", {class: "knowledge-alert"}, t(
          "文件已变动，请先核对当前版本，再明确选择是否以它为基准。",
          "The file changed. Compare the saved version and explicitly choose whether to edit against it.")), comparison, useBase);
        useBase.focus();
      });
      conflict.replaceChildren(rebase);
    }
    return Boolean(open);
  }

  async function requestPreview(parent_revision_id) {
    if (client.state.busy) return;
    const generation = scope;
    await client.previewReview({parent_revision_id});
    if (generation !== scope) return;
    const {entry, error, preview} = client.state;
    if (preview) openReview(preview);
    else if (entry && error) {
      const edit = control(t("编辑草稿", "Edit draft"), () => openEditor(isClaim(entry), entry), {kind: "button secondary"});
      openForm(t("无法生成审核预览", "Review preview unavailable"), [
        el("p", {class: "knowledge-alert", role: "alert"}, error.message),
        isClaim(entry) && section(t("本地来源", "Local sources"), sourceRows(entry.record, entry.health, evidenceOptions()))
      ], {leading: [edit], returnFocus: "preview"});
    } else focus("preview");
  }

  function openReview(preview) {
    const claim = typeof preview.record.body === "string";
    const inspections = reviewSources(preview.record).map(() => "pending");
    const reviewer = el("input", {name: "knowledge-reviewer", required: true, autocomplete: "name"});
    const uncertain = el("p", {class: "knowledge-alert", role: "status", hidden: true}, t(
      "暂未确认写入结果。可使用相同内容与审核人重试。",
      "The write result is unconfirmed. Retry with the same payload and reviewer."));
    const reject = control(t("拒绝预览", "Reject preview"), async () => {
      if (modal?.preview === preview && await client.rejectReview(preview)) {
        closeModal({dismiss: false});
        toast(t("已拒绝预览。草稿仍可编辑。", "Preview rejected. The draft remains editable."));
      }
    }, {kind: "button ghost"});
    const exact = disclosure(t("审核摘要与规范载荷", "Review digests and canonical payload"),
      el("code", {}, "expected_byte_sha256 · " + (preview.expected_byte_sha256 || t("文件需不存在", "File must be absent"))),
      el("code", {}, "payload_sha256 · " + preview.payload_sha256),
      exactText(canonicalKnowledgePayload(preview.record)));
    const content = [
      el("p", {class: "knowledge-muted"}, t("第 2 步，共 2 步 · 确认预览中的版本", "Step 2 of 2 · Confirm the previewed revision")),
      el("div", {class: "knowledge-inline"}, originBadge(preview.record, claim)),
      claim ? [el("h3", {}, preview.record.fields.title), claimBody(preview.record),
        section(t("本地来源选段", "Local source passages"), sourceRows(preview.record, preview.health, {
          ...evidenceOptions(), onInspection: (index, result) => {
            inspections[index] = result;
            updateModal();
          }
        }))]
        : section(t("关系端点与已审核摘要", "Relation endpoints and reviewed digests"),
          relationEndpoints(preview.record, client.state.records)),
      exact,
      field(t("审核人", "Reviewer"), reviewer), uncertain,
      el("p", {class: "knowledge-muted"}, t("接受审核会写入一条不可改写的历史记录。", "Accepting writes an immutable review revision."))
    ];
    openForm(t("确认审核", "Confirm review"), content, {
      preview, confirm: t("接受审核", "Accept review"), leading: [reject], bindLeading: false, returnFocus: "preview",
      canSubmit: () => client.state.preview === preview && inspections.every(status => status === "fresh"),
      sync: state => {
        const unconfirmed = Boolean(state.reviewUncertain);
        reviewer.readOnly = unconfirmed;
        uncertain.hidden = !unconfirmed;
        reject.disabled = Boolean(state.busy || unconfirmed || state.preview !== preview);
      },
      submit: async () => {
        if (!reviewer.value.trim()) {
          reviewer.setCustomValidity(t("请输入审核人。", "Enter a reviewer."));
          reviewer.reportValidity();
          return;
        }
        const result = await client.acceptReview(reviewer.value, preview);
        if (result) {
          closeModal({dismiss: false});
          showRecord(recordId(result), {takeFocus: true});
          toast(t("审核已接受，历史版本已保存。", "Review accepted and revision saved."));
          onChange();
        }
      }
    });
    reviewer.addEventListener("input", () => reviewer.setCustomValidity(""));
  }

  async function moveRecord(entry, archive) {
    const result = await (archive ? client.archive(entry) : client.restore(entry));
    if (!result) return;
    showRecord(recordId(result), {takeFocus: true});
    toast(archive ? t("记录已归档，审核历史仍可查看。", "Record archived. Review history is available.")
      : t("记录已恢复。", "Record restored."));
    onChange();
  }

  function openRecoveryList() {
    const sorted = [...client.state.recoveries].sort((a, b) => Number(b.status === "unresolved") - Number(a.status === "unresolved"));
    openForm(t("写入恢复记录", "Write recovery"), sorted.length
      ? el("ul", {class: "knowledge-history"}, sorted.map(recovery => el("li", {class: "knowledge-between"},
          el("div", {class: "knowledge-stack"}, recoveryBadge(recovery), el("code", {}, recovery.target)),
          control(t("查看副本", "Inspect copies"), () => openRecovery(recovery), {kind: "button secondary small"}))))
      : emptyRow(t("暂无暂存副本。", "No staged copies.")));
  }

  function openRecovery(recovery) {
    const reconcile = recovery.status === "unresolved";
    const refreshAction = control(t("刷新副本状态", "Refresh copy status"), async () => {
      const active = modal;
      refreshAction.disabled = true;
      await client.refresh();
      if (active !== modal) return;
      const current = client.state.recoveries.find(item => item.op_id === recovery.op_id);
      if (current) openRecovery(current);
      else openRecoveryList();
    }, {kind: "button ghost"});
    openForm(reconcile ? t("核对中断的写入", "Reconcile interrupted write") : t("清理恢复副本", "Clean up recovery copy"),
      [el("p", {class: "knowledge-muted"}, reconcile
        ? t("比较当前文件与暂存副本，然后确认保留当前文件。", "Compare the current file with the proposed copy before keeping the current file.")
        : t("确认移除此操作的暂存副本。已接受的审核历史会保留。", "Confirm removal of this operation’s staged copy. Accepted history is retained.")),
      recoveryDetails(recovery)], {
        confirm: reconcile ? t("保留当前文件", "Keep current file") : t("确认清理", "Confirm cleanup"),
        confirmKind: reconcile ? "primary" : "danger",
        leading: [refreshAction], bindLeading: false, cancel: openRecoveryList, cancelLabel: t("返回", "Back"),
        canSubmit: () => Boolean(recovery.preview_token &&
          client.state.recoveries.some(item => item.op_id === recovery.op_id && item.preview_token === recovery.preview_token)),
        submit: async active => {
          const result = await (reconcile ? client.reconcile(recovery) : client.cleanup(recovery));
          if (!result || active !== modal) return;
          openRecoveryList();
          toast(reconcile ? t("已保留当前文件。", "Current file kept.") : t("已清理恢复副本。", "Recovery copy cleaned up."));
          onChange();
        }
      });
  }

  async function mount(root, projectID, {recordID, draft, papers: projectPapers = []} = {}) {
    if (!root || !projectID) return unmount();
    host = root;
    host.classList.add("knowledge-pane");
    papers = projectPapers;
    if (project === projectID) {
      render();
      if (recordID) showRecord(recordID.toLowerCase(), {report: false});
      if (draft) openDraft(draft);
      return;
    }
    closeModal();
    project = projectID;
    category = "claims";
    const generation = ++scope;
    await client.setProject(projectID);
    if (generation !== scope || !host || client.state.error) return;
    const first = recordID?.toLowerCase() || recordId(listRecords()[0]);
    if (first) showRecord(first, {report: false});
    if (draft) openDraft(draft);
  }

  function openDraft(draft = null) {
    if (modal) return false;
    return openEditor(true, null, draft);
  }

  function unmount() {
    scope++;
    host = null;
    closeModal();
    project = "";
    papers = [];
    void client.setProject("");
  }

  return {mount, unmount, openDraft};
}
